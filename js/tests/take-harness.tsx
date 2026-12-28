// A scripted Record Mode take on the app's board, recorded and replayed, for
// the determinism sweep (determinism-takes.test.tsx): the board as App mounts
// it (GraphContentAreaBoard), a take recorded through the native recorder,
// then a fresh board from the same start replaying it through the player, as
// a replay window does. The two boards' documents and each node's pixels are
// compared at the end.
//
// The take does what record/ does at Record and at Play (session.ts,
// replay.ts): the take's stream, the board clock on take time and the
// live-pointer decisions. Before each run the process mints ids of its own,
// as a window that worked before Record has.

import React from "react"
import { expect, flushAll, advanceFrames, mountTestHarness, readRegion, readTexture, diffPixels, wallSleep, pressKey, getText } from "./framework"
import type { Pixels } from "./framework"
import { View } from "magerie-react"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import { openReplayWindow, playReplay } from "../src/record"
import { _resetReplayForTests } from "../src/record/testing"
import { createDocument } from "../src/document"
import type { DocumentGraph } from "../src/document"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import { generateGuid } from "../src/graph-model"
import { generateStrokeId } from "../src/brush"
import {
    beginTake, endTake, newTakeSalt, setBoardClock, VOLATILE_PARAM_KEYS,
    setLivePointerDecisionSink, setLivePointerDecisionSource,
} from "../src/determinism"
import type { LivePointerDecision } from "../src/determinism"

type ActiveTool = Parameters<typeof GraphContentAreaBoard>[0]["activeTool"]

/** What a script drives besides input. */
export interface TakeBoard {
    /** The board's document now. */
    graph: () => Graph
    /** Switch the tool, as the toolbar does. */
    setTool: (tool: ActiveTool) => void
    /** The board's own dispatch, as the app's menus call it. */
    dispatch: (action: NodeGraphAction) => void
    undo: () => void
    redo: () => void
}

export interface ScriptedTake {
    start: Graph
    tool?: ActiveTool
    /** The person's input: framework gestures, keys, clicks. */
    script: (board: TakeBoard) => void | Promise<void>
    /** False: the input carries no event time, as an agent's does. */
    eventTimes?: boolean
    /** Wall ms between the replay's frames (4): another display's pacing,
     *  which must replay the take to the same board. */
    replayFrameMs?: number
    /** Over the board in both runs: cells a script points at. */
    overlay?: React.ReactNode
    /** The replay's own steps: before its play (its window open), and after
     *  each frame it plays. */
    replay?: { beforePlay?: () => Promise<void>; eachFrame?: () => void }
    /** Reads the recorded board again this many times, each after a full
     *  redraw, into `rereadDiffs`: the reads are a function of the board. */
    rereads?: number
}

export interface TakeOutcome {
    /** The recorded board's document at the end of the take. */
    recorded: Graph
    replayed: Graph
    /** Each place the replayed document differs from the recorded one. */
    documentDiffs: string[]
    /** Nodes whose screen pixels differ: the count, the largest channel
     *  step, where, and both boards' screenshots. */
    pixelDiffs: { node: string; count: number; maxDelta: number; bounds: string; shots: string }[]
    /** The take changed the board: its document or a node's pixels. */
    changed: boolean
    /** Rows the player reached, of the take's input rows. */
    dispatched: number
    rows: number
    /** The finished .mgr. */
    takePath: string
    /** Of `rereads` full redraws of the recorded board, those that read
     *  other pixels than its first read (0 when it asked for none). */
    rereadDiffs: number
    /** The re-reads that ran: `rereads`, each a full redraw and a read. */
    rereadsRun: number
}

const WINDOW = { width: 1280, height: 800 }
const fs = () => magerie.fs
const rec = () => magerie.record!
let seq = 0

function mountBoard(start: Graph, tool: ActiveTool, overlay: React.ReactNode, handles: { applied: React.MutableRefObject<Graph | null>, dispatch: React.MutableRefObject<((a: NodeGraphAction) => void) | null>, tool: React.MutableRefObject<((t: ActiveTool) => void) | null>, undo: React.MutableRefObject<(() => void) | null>, redo: React.MutableRefObject<(() => void) | null> }): void {
    releaseBoard()
    mountTestHarness(
        <View style={{ width: 1280, height: 800 }}>
            <GraphContentAreaBoard graph={start} activeTool={tool} appliedRef={handles.applied} dispatchRef={handles.dispatch} toolRef={handles.tool} undoRef={handles.undo} redoRef={handles.redo} />
            {overlay}
        </View>,
    )
    flushAll()
    advanceFrames(3)
}

