// A replay's gates and drift check (docs/design/record-mode.md section 4,
// phase 2 slice 3). The take's graph changes (take_deltas) are what the board
// must show as the take plays. The player's gate (TakePlayer::SetGate) sits
// at the next change: its clock waits there until the board shows it, so
// input after a change never runs ahead of it (a slow decode, a page still
// rendering). A wait a person would see is slip. One unmet after HOLD_MAX_MS
// of wall time is snapped to the take's state and logged as drift.
//
// Only the take's primary graph is gated: the one the board shows at
// Record, else the one the take changed most.
//
// Each checkpoint (take_checkpoints) is a gate too: there the board's
// content, every level of it, is checked against the take's by hash
// (src/core/record/BoardHash.h), and its view, selection, tool and level.
// A miss is drift with where, in the report only (nothing is snapped): one
// that the next checkpoint still has, or the take's last, so a change the
// replay only showed sooner is not one. A Webpage's or a Terminal's own way
// is expected. A scrub's catch-up passes its checkpoints unchecked.

import { VOLATILE_PARAM_KEYS, isLiveNodeType, liveReach } from "../determinism"
import type { LiveGraph } from "../determinism"
import { stepTurns, turnGate, turnsPending, turnReport } from "./replayTurns"
import { recordHost } from "./session"
import type { NativeBoardHashes, NativeTakeCheckpointRow } from "../magerie-record"
import type { RecordHost, ReplayBoardState, ReplayCost, ReplayNode, ReplayNodePatch, ReplayReportLine } from "./types"

/** A hold waits this long (wall) before the board is snapped... */
const HOLD_MAX_MS = 10_000
/** ...or this long once a miss has been snapped, until one is met again. */
const HOLD_AFTER_DRIFT_MS = 1000
/** A wait shorter than this is not slip (a frame or two of a decode). */
const SLIP_MIN_MS = 100
const POSITION_SLACK = 1
/** A view as the take's: pan to a pixel, zoom to 1e-3. */
const VIEW_SLACK = 1
const SCALE_SLACK = 1e-3
/** Params the engine holds and the board's graph never does: a paint
 *  commit's paintVersion (useGraphPipelineSync sends it to the engine alone),
 *  a Frame's `_members` (graph-model's shadow provider). The take's deltas
 *  come from the engine, so they hold them, and the board the check reads
 *  never shows them: the checkpoints' hashes, read from the engine, check
 *  them instead. */
const ENGINE_PARAM_KEYS = new Set(["paintVersion", "_members"])
/** Nodes whose content is live: their own way is expected, not drift. */

type What = "add" | "remove" | "move" | "size" | "label" | "params" | "wire" | "unwire"

interface Delta {
    t: number
    what: What
    node?: string
    wire?: string
    /** The take's values this change sets. */
    set: Partial<ReplayNode> & { params?: Record<string, unknown> }
}

interface ExpectedNode extends ReplayNode {
    present: boolean
}

interface OpenCheck {
    t: number
    what: What
    node?: string
    wire?: string
    keys: Set<string>
    dueWall: number
}

let deltas: Delta[] = []
let nextDelta = 0
let expected = new Map<string, ExpectedNode>()
let expectedWires = new Map<string, boolean>()
let open: OpenCheck[] = []
let held: { sinceWall: number; t: number } | null = null
let drifting = false
let report: ReplayReportLine[] = []
let clock: () => number = () => Date.now()
/** The check's frame loop: each frame, not a JS timer, since while a take
 *  plays the app's timers run on take time and a gate's hold stops them. */
let frame: number | null = null
let checking = false
let steps = 0
let stepUsTotal = 0
let stepUsMax = 0

interface Checkpoint {
    t: number
    board: string
    hashes: Record<string, string>
    gone: string[]
    ui: { view: { x: number; y: number; scale: number }; selection: string[]; tool: string; subgraphPath: string } | null
}

interface Miss {
    kind: "drift" | "expected"
    text: string
}

let checkpoints: Checkpoint[] = []
let nextCheckpoint = 0
/** The take's content hashes as of the last checkpoint passed. */
let expectedHashes = new Map<string, string>()
/** The step the next checkpoint was reached at: compared a step later, so
 *  the board has had a frame to show its last change. */
let checkpointReachedStep = -1
/** Misses one checkpoint had, by key, with its time: drift if the next has
 *  them too. */
