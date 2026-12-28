// Frame points: with a path's points open (Enter), a click on its outline
// adds a point there (selected, the shape unchanged); Delete removes the
// selected point and its neighbours join; Escape drops the point, then the
// points, then the selection; the arrows
// move the selected point as a drag does (1, Shift 10, a held key one entry).
// The board's own round trip (NodeGraph emits, useGraphActions applies and
// keeps the history), so each edit is checked as ONE undo entry. The geometry is
// vector-points.test.ts; this file is the wiring.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, expectElement, getRect, pressKey, auditLayout, pointerSequence, primaryModifier } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorAnchor, VectorGroup } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"
import { ellipseAnchors, morphAnchors, nearestOnOutline } from "../src/vector"
import { TooltipProvider } from "../src/tooltip"

function frame(params: Record<string, unknown> = {}): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, ...params },
    }
}
const A = (x: number, y: number, h: Partial<VectorAnchor> = {}): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0, ...h })
function poly(id: string, pts: [number, number][], extra: Partial<VectorPath> = {}): VectorPath {
    return { id, anchors: pts.map(([x, y]) => A(x, y, { corner: true })), closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", ...extra }
}
// 150..250 x 150..250.
const S = poly("s", [[150, 150], [250, 150], [250, 250], [150, 250]])

interface Host { graph: Graph; undo: () => void; cursor: () => number; log: NodeGraphAction[] }
function RoundTrip({ initial, host, viewport }: { initial: Graph; host: { current: Host | null }; viewport: { x: number; y: number; scale: number } }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    const log = host.current?.log ?? []
    host.current = { graph, undo, cursor: () => actionLog.getCursor(), log }
    return (
        <TooltipProvider>
            <NodeGraphTestWrapper
                initialGraph={graph}
                actionLog={actionLog}
                onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }}
                activeDesignTool="pointer"
                initialViewport={viewport}
            />
        </TooltipProvider>
    )
}
function mount(paths: VectorPath[] = [S], opts: { groups?: VectorGroup[]; frameParams?: Record<string, unknown>; viewport?: { x: number; y: number; scale: number } } = {}): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.injectModifierState(0)
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={{ nodes: [frame(opts.frameParams)], connections: [], annotations: { strokes: [], paths, ...(opts.groups ? { groups: opts.groups } : {}) } }} host={host} viewport={opts.viewport ?? { x: 0, y: 0, scale: 1 }} />)
    flushAll()
    hideFrameContents()
    return host
}
const tap = (x: number, y: number, modifiers = 0) => pointerSequence([{ type: "down", x, y, modifiers }, { type: "up", x, y, modifiers }])
/** Selects the path and opens its points (a click shows its box). */
const select = (x: number, y: number, modifiers = 0) => { tap(x, y, modifiers); pressKey("Enter", "Enter") }
const hover = (x: number, y: number) => pointerSequence([{ type: "move", x, y }])
const pathOf = (host: { current: Host | null }, id: string) => host.current!.graph.annotations?.paths?.find(p => p.id === id)
const anchorsOf = (host: { current: Host | null }, id: string) => pathOf(host, id)!.anchors.map(a => [Math.round(a.x * 1000) / 1000, Math.round(a.y * 1000) / 1000])
function centreOf(id: string) { const r = getRect(id); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }
function near(a: { x: number; y: number }, b: { x: number; y: number }, eps = 0.01) {
    if (Math.abs(a.x - b.x) > eps || Math.abs(a.y - b.y) > eps) throw new Error(`expected (${b.x}, ${b.y}), got (${a.x}, ${a.y})`)
}
/** Every sampled spot of `before` lies on `after`'s outline. */
function expectSameOutline(before: readonly VectorAnchor[], after: readonly VectorAnchor[], closed = true) {
    // Probe points ON `before`: the nearest spot of `before` to a ring of
    // points around its centre.
    const cx = before.reduce((s, a) => s + a.x, 0) / before.length
    const cy = before.reduce((s, a) => s + a.y, 0) / before.length
    for (let k = 0; k < 48; k++) {
        const ang = (k / 48) * Math.PI * 2
        const on = nearestOnOutline(before, closed, cx + Math.cos(ang) * 500, cy + Math.sin(ang) * 500)!
        const d = nearestOnOutline(after, closed, on.x, on.y)!.dist
        if (d > 1e-3) throw new Error(`outline moved by ${d} near (${on.x}, ${on.y})`)
    }
}

