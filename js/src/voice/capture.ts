// The board acts a note's marks can name (docs/design/voice-notes.md section 4),
// on the session's clock: each press on the board with the node under it, and
// what the undo journal says the press made (a wire, a move, a stroke), the
// graph diffed at each edit; nodes added and selections no press explains.
// Only while a note listens; nothing is kept after the note goes.

import { onVoiceSurface, surfacePick, voiceSurface } from "./surface"
import type { ActCapture, VoiceAct, VoiceBoard, VoiceHost, VoiceNodeRef, VoiceSpot, VoiceSurface } from "./types"

/** Slop around a node's rect for a press on its edge or a port, points. */
const EDGE = 12
/** A laser press that moved less than this, points, is a point, not a loop. */
const STILL = 16
/** A path's ends this close, as a share of its larger side, close a loop. */
const CLOSED = 0.45
/** A laser line no taller than this share of its width is an underline. */
const FLAT = 0.25
/** A path that turns this far one way, in half turns, is a loop though its ends stay apart (a hand loop stopped short or
 *  run on past its start). A U turns 1, a tick under 1, a scribble or an S about 0 (its turns cancel). */
const TURNS = 1.35
/** Points kept of a laser's path. */
const PATH_POINTS = 48
/** A cursor sample every this many ms, and one still on its node this long merges. */
const HOVER_EVERY = 100
const HOVER_MERGE = 400
/** Hover runs kept (a long note keeps its last). */
const HOVERS = 400
/** A button held but still this long, ms, is not drawing: its release shows
 *  only at the pointer's next move. */
const HELD_STILL = 700

/** Node types that show a video on the board. */
const VIDEO_TYPES = /^video(Proxy|Monitor|Render|Timelapse)?$/

type Rect = { x: number; y: number; width: number; height: number }
type Point = { x: number; y: number }

type Graph = ReturnType<VoiceHost["getGraph"]>
type GraphNode = Graph["nodes"][number]

interface Press {
    t: number
    point: { x: number; y: number }
    end: { x: number; y: number }
    /** The last move with the button held: where a press with no release
     *  seen yet ends. */
    heldUntil: number
    node?: VoiceNodeRef
    tool: string
    /** The press made a richer act (a wire, a move, a stroke): no click. */
    used: boolean
    /** Its path: window points, board points. */
    win: Point[]
    board: Point[]
    /** Made in an editor over the board: which, where in it, and its event. */
    on?: { surface: VoiceSurface; place: string; down: object }
}

/** Every `n`th point, ends kept, at most `max`. */
export function thin<T>(points: T[], max: number): T[] {
    if (points.length <= max) return points
    const step = (points.length - 1) / (max - 1)
    return Array.from({ length: max }, (_, i) => points[Math.round(i * step)])
}