let suspects = new Map<string, number>()
let reported = new Set<string>()
let checkpointsOn: () => boolean = () => true
let checkpointsChecked = 0

function readDeltas(takePath: string, board: ReplayBoardState | null): Delta[] {
    const read = magerie.record?.rows(takePath, "deltas")
    const rows = read?.ok ? read.rows : []
    // The primary graph: most of the board's nodes at Record, then most changes.
    const onBoard = new Set(board?.nodes.map((n) => n.id) ?? [])
    const score = new Map<string, number>()
    const seenNode = new Set<string>()
    for (const d of rows) {
        if (d.k === "action") continue
        const node = "node" in d ? d.node : ""
        let s = (score.get(d.g) ?? 0) + 1
        if (node && onBoard.has(node) && !seenNode.has(d.g + node)) s += 1_000_000
        if (node) seenNode.add(d.g + node)
        score.set(d.g, s)
    }
    let primary = ""
    let best = -1
    for (const [g, s] of score) if (s > best) { best = s; primary = g }

    const out: Delta[] = []
    for (const d of rows) {
        if (d.k === "action" || d.g !== primary) continue
        const t = d.t
        switch (d.k) {
            case "nodeAdded":
                out.push({ t, what: "add", node: d.node, set: {
                    type: d.type, x: d.x, y: d.y,
                    width: d.w > 0 ? d.w : undefined, height: d.h > 0 ? d.h : undefined,
                    label: d.label,
                    params: d.params,
                } })
                break
            case "nodeRemoved": out.push({ t, what: "remove", node: d.node, set: {} }); break
            case "nodeMoved": out.push({ t, what: "move", node: d.node, set: { x: d.x, y: d.y } }); break
            case "nodeResized":
                // A node sized by its content (-1) is not the board's to match.
                if (d.w > 0 && d.h > 0) out.push({ t, what: "size", node: d.node, set: { width: d.w, height: d.h } })
                break
            case "nodeRenamed": out.push({ t, what: "label", node: d.node, set: { label: d.label } }); break
            case "params": out.push({ t, what: "params", node: d.node, set: { params: d.values } }); break
            case "wireAdded": out.push({ t, what: "wire", wire: d.wire, set: {} }); break
            case "wireRemoved": out.push({ t, what: "unwire", wire: d.wire, set: {} }); break
        }
    }
    return out
}

function readCheckpoints(takePath: string): Checkpoint[] {
    const read = magerie.record?.rows(takePath, "checkpoints")
    const rows: NativeTakeCheckpointRow[] = read?.ok ? read.rows : []
    return rows.map((c) => ({
        t: c.t,
        board: c.board ?? "",
        hashes: c.hashes ?? {},
        gone: c.gone ?? [],
        // A checkpoint without the window's state (a take made without the
        // app's host) checks the board's content alone.
        ui: c.view ? { view: c.view, selection: [...c.selection].sort(), tool: c.tool, subgraphPath: JSON.stringify(c.subgraphPath ?? []) } : null,
    }))
}

function applyCheckpoint(c: Checkpoint): void {
    for (const key of c.gone) expectedHashes.delete(key)
    for (const [key, h] of Object.entries(c.hashes)) expectedHashes.set(key, h)
}

function short(id: string): string {
    return id.slice(0, 8)
}

function namedNode(id: string, live: { type: string; label: string } | undefined): { name: string; type: string } {
    const want = expected.get(id)
    const type = live?.type ?? want?.type ?? ""
    const label = live?.label || want?.label || ""
    if (label) return { name: `"${label}"`, type }
    return { name: type ? `${type} ${short(id)}` : `node ${short(id)}`, type }
}

function volatileKey(key: string): boolean {
    return VOLATILE_PARAM_KEYS.some((v) => v.key === key && v.inside === undefined)
}

/** The params a node of the take's primary graph has other than the take's,
 *  the volatile ones aside. */
function differingKeys(id: string, board: ReplayBoardState): string[] {
    const want = expected.get(id)
    const live = board.nodes.find((n) => n.id === id)
    if (!want || !live) return []
    const keys = new Set([...Object.keys(want.params), ...Object.keys(live.params)])
    return [...keys].filter((k) => !volatileKey(k) && !same(stripVolatile(k, live.params[k]), stripVolatile(k, want.params[k]))).sort()
}