function handles() {
    return {
        applied: { current: null } as React.MutableRefObject<Graph | null>,
        dispatch: { current: null } as React.MutableRefObject<((a: NodeGraphAction) => void) | null>,
        tool: { current: null } as React.MutableRefObject<((t: ActiveTool) => void) | null>,
        undo: { current: null } as React.MutableRefObject<(() => void) | null>,
        redo: { current: null } as React.MutableRefObject<(() => void) | null>,
    }
}

function boardOf(h: ReturnType<typeof handles>, start: Graph): TakeBoard {
    return {
        graph: () => h.applied.current ?? start,
        setTool: (t) => { h.tool.current?.(t); flushAll() },
        dispatch: (a) => { h.dispatch.current?.(a); flushAll() },
        undo: () => { h.undo.current?.(); flushAll() },
        redo: () => { h.redo.current?.(); flushAll() },
    }
}

/** A frame of the take's time: rendered, and 16 ms of wall time, which is
 *  take time while it records. */
async function frame(): Promise<void> {
    advanceFrames(1)
    await wallSleep(16)
}

type Pen = { pressure?: number; pointerType?: "pen" }

/** A pointer coordinate as an OS event gives one: a quarter point. */
const q = (v: number) => Math.round(v * 4) / 4

/** False while a take's input goes in with no event time, as an agent's
 *  does (and every injected event's did on Windows, whose systemUptime is 0). */
let eventTimes = true

/** With its time, as an OS event carries it: a stroke dates its samples by it. */
function inject(type: "down" | "move" | "up", x: number, y: number, extra?: object): void {
    magerie.injectPointerEvent(type, q(x), q(y), eventTimes ? { ...extra, timestamp: magerie.systemUptime?.() ?? 0 } : { ...extra })
}

/** Input as a hand makes it: each pointer sample and key on its own frame,
 *  so the take holds the time between them that a person's does. */
export const hand = {
    async drag(x0: number, y0: number, x1: number, y1: number, options: { steps?: number; modifiers?: number } & Pen = {}): Promise<void> {
        const { steps = 10, modifiers, ...pen } = options
        const extra = { ...(modifiers !== undefined && { modifiers }), ...pen }
        inject("down", x0, y0, extra)
        await frame()
        for (let i = 1; i <= steps; i++) {
            inject("move", x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps, extra)
            await frame()
        }
        inject("up", x1, y1, extra)
        await frame()
        flushAll()
    },
    async path(points: { x: number; y: number }[], stepsPerSide = 6): Promise<void> {
        inject("down", points[0].x, points[0].y)
        await frame()
        for (let k = 1; k < points.length; k++) {
            const a = points[k - 1], b = points[k]
            for (let i = 1; i <= stepsPerSide; i++) {
                inject("move", a.x + (b.x - a.x) * i / stepsPerSide, a.y + (b.y - a.y) * i / stepsPerSide)
                await frame()
            }
        }
        const last = points[points.length - 1]
        inject("up", last.x, last.y)
        await frame()
        flushAll()
    },
    /** The pointer moves with no button: a hover. */
    async move(x: number, y: number, steps = 1): Promise<void> {
        for (let i = 0; i < steps; i++) {
            inject("move", x, y)
            await frame()
        }
    },
    async click(x: number, y: number): Promise<void> {
        await hand.drag(x, y, x, y, { steps: 0 })
    },
    async key(key: string, code: string, modifiers = 0): Promise<void> {
        pressKey(key, code, modifiers, { expectTaken: true })
        await frame()
    },
    async type(text: string): Promise<void> {
        for (const ch of text) {
            expect(magerie.injectType(ch)).toBe(true)
            await frame()
        }
        flushAll()
    },
    async pause(ms: number): Promise<void> {
        await settle(ms)
    },
}

/** Frames over a stretch of the board clock's time. */
async function settle(ms = 600): Promise<void> {
    const until = Date.now() + ms
    while (Date.now() < until) {
        advanceFrames(1)
        await wallSleep(16)
    }
    flushAll()
}

/** A window that worked before Record: ids and stroke seeds already drawn. */
function sessionHistory(n: number): void {
    for (let i = 0; i < n; i++) {
        generateGuid()
        generateStrokeId()
    }
}

/** Each node's pixels: a painted node's canvas (what the document holds,
 *  without the board's chrome over it: a lasso's ants, a hover), any other
 *  node as the screen shows it, rendered exact. Two renders of one scene
 *  under the Mac's 4x MSAA can differ at an antialiased edge (Apple Silicon
 *  flips an edge sample on identical input now and then, far more often
 *  under shader validation; IRenderer::SetExactRendering), so a take that
 *  replayed to the same board read one pixel off (#1171). Exact rendering
 *  is single-sample, and switching it drops every retained picture, so the
 *  read draws the board afresh. Each screen read checks that its frame was
 *  drawn that way; a canvas's own composite is not drawn by the frame. */