export function boundsOf(points: Point[]): Rect {
    const xs = points.map((p) => p.x), ys = points.map((p) => p.y)
    const x = Math.min(...xs), y = Math.min(...ys)
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

function overlap(a: Rect, b: Rect): number {
    const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
    const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
    return w >= 0 && h >= 0 ? Math.max(w * h, 1) : 0
}


function ref(n: GraphNode | undefined): VoiceNodeRef | undefined {
    return n ? { id: n.id, type: n.type, label: n.label || n.type } : undefined
}

/** The node under a window point, by each node's drawn rect (its title
 *  pill and ports included, with slop): the graph does not hold the sizes
 *  nodes draw at. The last drawn is on top. */
export function nodeAt(graph: Graph, x: number, y: number): GraphNode | undefined {
    for (let i = graph.nodes.length - 1; i >= 0; i--) {
        const n = graph.nodes[i]
        for (const id of [`node-${n.id}`, `node-title-pill-${n.id}`]) {
            const r = magerie.findElementByTestId(id)?.getScreenRect()
            if (r && x >= r.x - EDGE && x <= r.x + r.width + EDGE && y >= r.y - EDGE && y <= r.y + r.height + EDGE) return n
        }
    }
    return undefined
}

export function nodeRect(id: string): Rect | undefined {
    return magerie.findElementByTestId(`node-${id}`)?.getScreenRect()
}

/** Where the node draws its picture, window points: its preview, else its body. */
export function pictureRect(id: string): Rect | undefined {
    const r = magerie.findElementByTestId(`node-preview-${id}`)?.getScreenRect()
    return r && r.width > 0 && r.height > 0 ? r : nodeRect(id)
}

/** The part of `n`'s picture that `box` (window points) covers. */
function spotOn(host: VoiceHost, n: GraphNode, box: Rect): VoiceSpot | undefined {
    const r = pictureRect(n.id)
    if (!r || r.width <= 0 || r.height <= 0) return undefined
    const fx = (x: number) => Math.min(1, Math.max(0, (x - r.x) / r.width))
    const fy = (y: number) => Math.min(1, Math.max(0, (y - r.y) / r.height))
    const info = host.pictureInfo?.(n.id) ?? {}
    const frame = host.videoAt?.(n.id) ?? null
    const video = frame ? { time: frame.time, frame: frame.frame, fps: frame.fps, playing: frame.playing } : VIDEO_TYPES.test(n.type) ? null : undefined
    const off = box.x + box.width < r.x || box.x > r.x + r.width || box.y + box.height < r.y || box.y > r.y + r.height
    return {
        node: ref(n)!,
        box: { x0: fx(box.x), y0: fy(box.y), x1: fx(box.x + box.width), y1: fy(box.y + box.height) },
        ...(off ? { off } : {}),
        ...(info.size ? { size: info.size } : {}),
        ...(info.source ? { source: info.source } : {}),
        ...(video !== undefined ? { video } : {}),
    }
}

/** The nodes `box` (window points) touches, most covered first. */
export function nodesUnder(graph: Graph, box: Rect): GraphNode[] {
    const hit = graph.nodes.map((n) => ({ n, area: (() => { const r = nodeRect(n.id); return r ? overlap(r, box) : 0 })() }))
    return hit.filter((h) => h.area > 0).sort((a, b) => b.area - a.area).map((h) => h.n)
}

/** Nothing under a point: the nearest node, and which side of it. */
function nearest(graph: Graph, p: Point): { node: VoiceNodeRef; side: string } | undefined {
    let best: { n: GraphNode; d: number; side: string } | undefined
    for (const n of graph.nodes) {
        const r = nodeRect(n.id)
        if (!r) continue
        const dx = p.x < r.x ? r.x - p.x : p.x > r.x + r.width ? p.x - r.x - r.width : 0
        const dy = p.y < r.y ? r.y - p.y : p.y > r.y + r.height ? p.y - r.y - r.height : 0
        const d = Math.hypot(dx, dy)
        const side = dx >= dy ? (p.x < r.x ? "to its left" : "to its right") : (p.y < r.y ? "above it" : "below it")
        if (!best || d < best.d) best = { n, d, side }
    }
    return best ? { node: ref(best.n)!, side: best.side } : undefined
}

/** A laser press by its path (window points): a point (it hardly moved), a
 *  circle (its ends meet, or it comes back over its start), or a trace. */
export function laserKind(win: Point[]): "point" | "circle" | "underline" | "trace" {
    const box = boundsOf(win)
    if (Math.max(box.width, box.height) < STILL) return "point"
    const first = win[0], last = win[win.length - 1]
    const size = Math.max(box.width, box.height)
    if (Math.hypot(last.x - first.x, last.y - first.y) <= CLOSED * size) return "circle"
    if (Math.abs(turning(win, Math.max(2, 0.05 * Math.min(box.width, box.height)))) >= TURNS) return "circle"
    return box.height <= FLAT * box.width ? "underline" : "trace"
}

/** How far a path turns, signed, in half turns: on points at least `step` apart, so the hand's jitter does not count. */
function turning(win: Point[], step: number): number {
    let sum = 0, last = win[0], dir: number | undefined
    for (const p of win) {
        if (Math.hypot(p.x - last.x, p.y - last.y) < step) continue
        const d = Math.atan2(p.y - last.y, p.x - last.x)
        if (dir !== undefined) {
            let turn = d - dir
            while (turn > Math.PI) turn -= 2 * Math.PI
            while (turn < -Math.PI) turn += 2 * Math.PI
            sum += turn
        }
        dir = d
        last = p
    }
    return sum / Math.PI
}

/** An act the laser made. */
export function isLaserAct(kind: string | undefined): boolean {
    return kind === "point" || kind === "circle" || kind === "underline" || kind === "trace"
}

/** The level shown: its document and the way into it. */
function placeKey(b: VoiceBoard): string {
    return `${b.doc ?? b.file ?? ""}\n${b.level ?? ""}`
}

/** After going elsewhere, the graph settles this long, ms: what differs then is not an edit. */
const SETTLES = 600
const BACK = "back out to the board"
/** An editor closed and another opened within this, ms, is one step. */
const SAME_STEP = 50

/** `edit`: after each edit on the level shown; `leave`: the person went to
 *  another level or board: the graph and the board left behind, and when; `settle`: the graph
 *  shown there is all there. */
export function createActCapture(host: VoiceHost, now: () => number, on: { edit?: () => void; leave?: (left: Graph, from: VoiceBoard, t: number) => void; settle?: () => void } = {}): ActCapture {
    const acts: VoiceAct[] = []
    const hovers: VoiceAct[] = []
    let lastHover = -Infinity
    let press: Press | null = null
    let graph = host.getGraph()
    let place = host.getBoard()
    let movedAt = -Infinity
    let selection = host.getSelection()

    const toBoard = (x: number, y: number) => {
        const v = host.getViewport()
        return v ? { x: (x - v.x) / v.scale, y: (y - v.y) / v.scale } : { x, y }
    }
    const byId = (g: Graph) => new Map(g.nodes.map((n) => [n.id, n]))

    /** A laser press: a point, a loop (a circle) or a line (a trace), with
     *  each picture it covered and where on it. */
    const laserAct = (p: Press): VoiceAct => {
        const tEnd = Math.max(p.heldUntil, p.t)
        const box = boundsOf(p.win)
        const g = host.getGraph()
        const kind = laserKind(p.win)
        const still = kind === "point"
        const first = p.win[0]
        const area = still ? { x: first.x, y: first.y, width: 0, height: 0 } : box
        const under = still ? [nodeAt(g, first.x, first.y)].filter((n): n is GraphNode => !!n) : nodesUnder(g, area)
        const spots = under.map((n) => spotOn(host, n, area)).filter((s): s is VoiceSpot => !!s)
        const act: VoiceAct = {
            kind, t: p.t, tEnd, point: p.point, end: p.end, tool: p.tool,
            ...(under[0] ? { node: ref(under[0]) } : {}),
            ...(kind === "point" ? {} : { path: thin(p.board, PATH_POINTS) }),
            ...(spots.length ? { spots } : {}),
        }
        if (!under.length) {
            const near = nearest(g, first)
            if (near) act.near = near
        }
        return act
    }

    /** A press in an editor: a laser's stroke, else a click; a still one says what it was on. */
    const surfaceAct = (p: Press, on: NonNullable<Press["on"]>): VoiceAct => {
        const kind = laserKind(p.win)
        const laser = p.tool === "laser"
        const pick = laser || kind === "point" ? surfacePick(on.surface, on.down, kind, p.win) : null
        return {
            kind: laser ? kind : "click", t: p.t, tEnd: Math.max(p.heldUntil, p.t), node: p.node, place: on.place, point: p.point, end: p.end, tool: p.tool,
            ...(laser && kind !== "point" ? { path: thin(p.win, PATH_POINTS) } : {}),
            ...(pick ? { detail: pick.text, ...(pick.data !== undefined ? { data: pick.data } : {}) } : {}),
        }
    }

    const closePress = () => {
        if (!press) return
        const p = press
        press = null
        if (p.on) {
            if (!p.used) acts.push(surfaceAct(p, p.on))
            return
        }
        noteSelection(p)
        if (p.used) return
        if (p.tool === "laser") {
            acts.push(laserAct(p))
            return
        }
        if (!p.node) return
        const g = host.getGraph()
        const n = g.nodes.find((x) => x.id === p.node!.id)
        const spot = n ? spotOn(host, n, { x: p.win[0].x, y: p.win[0].y, width: 0, height: 0 }) : undefined
        const act: VoiceAct = { kind: "click", t: p.t, tEnd: Math.max(p.heldUntil, p.t), node: p.node, point: p.point, end: p.end, tool: p.tool, ...(spot ? { spots: [spot] } : {}) }
        acts.push(act)
    }

    const keepHover = (act: VoiceAct) => {
        hovers.push(act)
        if (hovers.length > HOVERS) hovers.shift()
    }

    /** The cursor with no button down: runs of it resting on one node. */
    const noteHover = (x: number, y: number, t: number) => {
        if (t - lastHover < HOVER_EVERY) return
        lastHover = t
        const on = voiceSurface()
        if (on) {
            const place = on.placeAt(x, y)
            const prev = hovers[hovers.length - 1]
            if (prev && prev.node?.id === on.node.id && prev.place === place && t - prev.tEnd <= HOVER_MERGE) {
                prev.tEnd = t
                prev.point = { x, y }
            } else keepHover({ kind: "hover", t, tEnd: t, node: on.node, place, point: { x, y }, tool: on.tool() })
            return
        }
        const n = nodeAt(host.getGraph(), x, y)
        if (!n) return
        const spot = spotOn(host, n, { x, y, width: 0, height: 0 })
        const prev = hovers[hovers.length - 1]
        if (prev && prev.node?.id === n.id && prev.place === undefined && t - prev.tEnd <= HOVER_MERGE) {
            prev.tEnd = t
            if (spot) prev.spots = [spot]
            prev.point = toBoard(x, y)
            return
        }
        keepHover({ kind: "hover", t, tEnd: t, node: ref(n), point: toBoard(x, y), tool: host.getTool(), ...(spot ? { spots: [spot] } : {}) })
    }

    // A selection that changed with no press on its node: Cmd+A, an add.
    const noteSelection = (p: Press | null) => {
        const next = host.getSelection()
        const changed = next.length !== selection.length || next.some((id, i) => id !== selection[i])
        selection = next
        if (!changed || next.length === 0) return
        if (p && p.node && next.includes(p.node.id)) return
        if (acts.some((a) => a.kind === "add" && a.node && next.includes(a.node.id) && now() - a.t < 500)) return
        const node = ref(byId(graph).get(next[0]))
        if (node) acts.push({ kind: "select", t: now(), tEnd: now(), node, more: next.length - 1, tool: host.getTool() })
    }

    /** Another level, or another board, is shown: its nodes were not added,
     *  nor the old ones removed. */
    const follow = () => {
        const b = host.getBoard()
        const t = now()
        if (placeKey(b) === placeKey(place)) {
            place = b
            if (t - movedAt >= SETTLES) return
            graph = host.getGraph()
            on.settle?.()
            return
        }
        const sameBoard = (b.doc ?? b.file) === (place.doc ?? place.file)
        const to = b.level ? `into "${b.levelName || b.level.split("/").pop()}"` : sameBoard ? BACK : `to the board "${b.name}"`
        const left = graph
        const from = place
        press = null
        place = b
        movedAt = t
        graph = host.getGraph()
        selection = host.getSelection()
        acts.push({ kind: "open", t, tEnd: t, place: to })
        on.leave?.(left, from, t)
    }

    const onEdit = (kind: string) => {
        follow()
        if (now() - movedAt < SETTLES) return
        const before = byId(graph)
        const beforeWires = new Set(graph.connections.map((c) => c.id))
        graph = host.getGraph()
        const after = byId(graph)
        const t = now()
        const from = press ?? null
        for (const c of graph.connections) {
            if (beforeWires.has(c.id)) continue
            acts.push({ kind: "wire", t: from?.t ?? t, tEnd: t, from: ref(after.get(c.fromNodeId)), to: ref(after.get(c.toNodeId)), point: from?.point, end: from?.end, tool: from?.tool })
            if (from) from.used = true
        }
        for (const n of graph.nodes) {
            const old = before.get(n.id)
            if (!old) {
                acts.push({ kind: "add", t, tEnd: t, node: ref(n), tool: host.getTool() })
            } else if (from && (old.x !== n.x || old.y !== n.y) && !from.used) {
                acts.push({ kind: "move", t: from.t, tEnd: t, node: ref(n), point: from.point, end: from.end, tool: from.tool })
                from.used = true
            }
        }
        if (kind === "paint-stroke" && from && from.node && !from.used) {
            acts.push({ kind: "paint", t: from.t, tEnd: t, node: from.node, ...(from.on ? { place: from.on.place } : {}), point: from.point, end: from.end, tool: from.tool })
            from.used = true
        }
        noteSelection(from)
        on.edit?.()
    }
    const unsubscribe = host.subscribeEdits(onEdit)
    // An editor over the board is no other board: its edits are this one's (no `leave`).
    const offSurface = onVoiceSurface((next) => {
        closePress()
        const t = now()
        const last = acts[acts.length - 1]
        // One editor in another's place is one step, not out and in.
        if (next && last?.kind === "open" && last.place === BACK && t - last.t < SAME_STEP) acts.pop()
        acts.push({ kind: "open", t, tEnd: t, place: next ? `into ${next.name}` : BACK })
    })

    return {
        follow,
        pressing: () => press !== null && now() - press.heldUntil < HELD_STILL,
        settle(any = false) {
            if (press && (any || now() - press.heldUntil >= HELD_STILL)) closePress()
        },
        forget(before) {
            for (const list of [acts, hovers]) {
                const kept = list.filter((a) => a.tEnd >= before)
                if (kept.length < list.length) list.splice(0, list.length, ...kept)
            }
        },
        snapshot() {
            const all = [...acts, ...hovers]
            if (press?.on) return [...all, { kind: press.tool === "laser" ? "trace" : "click", t: press.t, tEnd: press.heldUntil, node: press.node, place: press.on.place, point: press.point, end: press.end, tool: press.tool }]
            if (!press || press.used || (!press.node && press.tool !== "laser")) return all
            if (press.tool === "laser") return [...all, { kind: "trace", t: press.t, tEnd: press.heldUntil, point: press.point, end: press.end, tool: press.tool, ...(press.node ? { node: press.node } : {}) }]
            return [...all, { kind: "click", t: press.t, tEnd: press.heldUntil, node: press.node, point: press.point, end: press.end, tool: press.tool }]
        },
        pointerDown(e) {
            closePress()
            const t = now()
            const surface = voiceSurface()
            if (surface) {
                const at = { x: e.x, y: e.y }
                press = { t, point: at, end: at, heldUntil: t, node: surface.node, tool: surface.tool(), used: false, win: [at], board: [], on: { surface, place: surface.placeAt(e.x, e.y), down: e } }
                return
            }
            const point = toBoard(e.containerX, e.containerY)
            press = { t, point, end: point, heldUntil: t, node: ref(nodeAt(host.getGraph(), e.x, e.y)), tool: host.getTool(), used: false, win: [{ x: e.x, y: e.y }], board: [point] }
        },
        pointerMove(e) {
            if (!press) {
                if (e.buttons === 0) noteHover(e.x, e.y, now())
                return
            }
            if (e.buttons === 0) closePress()
            else {
                press.end = press.on ? { x: e.x, y: e.y } : toBoard(e.containerX, e.containerY)
                press.heldUntil = now()
                press.win.push({ x: e.x, y: e.y })
                if (!press.on) press.board.push(press.end)
            }
        },
        dispose() {
            closePress()
            unsubscribe()
            offSurface()
        },
    }
}