function stripVolatile(key: string, value: unknown): unknown {
    const inner = VOLATILE_PARAM_KEYS.filter((v) => v.inside === key)
    if (inner.length === 0 || !value || typeof value !== "object" || Array.isArray(value)) return value
    const out: Record<string, unknown> = { ...(value as Record<string, unknown>) }
    for (const v of inner) delete out[v.key]
    return out
}

/** Every level's ids of the nodes a live node reaches (liveReach a level). */
function liveIds(graph: LiveGraph | null, out = new Set<string>(), seen = new Set<LiveGraph>()): Set<string> {
    if (!graph || seen.has(graph)) return out
    seen.add(graph)
    for (const id of liveReach(graph)) out.add(id)
    for (const n of graph.nodes) liveIds(n.subgraph ?? null, out, seen)
    return out
}

function contentMisses(c: Checkpoint, host: RecordHost, misses: Map<string, Miss>): void {
    if (!c.board || !host.getBoardHashes) return
    const quick = host.getBoardHashes(false)
    if (!quick || quick.board === c.board) return
    const full: NativeBoardHashes | null = host.getBoardHashes(true)
    if (!full?.nodes || !full.wires) return
    const nodes = full.nodes
    const wires = full.wires
    const liveOf = (key: string): { h: string; type: string; label: string } | undefined => {
        if (key.startsWith("w:")) {
            const h = wires[key.slice(2)]
            return h === undefined ? undefined : { h, type: "", label: "" }
        }
        const n = nodes[key]
        return n ? { h: n[0], type: n[1], label: n[2] } : undefined
    }
    const differs: string[] = []
    // A live node, and every node its output reaches, goes its own way.
    const reach = liveIds(host.getLiveGraph?.() ?? null)
    const say = (key: string, type: string, text: string) => {
        const live = isLiveNodeType(type) || reach.has(key)
        misses.set(key, live ? { kind: "expected", text: `expected: ${text}` } : { kind: "drift", text: `drift: ${text}` })
    }
    for (const [key, h] of expectedHashes) {
        const live = liveOf(key)
        if (key.startsWith("w:")) {
            if (!live) say(key, "", `wire ${short(key.slice(2))} missing`)
            else if (live.h !== h) say(key, "", `wire ${short(key.slice(2))} joins other ports`)
            continue
        }
        if (!live) {
            const n = namedNode(key, undefined)
            say(key, n.type, `${n.name} missing`)
        } else if (live.h !== h) {
            differs.push(key)
        }
    }
    const board = differs.length ? host.getBoardState(differs) : { nodes: [], wireIds: [] }
    for (const key of differs) {
        const n = namedNode(key, liveOf(key))
        const keys = differingKeys(key, board)
        say(key, n.type, keys.length ? `${n.name} ${keys.join(", ")} differ` : `${n.name} differs`)
    }
    for (const [id, n] of Object.entries(nodes)) {
        if (expectedHashes.has(id)) continue
        const named = namedNode(id, { type: n[1], label: n[2] })
        say(id, named.type, `${named.name} on the board, not in the take`)
    }
    for (const id of Object.keys(wires)) {
        if (!expectedHashes.has(`w:${id}`)) say(`w:${id}`, "", `wire ${short(id)} on the board, not in the take`)
    }
}

function uiMisses(c: Checkpoint, host: RecordHost, misses: Map<string, Miss>): void {
    if (!c.ui) return
    const ui = host.getUiState()
    const want = c.ui
    const r = (v: number) => String(Math.round(v))
    if (ui.view && (Math.abs(ui.view.x - want.view.x) > VIEW_SLACK || Math.abs(ui.view.y - want.view.y) > VIEW_SLACK || Math.abs(ui.view.scale - want.view.scale) > SCALE_SLACK)) {
        misses.set("ui:view", { kind: "drift", text: `drift: view at (${r(ui.view.x)}, ${r(ui.view.y)}) x${ui.view.scale.toFixed(2)}, take (${r(want.view.x)}, ${r(want.view.y)}) x${want.view.scale.toFixed(2)}` })
    }
    const selection = [...ui.selection].sort()
    if (selection.join(",") !== want.selection.join(",")) {
        misses.set("ui:selection", { kind: "drift", text: `drift: selection [${selection.map(short).join(", ")}], take [${want.selection.map(short).join(", ")}]` })
    }
    if (ui.tool !== want.tool) misses.set("ui:tool", { kind: "drift", text: `drift: tool ${ui.tool}, take ${want.tool}` })
    const level = JSON.stringify(ui.subgraphPath)
    if (level !== want.subgraphPath) misses.set("ui:level", { kind: "drift", text: `drift: level ${level}, take ${want.subgraphPath}` })
}