function pixelsOf(graph: Graph): Map<string, Pixels> {
    magerie.setExactRenderingForTests(true)
    try {
        return readNodePixels(graph)
    } finally {
        magerie.setExactRenderingForTests(false)
    }
}

function readNodePixels(graph: Graph): Map<string, Pixels> {
    const out = new Map<string, Pixels>()
    const canvasIds = JSON.parse(getText("debug-native-canvas-ids") || "{}") as Record<string, string>
    for (const n of graph.nodes) {
        const canvas = canvasIds[n.id] ? magerie.canvas?.get(canvasIds[n.id]) : null
        if (canvas) {
            out.set(n.id, readTexture(canvas.compositeTextureId()))
            continue
        }
        const el = magerie.findElementByTestId(`node-${n.id}`)
        if (!el) continue
        // The part on screen.
        const r = el.getScreenRect()
        const x = Math.max(0, r.x), y = Math.max(0, r.y)
        const width = Math.min(WINDOW.width, r.x + r.width) - x, height = Math.min(WINDOW.height, r.y + r.height) - y
        if (width < 1 || height < 1) continue
        out.set(n.id, readRegion({ x, y, width, height }))
        const samples = magerie._frameSampleCountForTests()
        if (samples !== 1) throw new Error(`node ${n.id} was read from a frame with ${samples} samples a pixel, not one drawn exact`)
    }
    return out
}

const VOLATILE = new Set(VOLATILE_PARAM_KEYS.filter((v) => !v.inside).map((v) => v.key))
const VOLATILE_INSIDE = VOLATILE_PARAM_KEYS.filter((v) => v.inside)

function stable(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(stable)
    if (value && typeof value === "object") {
        const out: Record<string, unknown> = {}
        for (const k of Object.keys(value as object).sort()) out[k] = stable((value as Record<string, unknown>)[k])
        return out
    }
    if (typeof value === "number") return Math.round(value * 1e6) / 1e6
    return value
}

/** A document as the replay must rebuild it: nodes and wires by id, params
 *  less the volatile keys, the board's annotations. */
function documentOf(graph: Graph): Record<string, unknown> {
    const nodes: Record<string, unknown> = {}
    for (const n of graph.nodes) {
        const params: Record<string, unknown> = { ...(n.params as Record<string, unknown> ?? {}) }
        for (const k of VOLATILE) delete params[k]
        for (const v of VOLATILE_INSIDE) {
            const inner = params[v.inside!]
            if (inner && typeof inner === "object") {
                const copy = { ...(inner as Record<string, unknown>) }
                delete copy[v.key]
                params[v.inside!] = copy
            }
        }
        nodes[n.id] = stable({ type: n.type, x: n.x, y: n.y, width: n.width, height: n.height, label: n.label, rotation: n.rotation, hidden: n.hidden, minimal: n.minimal, params, subgraph: n.subgraph })
    }
    const wires: Record<string, unknown> = {}
    for (const c of graph.connections) wires[c.id] = `${c.fromNodeId}.${c.fromPortId} > ${c.toNodeId}.${c.toPortId}`
    return { nodes, wires, annotations: stable(graph.annotations ?? null) }
}

function diffDocuments(a: Record<string, unknown>, b: Record<string, unknown>, path = ""): string[] {
    const out: string[] = []
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])
    for (const k of [...keys].sort()) {
        const p = path ? `${path}.${k}` : k
        const va = a[k], vb = b[k]
        if (va && vb && typeof va === "object" && typeof vb === "object" && !Array.isArray(va) && !Array.isArray(vb)) {
            out.push(...diffDocuments(va as Record<string, unknown>, vb as Record<string, unknown>, p))
        } else if (JSON.stringify(va) !== JSON.stringify(vb)) {
            const show = (v: unknown) => { const s = JSON.stringify(v); return s === undefined ? "absent" : s.length > 120 ? `${s.slice(0, 117)}...` : s }
            out.push(`${p}: take ${show(va)}, replay ${show(vb)}`)
        }
    }
    return out
}