describe("frame points - a click on the outline adds a point", () => {
    test("on an edge: a corner point there, selected; one Cmd+Z takes it out", () => {
        const host = mount()
        select(200, 200)
        expect(elementExists("vector-anchor-3")).toBe(true)
        expect(elementExists("vector-anchor-4")).toBe(false)
        const before = host.current!.cursor()
        tap(200, 152)
        expect(anchorsOf(host, "s")).toEqual([[150, 150], [200, 150], [250, 150], [250, 250], [150, 250]])
        expect(pathOf(host, "s")!.anchors[1].corner).toBe(true)
        expect(elementExists("vector-anchor-4")).toBe(true)
        expectElement("vector-anchor-selected").toBeVisible()
        near(centreOf("vector-anchor-selected"), { x: 200, y: 150 }, 0.6)
        expect(host.current!.cursor()).toBe(before + 1)
        host.current!.undo()
        flushAll()
        expect(anchorsOf(host, "s")).toEqual([[150, 150], [250, 150], [250, 250], [150, 250]])
        expect(elementExists("vector-anchor-selected")).toBe(false)
        expect(auditLayout("vector-edit-layer").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("hovering an edge shows where; the fill's middle and off the path show nothing", () => {
        mount()
        select(200, 200)
        hover(220, 153)
        expectElement("vector-segment-ghost").toBeVisible()
        near(centreOf("vector-segment-ghost"), { x: 220, y: 150 }, 0.6)
        hover(200, 200)
        expect(elementExists("vector-segment-ghost")).toBe(false)
        hover(249, 210)
        expect(elementExists("vector-segment-ghost")).toBe(true)
        hover(300, 210)
        expect(elementExists("vector-segment-ghost")).toBe(false)
    })

    test("zoomed and panned: the reach is 6 screen px, and the point lands under the pointer", () => {
        // 300%, panned: world (x, y) is screen (3x - 200, 3y - 180).
        const host = mount([S], { viewport: { x: -200, y: -180, scale: 3 } })
        const at = (x: number, y: number) => ({ x: x * 3 - 200, y: y * 3 - 180 })
        const p = at(200, 200)
        select(p.x, p.y)
        expect(elementExists("vector-anchor-3")).toBe(true)
        // 3 world px off the top edge: 9 screen px, out of reach.
        hover(at(200, 153).x, at(200, 153).y)
        expect(elementExists("vector-segment-ghost")).toBe(false)
        // 1 world px off: 3 screen px.
        hover(at(200, 151).x, at(200, 151).y)
        expectElement("vector-segment-ghost").toBeVisible()
        near(centreOf("vector-segment-ghost"), at(200, 150), 0.6)
        tap(at(200, 151).x, at(200, 151).y)
        expect(anchorsOf(host, "s")).toEqual([[150, 150], [200, 150], [250, 150], [250, 250], [150, 250]])
    })

    test("a press on an edge that moves is still a move: no point", () => {
        const host = mount()
        select(200, 200)
        pointerSequence([
            { type: "down", x: 200, y: 151 }, { type: "move", x: 215, y: 166 },
            { type: "move", x: 230, y: 181 }, { type: "up", x: 230, y: 181 },
        ])
        expect(anchorsOf(host, "s")).toEqual([[180, 180], [280, 180], [280, 280], [180, 280]])
    })

    test("on a curve: the outline stays, the new point is smooth with handles", () => {
        const e: VectorPath = { id: "e", anchors: ellipseAnchors(250, 200, 100, 60), closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }
        const host = mount([e])
        select(250, 200)
        const before = pathOf(host, "e")!.anchors
        // A spot on the outline between the right and bottom points, probed
        // from 2 px outside.
        const on = nearestOnOutline(before, true, 400, 300)!
        tap(on.x + 1.4, on.y + 1.4)
        const after = pathOf(host, "e")!.anchors
        expect(after.length).toBe(before.length + 1)
        expectSameOutline(before, after)
        const p = after[on.seg + 1]
        expect(p.inDx !== 0 || p.inDy !== 0).toBe(true)
        expect(elementExists(`vector-handle-${on.seg + 1}-in`)).toBe(true)
    })

    test("inside a scaled group: the point lands where it is drawn, stored through the group (#993)", () => {
        // g1 scales 2x about Frame-local (150, 50) = world (250, 150): q is
        // stored at 250..270 x 150..170 and drawn at 250..290 x 150..190.
        const g1: VectorGroup = {
            id: "g1", frameId: "vf1", order: 0,
            transform: { pivot: { x: 150, y: 50 }, translate: { x: 0, y: 0 }, scale: { x: 2, y: 2 }, rotation: 0, opacity: 1 },
        }
        const q = poly("q", [[250, 150], [270, 150], [270, 170], [250, 170]], { parentId: "g1" })
        const host = mount([q], { groups: [g1] })
        select(280, 180, primaryModifier())
        expect(elementExists("vector-anchor-3")).toBe(true)
        // Drawn (270, 150) on the top edge is stored (260, 150).
        tap(270, 152)
        expect(anchorsOf(host, "q")).toEqual([[250, 150], [260, 150], [270, 150], [270, 170], [250, 170]])
    })
})

describe("frame points - Delete and Escape with a point selected", () => {
    test("Delete removes the selected point and its neighbours join; again with none, the path goes", () => {
        const host = mount()
        select(200, 200)
        tap(250, 150)
        expectElement("vector-anchor-selected").toBeVisible()
        near(centreOf("vector-anchor-selected"), { x: 250, y: 150 }, 0.6)
        const before = host.current!.cursor()
        pressKey("Delete", "Delete")
        flushAll()
        expect(anchorsOf(host, "s")).toEqual([[150, 150], [250, 250], [150, 250]])
        expect(host.current!.cursor()).toBe(before + 1)
        expect(elementExists("vector-anchor-selected")).toBe(false)
        pressKey("Delete", "Delete")
        flushAll()
        expect(pathOf(host, "s")).toBe(undefined)
        host.current!.undo()
        flushAll()
        expect(anchorsOf(host, "s")).toEqual([[150, 150], [250, 250], [150, 250]])
    })

    test("a line's last-but-one point: Delete removes the path", () => {
        const line: VectorPath = { id: "l", anchors: [A(150, 300, { corner: true }), A(350, 300, { corner: true })], closed: false, style: { fill: "none", stroke: "#000000", strokeWidth: 4 }, frameId: "vf1" }
        const host = mount([line])
        select(250, 300)
        tap(350, 300)
        expect(elementExists("vector-anchor-selected")).toBe(true)
        pressKey("Delete", "Delete")
        flushAll()
        expect(pathOf(host, "l")).toBe(undefined)
    })

    test("Escape drops the point first, then the points, then the selection", () => {
        mount()
        select(200, 200)
        tap(250, 150)
        expect(elementExists("vector-anchor-selected")).toBe(true)
        pressKey("Escape", "Escape")
        flushAll()
        expect(elementExists("vector-anchor-selected")).toBe(false)
        expect(elementExists("vector-anchor-0")).toBe(true)
        pressKey("Escape", "Escape")
        flushAll()
        expect(elementExists("vector-anchor-0")).toBe(false)
        expect(elementExists("vector-path-selection-s")).toBe(true)
        pressKey("Escape", "Escape")
        flushAll()
        expect(elementExists("vector-path-selection-s")).toBe(false)
    })
})

describe("frame points - arrows move the selected point", () => {
    test("an arrow moves the point 1, Shift 10, each press one undo entry; its neighbours stay", () => {
        const host = mount()
        select(200, 200)
        tap(250, 150)
        expectElement("vector-anchor-selected").toBeVisible()
        const before = host.current!.cursor()
        magerie.injectKey("ArrowRight", "ArrowRight")
        flushAll()
        expect(anchorsOf(host, "s")).toEqual([[150, 150], [251, 150], [250, 250], [150, 250]])
        magerie.injectKey("ArrowDown", "ArrowDown", { modifiers: magerie.Modifier.Shift })
        flushAll()
        expect(anchorsOf(host, "s")).toEqual([[150, 150], [251, 160], [250, 250], [150, 250]])
        expect(host.current!.cursor()).toBe(before + 2)
        // Drawn there, still selected.
        near(centreOf("vector-anchor-1"), { x: 251, y: 160 }, 0.6)
        near(centreOf("vector-anchor-selected"), { x: 251, y: 160 }, 0.6)
        host.current!.undo()
        flushAll()
        expect(anchorsOf(host, "s")).toEqual([[150, 150], [251, 150], [250, 250], [150, 250]])
    })

    test("a held arrow previews on the board and lands as ONE undo entry on its key-up", () => {
        const host = mount()
        select(200, 200)
        tap(250, 150)
        expect(elementExists("vector-anchor-selected")).toBe(true)
        const before = host.current!.cursor()
        for (let i = 0; i < 5; i++) magerie.injectKeyboardEvent("down", "ArrowLeft", "ArrowLeft")
        flushAll()
        // Live: drawn moved, nothing recorded yet.
        near(centreOf("vector-anchor-1"), { x: 245, y: 150 }, 0.6)
        expect(anchorsOf(host, "s")).toEqual([[150, 150], [250, 150], [250, 250], [150, 250]])
        expect(host.current!.cursor()).toBe(before)
        magerie.injectKeyboardEvent("up", "ArrowLeft", "ArrowLeft")
        flushAll()
        expect(anchorsOf(host, "s")).toEqual([[150, 150], [245, 150], [250, 250], [150, 250]])
        expect(host.current!.cursor()).toBe(before + 1)
        host.current!.undo()
        flushAll()
        expect(anchorsOf(host, "s")).toEqual([[150, 150], [250, 150], [250, 250], [150, 250]])
    })

    test("with no point selected the arrows still move the whole path", () => {
        const host = mount()
        select(200, 200)
        expect(elementExists("vector-anchor-0")).toBe(true)
        expect(elementExists("vector-anchor-selected")).toBe(false)
        magerie.injectKey("ArrowRight", "ArrowRight")
        flushAll()
        expect(anchorsOf(host, "s")).toEqual([[151, 150], [251, 150], [251, 250], [151, 250]])
    })

    test("inside a scaled group: a screen step is half a stored step", () => {
        // g1 scales 2x (as the insert test above): q's corner stored (270, 150)
        // is drawn at (290, 150).
        const g1: VectorGroup = {
            id: "g1", frameId: "vf1", order: 0,
            transform: { pivot: { x: 150, y: 50 }, translate: { x: 0, y: 0 }, scale: { x: 2, y: 2 }, rotation: 0, opacity: 1 },
        }
        const q = poly("q", [[250, 150], [270, 150], [270, 170], [250, 170]], { parentId: "g1" })
        const host = mount([q], { groups: [g1] })
        select(280, 180, primaryModifier())
        tap(290, 150)
        expect(elementExists("vector-anchor-selected")).toBe(true)
        magerie.injectKey("ArrowRight", "ArrowRight", { modifiers: magerie.Modifier.Shift })
        flushAll()
        expect(anchorsOf(host, "q")).toEqual([[250, 150], [275, 150], [270, 170], [250, 170]])
        near(centreOf("vector-anchor-selected"), { x: 300, y: 150 }, 0.6)
    })
})

describe("frame points - Shape keys take the same edit", () => {
    // Key 1 bows the top edge upward; key 0 is the base.
    const D = (h: Partial<VectorAnchor> = {}): VectorAnchor => A(0, 0, h)
    const BOW: VectorAnchor[] = [D({ outDx: 30, outDy: -40 }), D({ inDx: -30, inDy: -40 }), D(), D()]
    const keyframes: FrameKeyframes = { tracks: { s: { anchors: [{ t: 0, v: [] }, { t: 1, v: BOW }] } }, playhead: 0 }

    test("an insert keeps every key's shape and layout, in one undo entry; the board takes the new keys", () => {
        const host = mount([S], { frameParams: { animationMode: "keyframes", keyframes } })
        select(200, 200)
        expect(elementExists("vector-anchor-0")).toBe(true)
        const keyedBefore = morphAnchors(S.anchors, BOW)
        const before = host.current!.cursor()
        tap(200, 152)
        const kf = () => (host.current!.graph.nodes[0].params as { keyframes: FrameKeyframes }).keyframes
        const base = pathOf(host, "s")!.anchors
        expect(base.length).toBe(5)
        expect(kf().tracks.s.anchors![0].v).toEqual([])
        expect(kf().tracks.s.anchors![1].v.length).toBe(5)
        expectSameOutline(S.anchors, base)
        expectSameOutline(keyedBefore, morphAnchors(base, kf().tracks.s.anchors![1].v))
        expect(host.current!.cursor()).toBe(before + 1)
        // The board read the new keys: a second insert carries them on.
        tap(250, 200)
        expect(pathOf(host, "s")!.anchors.length).toBe(6)
        expect(kf().tracks.s.anchors![1].v.length).toBe(6)
        host.current!.undo()
        host.current!.undo()
        flushAll()
        expect(pathOf(host, "s")!.anchors.length).toBe(4)
        expect(kf().tracks.s.anchors![1].v).toEqual(BOW)
    })

    // Key 1 lowers the top-right corner 20; the playhead sits on it.
    const LIFT: VectorAnchor[] = [D(), D({ y: 20 }), D(), D()]
    const lifted: FrameKeyframes = { tracks: { s: { anchors: [{ t: 0, v: [] }, { t: 1, v: LIFT }] } }, playhead: 1 }
    const kfOf = (host: { current: Host | null }) => (host.current!.graph.nodes[0].params as { keyframes: FrameKeyframes }).keyframes

    test("at a key the points sit on the drawn shape: a tap leaves the key as it was, a drag adds to it", () => {
        const host = mount([S], { frameParams: { animationMode: "keyframes", keyframes: lifted } })
        select(200, 200)
        near(centreOf("vector-anchor-1"), { x: 250, y: 170 }, 0.6)
        tap(250, 170)
        expect(elementExists("vector-anchor-selected")).toBe(true)
        expect(kfOf(host).tracks.s.anchors![1].v).toEqual(LIFT)
        pointerSequence([{ type: "down", x: 250, y: 170 }, { type: "move", x: 255, y: 170 }, { type: "move", x: 260, y: 170 }])
        pointerSequence([{ type: "up", x: 260, y: 170 }])
        expect(kfOf(host).tracks.s.anchors![1].v).toEqual([D(), D({ x: 10, y: 20 }), D(), D()])
        expect(kfOf(host).tracks.s.anchors![0].v).toEqual([])
        expect(anchorsOf(host, "s")).toEqual([[150, 150], [250, 150], [250, 250], [150, 250]])
    })

    test("an arrow edits the point as a drag does: only the playhead's key changes, one undo entry per held key", () => {
        const host = mount([S], { frameParams: { animationMode: "keyframes", keyframes: lifted } })
        select(200, 200)
        tap(250, 170)
        expect(elementExists("vector-anchor-selected")).toBe(true)
        const before = host.current!.cursor()
        for (let i = 0; i < 3; i++) magerie.injectKeyboardEvent("down", "ArrowDown", "ArrowDown")
        flushAll()
        near(centreOf("vector-anchor-1"), { x: 250, y: 173 }, 0.6)
        expect(host.current!.cursor()).toBe(before)
        magerie.injectKeyboardEvent("up", "ArrowDown", "ArrowDown")
        flushAll()
        expect(host.current!.cursor()).toBe(before + 1)
        expect(kfOf(host).tracks.s.anchors![1].v).toEqual([D(), D({ y: 23 }), D(), D()])
        expect(kfOf(host).tracks.s.anchors![0].v).toEqual([])
        expect(anchorsOf(host, "s")).toEqual([[150, 150], [250, 150], [250, 250], [150, 250]])
        near(centreOf("vector-anchor-1"), { x: 250, y: 173 }, 0.6)
        host.current!.undo()
        flushAll()
        expect(kfOf(host).tracks.s.anchors![1].v).toEqual(LIFT)
    })
})