/** Check the board against checkpoint `c`; `last` when nothing follows it. */
function checkCheckpoint(c: Checkpoint, host: RecordHost, last: boolean): void {
    const misses = new Map<string, Miss>()
    contentMisses(c, host, misses)
    uiMisses(c, host, misses)
    for (const key of [...suspects.keys()]) {
        if (!misses.has(key)) suspects.delete(key)
    }
    for (const key of [...reported]) {
        if (!misses.has(key)) reported.delete(key)
    }
    for (const [key, m] of misses) {
        if (reported.has(key)) continue
        const since = suspects.get(key)
        if (since === undefined && !last) {
            suspects.set(key, c.t)
            continue
        }
        report.push({ t: since ?? c.t, kind: m.kind, text: m.text })
        suspects.delete(key)
        reported.add(key)
    }
}

/** At a checkpoint, once every change before it is met: check it. A scrub's
 *  catch-up passes them. */
function stepCheckpoints(host: RecordHost, takeNow: number): void {
    if (!checkpointsOn()) {
        while (nextCheckpoint < checkpoints.length && checkpoints[nextCheckpoint].t <= takeNow) applyCheckpoint(checkpoints[nextCheckpoint++])
        checkpointReachedStep = -1
        return
    }
    const c = nextCheckpoint < checkpoints.length ? checkpoints[nextCheckpoint] : null
    const metBefore = open.length === 0 && (nextDelta >= deltas.length || deltas[nextDelta].t > (c?.t ?? 0))
    if (!c || takeNow < c.t || !metBefore) {
        checkpointReachedStep = -1
        return
    }
    if (checkpointReachedStep < 0) {
        checkpointReachedStep = steps
        return
    }
    if (steps <= checkpointReachedStep) return
    checkpointReachedStep = -1
    applyCheckpoint(c)
    nextCheckpoint++
    checkCheckpoint(c, host, nextCheckpoint === checkpoints.length)
    checkpointsChecked++
}

function apply(d: Delta): void {
    if (d.wire) {
        expectedWires.set(d.wire, d.what === "wire")
        return
    }
    if (!d.node) return
    expected.set(d.node, applied(expected.get(d.node), d))
}

/** A node as the take had it, after one more of its changes. */
function applied(was: ExpectedNode | undefined, d: Delta): ExpectedNode {
    const id = d.node ?? ""
    if (d.what === "add") return { id, type: d.set.type ?? "", x: d.set.x ?? 0, y: d.set.y ?? 0, width: d.set.width, height: d.set.height, label: d.set.label, params: { ...d.set.params }, present: true }
    const n = was ? { ...was } : { id, type: "", x: 0, y: 0, params: {}, present: true }
    if (d.what === "remove") n.present = false
    if (d.set.x !== undefined) n.x = d.set.x
    if (d.set.y !== undefined) n.y = d.set.y
    if (d.set.width !== undefined) n.width = d.set.width
    if (d.set.height !== undefined) n.height = d.set.height
    if (d.set.label !== undefined) n.label = d.set.label
    if (d.set.params) n.params = { ...n.params, ...d.set.params }
    return n
}

/** Whether the board shows a check's node or wire as the take left it once
 *  every change before its next input row is in (`settleMs`). The changes one
 *  input made land together, and the gate holds the take's clock at the
 *  first of them, so the board may show the last already and the first
 *  never: an Image a drag-out made gets its layers and then, 0.1 ms on, its
 *  layers again; a wire comes off and goes back on. */
function settledMet(c: OpenCheck, board: ReplayBoardState, settleMs: number): boolean {
    let node = c.node ? expected.get(c.node) : undefined
    let wire = c.wire ? expectedWires.get(c.wire) : undefined
    let later = false
    for (let i = nextDelta; i < deltas.length && deltas[i].t < settleMs; i++) {
        const d = deltas[i]
        if (c.wire ? d.wire !== c.wire : d.wire || !d.node || d.node !== c.node) continue
        later = true
        if (d.wire) wire = d.what === "wire"
        else node = applied(node, d)
    }
    return later && met(c, board, node, wire)
}

function isAbsolute(s: string): boolean {
    return s.startsWith("/") || /^[A-Za-z]:[\\/]/.test(s)
}