/** Record `take.script` on a board, replay it on a fresh one, compare. */
export async function recordAndReplay(take: ScriptedTake): Promise<TakeOutcome> {
    const dir = fs().join(fs().processCacheDir("determinism-takes"), `take-${Date.now()}-${++seq}`)
    fs().mkdir(dir, true)
    const boardPath = fs().join(dir, "Board.mage")
    const created = createDocument(boardPath, "Board")
    if (!created.ok) throw new Error(created.error.message)
    created.value.updateGraph(take.start as unknown as DocumentGraph)
    const saved = created.value.save()
    created.value.close()
    if (!saved.ok) throw new Error(saved.error.message)

    const tool = take.tool ?? "pointer"
    const decisions: LivePointerDecision[] = []
    const salt = newTakeSalt()
    const epoch = Date.now()

    // Recording.
    const h1 = handles()
    mountBoard(take.start, tool, take.overlay, h1)
    const startPixels = pixelsOf(take.start)
    sessionHistory(5)
    const started = rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: boardPath, saveBeside: fs().join(dir, "Board take"), metaJson: JSON.stringify({ takeSalt: salt, boardClockEpochMs: epoch }) })
    expect(started.ok).toBe(true)
    beginTake(salt)
    setBoardClock(() => epoch + rec().nowMs())
    setLivePointerDecisionSink((d) => decisions.push(d))
    let takePath = ""
    eventTimes = take.eventTimes ?? true
    try {
        await take.script(boardOf(h1, take.start))
        // Take time runs on past the last input, as a person stops a take: a
        // stroke's taper settles and the board's commits land in the take.
        await settle()
    } finally {
        eventTimes = true
        rec().stop("call")
        takePath = rec()._finishEndingForTests!()!.path
        setLivePointerDecisionSink(null)
        setBoardClock(null)
        endTake()
    }
    const recorded = h1.applied.current ?? take.start
    const recordedPixels = pixelsOf(recorded)
    let rereadDiffs = 0, rereadsRun = 0
    for (let i = 0; i < (take.rereads ?? 0); i++) {
        magerie.invalidateRetainedLayers()
        const again = pixelsOf(recorded)
        if (again.size === recordedPixels.size) rereadsRun++
        if ([...recordedPixels].some(([id, px]) => { const b = again.get(id); return !b || diffPixels(px, b).count > 0 })) rereadDiffs++
    }
    magerie.captureScreenshot(fs().join(dir, "recorded.png"))

    // Replay, on a fresh board from the same start.
    const h2 = handles()
    mountBoard(take.start, tool, take.overlay, h2)
    sessionHistory(2)
    let dispatched = 0, rows = 0
    try {
        const opened = openReplayWindow(takePath, fs().join(dir, "replays"))
        if (!opened.ok) throw new Error(opened.error)
        await take.replay?.beforePlay?.()
        // playReplay starts the take's stream and its clock, as a replay
        // window does; the decisions are this harness's, not in the take.
        expect(playReplay({ rate: 1 })).toBe(true)
        setLivePointerDecisionSource((stroke) => decisions.filter((d) => d.stroke === stroke))
        for (let i = 0; i < 2000 && rec().playStatus()?.playing; i++) {
            advanceFrames(1)
            take.replay?.eachFrame?.()
            await wallSleep(take.replayFrameMs ?? 4)
        }
        // The player ran the take to its end, the tail past the last input
        // included (the record side's settle), so what the replayed input
        // commits has landed, as the recorded board, read with no frames
        // after its stop, had. A few frames draw the last of it.
        await settle(100)
        const s = rec().playStatus()!
        dispatched = s.next
        rows = s.rows
    } finally {
        setLivePointerDecisionSource(null)
        setBoardClock(null)
        endTake()
        // The window a board again: the replay face is chrome, not the board.
        _resetReplayForTests()
    }
    // The board's face fades back in over 120 ms (RecorderPanel's FADE).
    await settle(160)
    const replayed = h2.applied.current ?? take.start
    const replayedPixels = pixelsOf(replayed)
    magerie.captureScreenshot(fs().join(dir, "replayed.png"))
    releaseBoard()

    const differ = (a: Pixels, b: Pixels | undefined) => b && b.width === a.width && b.height === a.height
        ? diffPixels(a, b)
        : { count: a.width * a.height, maxDelta: 255, bounds: null }
    const pixelDiffs: TakeOutcome["pixelDiffs"] = []
    for (const [id, px] of recordedPixels) {
        const d = differ(px, replayedPixels.get(id))
        const b = d.bounds
        if (d.count > 0) pixelDiffs.push({ node: id, count: d.count, maxDelta: d.maxDelta, bounds: b ? `${b.x},${b.y} ${b.width}x${b.height}` : "whole", shots: dir })
    }
    const recordedDoc = documentOf(recorded)
    const changed = diffDocuments(documentOf(take.start), recordedDoc).length > 0
        || [...recordedPixels].some(([id, px]) => differ(px, startPixels.get(id)).count > 0)
    return {
        recorded, replayed,
        documentDiffs: diffDocuments(recordedDoc, documentOf(replayed)),
        pixelDiffs, changed, dispatched, rows, takePath, rereadDiffs, rereadsRun,
    }
}