function baseName(s: string): string {
    const parts = s.split(/[\\/]/)
    return parts[parts.length - 1]
}

/** The take's value and the board's, as the same: numbers to 1e-6, asset
 *  refs by kind (a replay's board stores its own copy), absolute paths by
 *  file name (the take was made on another disk, or another day). */
function same(a: unknown, b: unknown): boolean {
    if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-6
    if (typeof a === "string" && typeof b === "string") {
        if (a === b) return true
        if (a.startsWith("assets/") && b.startsWith("assets/")) return true
        if (isAbsolute(a) && isAbsolute(b)) return baseName(a) === baseName(b)
        return false
    }
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]))
    if (a && b && typeof a === "object" && typeof b === "object") {
        const ka = Object.keys(a as object)
        const kb = Object.keys(b as object)
        if (ka.length !== kb.length) return false
        return ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
    }
    return a === b
}

function nearly(a: number | undefined, b: number | undefined): boolean {
    return a === undefined || b === undefined || Math.abs(a - b) <= POSITION_SLACK
}

function met(c: OpenCheck, board: ReplayBoardState, wantNode = c.node ? expected.get(c.node) : undefined, wantWire = c.wire ? expectedWires.get(c.wire) : undefined): boolean {
    if (c.wire) return board.wireIds.includes(c.wire) === (wantWire ?? false)
    const want = wantNode
    if (!want) return true
    const live = board.nodes.find((n) => n.id === want.id)
    if (!want.present) return !live
    if (!live) return false
    switch (c.what) {
        case "add": return live.type === want.type
        case "remove": return true
        case "move": return nearly(live.x, want.x) && nearly(live.y, want.y)
        case "size": return nearly(live.width, want.width) && nearly(live.height, want.height)
        case "label": return (live.label ?? "") === (want.label ?? "")
        case "params": return [...c.keys].every((k) => ENGINE_PARAM_KEYS.has(k) || same(live.params[k], want.params[k]))
        default: return true
    }
}

function nodeName(nodeId: string | undefined, board: ReplayBoardState): string {
    const n = (nodeId && (expected.get(nodeId) ?? board.nodes.find((b) => b.id === nodeId))) || null
    if (!n) return `node ${nodeId ?? "?"}`
    return n.label ? `"${n.label}"` : `${n.type} ${n.id.slice(0, 8)}`
}

function describeCheck(c: OpenCheck, board: ReplayBoardState): string {
    if (c.wire) return `${c.what === "wire" ? "wire" : "unwire"} ${c.wire}`
    const want = c.node ? expected.get(c.node) : undefined
    const live = board.nodes.find((n) => n.id === c.node)
    const who = nodeName(c.node, board)
    const r = (v: number | undefined) => (v === undefined ? "?" : String(Math.round(v)))
    if (!want || !want.present) return `${who} still on the board, take removed it`
    if (!live) return `${who} missing`
    switch (c.what) {
        case "move": return `${who} at (${r(live.x)}, ${r(live.y)}), take (${r(want.x)}, ${r(want.y)})`
        case "size": return `${who} ${r(live.width)}x${r(live.height)}, take ${r(want.width)}x${r(want.height)}`
        case "label": return `${who} named "${live.label ?? ""}", take "${want.label ?? ""}"`
        case "params": return `${who} ${[...c.keys].filter((k) => !ENGINE_PARAM_KEYS.has(k) && !same(live.params[k], want.params[k])).join(", ")} differ`
        default: return `${who} is ${live.type}, take ${want.type}`
    }
}

/** Set the board to the take's state for one check. False for what a snap
 *  does not reach (a wire). */
function snap(c: OpenCheck, board: ReplayBoardState): boolean {
    const host = recordHost()
    if (!host || c.wire || !c.node) return false
    const want = expected.get(c.node)
    if (!want) return false
    const live = board.nodes.find((n) => n.id === want.id)
    if (!want.present) {
        if (live) host.removeNode(want.id)
        return true
    }
    if (!live) {
        host.addNode({ id: want.id, type: want.type, x: want.x, y: want.y, width: want.width, height: want.height, label: want.label, params: want.params })
        return true
    }
    const patch: ReplayNodePatch = {}
    if (c.what === "move") { patch.x = want.x; patch.y = want.y }
    if (c.what === "size") { patch.width = want.width; patch.height = want.height }
    if (c.what === "label") patch.label = want.label ?? ""
    if (c.what === "params") patch.params = Object.fromEntries([...c.keys].filter((k) => !ENGINE_PARAM_KEYS.has(k)).map((k) => [k, want.params[k]]))
    host.snapNode(want.id, patch)
    return true
}

function onFrame(): void {
    frame = null
    if (!checking) return
    step()
    if (checking) frame = requestAnimationFrame(onFrame)
}

function stopTimer(): void {
    checking = false
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
}

/** One step, timed (its cost is the replay's, beside the player's). */
function step(): void {
    const rec = magerie.record
    const t0 = rec?.clockUs() ?? 0
    const ended = checkStep()
    const us = (rec?.clockUs() ?? 0) - t0
    steps++
    stepUsTotal += us
    stepUsMax = Math.max(stepUsMax, us)
    if (ended) {
        const c = replayCost()
        const lines = replayReport()
        console.log(`[replay] player ${c.playerUsMean.toFixed(1)} us a frame (max ${c.playerUsMax.toFixed(0)}), check ${c.checkUsMean.toFixed(1)} us a step (max ${c.checkUsMax.toFixed(0)}), open ${c.loadMs.toFixed(0)} ms, ${c.checkpoints} checkpoints; ${lines.filter((l) => l.kind === "drift").length} drift, ${lines.filter((l) => l.kind === "slip").length} slip; ended at ${((magerie.record?.playStatus()?.nowMs ?? 0) / 1000).toFixed(3)} s of ${((magerie.record?.playStatus()?.endMs ?? 0) / 1000).toFixed(3)}`)
        // Each drift by name: a log reader (the golden) sees what went its own way.
        for (const l of lines) if (l.kind !== "slip") console.log(`[replay] ${(l.t / 1000).toFixed(1)} s ${l.text}`)
    }
}

/** True when the play and its checks are over. */
function checkStep(): boolean {
    const rec = magerie.record
    const host = recordHost()
    if (!rec || !host) {
        // Nothing to check against: the take plays ungated.
        rec?.setGate(-1)
        stopTimer()
        return false
    }
    const now = clock()
    const status = rec.playStatus()
    const takeNow = status?.nowMs ?? 0
    // Where the take's next input row is: the changes before it are what the
    // input played so far made.
    const settleMs = status && status.nextMs >= 0 ? status.nextMs : Infinity
    while (nextDelta < deltas.length && deltas[nextDelta].t <= takeNow) {
        const d = deltas[nextDelta++]
        apply(d)
        const existing = open.find((c) => c.what === d.what && c.node === d.node && c.wire === d.wire)
        const keys = Object.keys(d.set.params ?? {})
        if (existing) keys.forEach((k) => existing.keys.add(k))
        else open.push({ t: d.t, what: d.what, node: d.node, wire: d.wire, keys: new Set(keys), dueWall: now })
    }
    if (open.length > 0) {
        if (!held) held = { sinceWall: Math.min(...open.map((c) => c.dueWall)), t: Math.min(...open.map((c) => c.t)) }
        const ids = open.flatMap((c) => (c.node ? [c.node] : []))
        const board = host.getBoardState(ids)
        open = open.filter((c) => !met(c, board) && !settledMet(c, board, settleMs))
        if (open.length === 0) {
            // The board got there: the wait, if one a person would see, is slip.
            const waited = now - held.sinceWall
            if (waited >= SLIP_MIN_MS) report.push({ t: held.t, kind: "slip", text: `slip: held ${(waited / 1000).toFixed(1)} s at ${(held.t / 1000).toFixed(1)} s` })
            held = null
            drifting = false
        } else if (now - held.sinceWall >= (drifting ? HOLD_AFTER_DRIFT_MS : HOLD_MAX_MS)) {
            for (const c of open) {
                const text = describeCheck(c, board)
                const snapped = snap(c, board)
                report.push({ t: c.t, kind: "drift", text: `drift: ${text}; ${snapped ? "snapped" : "not snapped"}` })
            }
            open = []
            held = null
            // Once the replay has gone its own way, later misses likely follow
            // from this one: they wait less.
            drifting = true
        }
    }
    stepCheckpoints(host, takeNow)
    // The gate: the player waits at the first change the board has not shown,
    // so input after it never runs ahead of it, and at the next checkpoint.
    let gate = open.length > 0 ? Math.min(...open.map((c) => c.t)) : nextDelta < deltas.length ? deltas[nextDelta].t : -1
    const checkpointGate = checkpointsOn() && nextCheckpoint < checkpoints.length ? checkpoints[nextCheckpoint].t : -1
    if (checkpointGate >= 0 && (gate < 0 || checkpointGate < gate)) gate = checkpointGate
    // And at a job's turn the job has not reached, or is waiting at.
    stepTurns(now)
    const jobGate = turnGate()
    if (jobGate >= 0 && (gate < 0 || jobGate < gate)) gate = jobGate
    rec.setGate(gate)
    return finishIfDone(rec)
}

function finishIfDone(rec: NonNullable<typeof magerie.record>): boolean {
    const s = rec.playStatus()
    // Over at the take's end, not at a pause on the way.
    if (!s || s.playing || s.nowMs < s.endMs || open.length > 0 || nextDelta < deltas.length || !checking || turnsPending()) return false
    if (checkpointsOn() && nextCheckpoint < checkpoints.length) return false
    stopTimer()
    return true
}

/** Check the take's graph changes and checkpoints from `fromMs` as the
 *  player plays them. `now` is the wall clock (tests pass their own);
 *  `checkingCheckpoints` false while a scrub's catch-up runs. */
export function startReplayCheck(takePath: string, fromMs: number, now?: () => number, checkingCheckpoints?: () => boolean): void {
    stopReplayCheck()
    const host = recordHost()
    // No board to check (a harness without the app's host): ungated.
    if (!host) return
    clock = now ?? (() => Date.now())
    checkpointsOn = checkingCheckpoints ?? (() => true)
    const board = host.getBoardState()
    deltas = readDeltas(takePath, board)
    checkpoints = readCheckpoints(takePath)
    // The board as the take had it there: every param a node has, so a
    // checkpoint's miss names the ones that differ.
    for (const n of board.nodes) expected.set(n.id, { ...n, params: { ...n.params }, present: true })
    // The board holds the take as of `fromMs`: the expected state starts there.
    for (nextDelta = 0; nextDelta < deltas.length && deltas[nextDelta].t < fromMs; nextDelta++) apply(deltas[nextDelta])
    for (nextCheckpoint = 0; nextCheckpoint < checkpoints.length && checkpoints[nextCheckpoint].t < fromMs; nextCheckpoint++) applyCheckpoint(checkpoints[nextCheckpoint])
    const firsts = [nextDelta < deltas.length ? deltas[nextDelta].t : -1, nextCheckpoint < checkpoints.length ? checkpoints[nextCheckpoint].t : -1, turnGate()].filter((t) => t >= 0)
    magerie.record?.setGate(firsts.length > 0 ? Math.min(...firsts) : -1)
    checking = true
    frame = requestAnimationFrame(onFrame)
}

export function stopReplayCheck(): void {
    stopTimer()
    magerie.record?.setGate(-1)
    deltas = []
    nextDelta = 0
    expected = new Map()
    expectedWires = new Map()
    open = []
    held = null
    drifting = false
    report = []
    checkpoints = []
    nextCheckpoint = 0
    expectedHashes = new Map()
    checkpointReachedStep = -1
    suspects = new Map()
    reported = new Set()
    checkpointsOn = () => true
    checkpointsChecked = 0
    steps = 0
    stepUsTotal = 0
    stepUsMax = 0
}

/** What this play has cost so far. */
export function replayCost(): ReplayCost {
    const s = magerie.record?.playStatus()
    return {
        loadMs: s?.loadMs ?? 0,
        ticks: s?.ticks ?? 0,
        playerUsMean: s?.ownUsMean ?? 0,
        playerUsMax: s?.ownUsMax ?? 0,
        steps,
        checkUsMean: steps ? stepUsTotal / steps : 0,
        checkUsMax: stepUsMax,
        checkpoints: checkpointsChecked,
    }
}

/** Where this play held or snapped the board, in take order. */
export function replayReport(): ReplayReportLine[] {
    return [...report, ...turnReport()].sort((a, b) => a.t - b.t)
}

/** True while the gate holds the player for the board to catch up. */
export function replayHeld(): boolean {
    return held !== null
}

/** One check now, without waiting for the frame (a test's frame loop). */
export function stepReplayCheck(): void {
    step()
}

/** Tests: one check now, without waiting for the frame. */
export function _stepReplayCheckForTests(): void {
    step()
}
