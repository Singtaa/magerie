// Anchor snapping in a path's edit mode (Figma): a dragged anchor snaps to
// the Frame, to the other members' edges and centres, and to every other
// anchor, its own path's included. Engine half: frame-snap's point lines;
// board half: VectorEditOverlay through useFrameSnap.beginAnchor.

import React, { useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, pointerSequence, pressKey, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { hideFrameContents } from "./node-graph-utils"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorAnchor, VectorGroup } from "../src/graph-model"
import { snapTargets, snapPoint, snapMove, type Box, type SnapOptions } from "../src/frame-snap"
import { TooltipProvider } from "../src/tooltip"

const FRAME: Box = { minX: 0, minY: 0, maxX: 400, maxY: 300 }
const ON: SnapOptions = { tolerance: 6, objects: true, pixel: true }

describe("frame anchor snap: point targets", () => {
    test("a point attracts on each axis, and its guide runs to it", () => {
        const t = snapTargets(FRAME, [], new Set(), false, [{ id: "pt", x: 125, y: 162 }])
        const r = snapPoint(127.4, 163.2, t, ON)
        expect([r.x, r.y]).toEqual([125, 162])
        const gx = r.guides.find(g => g.axis === "x")!
        expect([gx.value, gx.from, gx.to]).toEqual([125, 162, 162])
    })

    test("points take no part in equal spacing", () => {
        // Two points 100 apart either side of a box would be a spacing match
        // if they were boxes.
        const pts = [{ id: "a", x: 100, y: 50 }, { id: "b", x: 300, y: 50 }]
        const asPoints = snapTargets(FRAME, [], new Set(), false, pts)
        expect(asPoints.boxes).toHaveLength(0)
        const r = snapMove({ minX: 177, minY: 40, maxX: 217, maxY: 60 }, asPoints, { ...ON, pixel: false })
        expect(r.gaps.some(g => g.equal)).toBe(false)
    })
})

// The board

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }
}

const at = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
function poly(id: string, pts: Array<[number, number]>): VectorPath {
    return { id, anchors: pts.map(([x, y]) => at(x, y)), closed: true, style: { fill: "#4a7bd0", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }
}

// World = screen. p1: a square; p3: a square to its right; p4: a notched
// shape whose anchor 2 (325, 262) is on no edge or centre line of any box.
const P1 = poly("p1", [[130, 140], [190, 140], [190, 200], [130, 200]])
const P3 = poly("p3", [[360, 180], [440, 180], [440, 230], [360, 230]])
const P4 = poly("p4", [[300, 250], [340, 250], [325, 262], [340, 290], [300, 290]])

interface Host { graph: Graph }
function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host | null } }) {
    const { graph, handleAction } = useGraphActions(initial)
    const ref = useRef(host)
    ref.current.current = { graph }
    return (
        <TooltipProvider>
            <NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => handleAction(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
        </TooltipProvider>
    )
}

function mount(paths: VectorPath[] = [P1, P3, P4], groups?: VectorGroup[]): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={{ nodes: [frame()], connections: [], annotations: { strokes: [], paths, ...(groups ? { groups } : {}) } }} host={host} />)
    flushAll()
    // Contents, left of a Frame this near the board's edge, would cover it.
    hideFrameContents()
    return host
}

const anchorsOf = (host: { current: Host | null }, id: string) =>
    host.current!.graph.annotations!.paths!.find(p => p.id === id)!.anchors.map(a => [a.x, a.y])

/** Tap p1, open its points, then drag its anchor `i` to (x, y). */
function dragAnchor(i: number, x: number, y: number, opts: { ctrl?: boolean; keepDown?: boolean } = {}) {
    magerie.injectPointerEvent("down", 160, 170)
    magerie.injectPointerEvent("up", 160, 170)
    flushAll()
    pressKey("Enter", "Enter")
    // Press on the anchor point itself (inside its dot), so the raw drag
    // lands exactly on (x, y).
    expect(elementExists(`vector-anchor-${i}`)).toBe(true)
    const sx = P1.anchors[i].x, sy = P1.anchors[i].y
    const mods = opts.ctrl ? { modifiers: magerie.Modifier.Ctrl } : undefined
    magerie.injectPointerEvent("down", sx, sy)
    magerie.injectPointerEvent("move", (sx + x) / 2, (sy + y) / 2, mods)
    magerie.injectPointerEvent("move", x, y, mods)
    flushAll()
    if (!opts.keepDown) {
        magerie.injectPointerEvent("up", x, y, mods)
        flushAll()
    }
}

describe("frame anchor snap: dragging an anchor in edit mode", () => {
    test("an anchor snaps to another member's edge and to its own path's anchor", () => {
        const host = mount()
        // p1's top-right anchor to just short of p3's left edge (x 360), a
        // pixel below its own top-left anchor's y (140).
        dragAnchor(1, 357.4, 141.3)
        expect(anchorsOf(host, "p1")[1]).toEqual([360, 140])
        // The others stay put.
        expect(anchorsOf(host, "p1")[0]).toEqual([130, 140])
    })

    test("an anchor snaps to another path's anchor that is on no box line", () => {
        const host = mount()
        dragAnchor(2, 327.2, 263.1)
        expect(anchorsOf(host, "p1")[2]).toEqual([325, 262])
    })

    test("mid-drag the red guides show where it snapped, and they go at the release", () => {
        mount()
        dragAnchor(2, 327.2, 263.1, { keepDown: true })
        // Frame space: world 325 -> 225, 262 -> 162.
        expect(elementExists("frame-snap-guide-x-225")).toBe(true)
        expect(elementExists("frame-snap-guide-y-162")).toBe(true)
        magerie.injectPointerEvent("up", 327.2, 263.1)
        flushAll()
        expect(elementExists("frame-snap-guides")).toBe(false)
    })

    test("Ctrl held: the anchor lands where the pointer is", () => {
        const host = mount()
        // Liveness: without Ctrl the same drag snaps (the second test).
        dragAnchor(2, 327.2, 263.1, { ctrl: true })
        const [x, y] = anchorsOf(host, "p1")[2]
        expect(x).toBeCloseTo(327.2, 3)
        expect(y).toBeCloseTo(263.1, 3)
    })

    test("inside a scaled group: it snaps where it is drawn, and stores through the group (#993)", () => {
        // g1 scales 2x about Frame-local (150, 50) = world (250, 150). q is
        // stored at 250..270 x 150..170, drawn at 250..290 x 150..190.
        const g1: VectorGroup = {
            id: "g1", frameId: "vf1", order: 0,
            transform: { pivot: { x: 150, y: 50 }, translate: { x: 0, y: 0 }, scale: { x: 2, y: 2 }, rotation: 0, opacity: 1 },
        }
        const q: VectorPath = { ...poly("q", [[250, 150], [270, 150], [270, 170], [250, 170]]), parentId: "g1" }
        const host = mount([q, P3], [g1])
        // Cmd-tap picks the grouped path itself; (280, 180) is inside it only
        // as drawn.
        magerie.injectPointerEvent("down", 280, 180, { modifiers: primaryModifier() })
        magerie.injectPointerEvent("up", 280, 180, { modifiers: primaryModifier() })
        flushAll()
        pressKey("Enter", "Enter")
        expect(elementExists("vector-anchor-1")).toBe(true)
        // Anchor 1 is drawn at (290, 150). Dragged to just short of p3's left
        // edge (360), 0.9 below its own anchor 0's line (150).
        magerie.injectPointerEvent("down", 290, 150)
        magerie.injectPointerEvent("move", 320, 150.5)
        magerie.injectPointerEvent("move", 357.4, 150.9)
        magerie.injectPointerEvent("up", 357.4, 150.9)
        flushAll()
        // Drawn (360, 150) is stored (250 + 110 / 2, 150).
        expect(anchorsOf(host, "q")[1]).toEqual([305, 150])
    })

    test("off every line: whole pixels", () => {
        const host = mount()
        // Nearest lines: p4 top 250 and the Frame centre 250 (9.4 away), p3
        // bottom 230 (10.6): all past the 6 px reach.
        dragAnchor(2, 250.4, 240.6)
        expect(anchorsOf(host, "p1")[2]).toEqual([250, 241])
    })
})

// Bezier handles (#1005)

// p1 with a smooth out handle on anchor 0: 20 to the right, so its end is at
// (150, 140) and the in handle mirrors it.
const P1H: VectorPath = { ...P1, anchors: P1.anchors.map((a, i) => (i === 0 ? { ...a, outDx: 20, inDx: -20 } : a)) }

const handleOf = (host: { current: Host | null }) => {
    const a = host.current!.graph.annotations!.paths!.find(p => p.id === "p1")!.anchors[0]
    return { out: [a.outDx, a.outDy], in: [a.inDx, a.inDy], at: [a.x, a.y] }
}

/** Tap p1, open its points, then drag anchor 0's out handle end to (x, y). */
function dragHandle(x: number, y: number, mods?: number) {
    pointerSequence([{ type: "down", x: 160, y: 170 }, { type: "up", x: 160, y: 170 }])
    pressKey("Enter", "Enter")
    expect(elementExists("vector-handle-0-out")).toBe(true)
    const m = mods === undefined ? {} : { modifiers: mods }
    pointerSequence([
        { type: "down", x: 150, y: 140 }, { type: "move", x: (150 + x) / 2, y: (140 + y) / 2, ...m },
        { type: "move", x, y, ...m }, { type: "up", x, y, ...m },
    ])
}

describe("frame anchor snap: Bezier handles (#1005)", () => {
    test("a handle's end snaps to another member's edge; the anchor stays", () => {
        const host = mount([P1H, P3])
        // y 182.6 is 2.6 from p3's top edge (180); x 157.4 is on no line.
        dragHandle(157.4, 182.6)
        const h = handleOf(host)
        expect(h.out).toEqual([27, 40])
        // Smooth: the in handle mirrors it; the anchor never moves.
        expect(h.in).toEqual([-27, -40])
        expect(h.at).toEqual([130, 140])
    })

    test("a handle lines up level with its own anchor", () => {
        const host = mount([P1H, P3])
        dragHandle(176.3, 141.8)
        expect(handleOf(host).out).toEqual([46, 0])
    })

    test("Shift: the handle turns to the nearest 45° step, its length kept, nothing snaps", () => {
        const host = mount([P1H, P3])
        // From the anchor (130, 140): (40, 35) is 41° -> 45°.
        dragHandle(170, 175, magerie.Modifier.Shift)
        const [ox, oy] = handleOf(host).out
        const len = Math.hypot(40, 35)
        expect(ox).toBeCloseTo(len / Math.SQRT2, 3)
        expect(oy).toBeCloseTo(len / Math.SQRT2, 3)
    })

    test("Shift: a shallow handle goes flat, at its full length", () => {
        const host = mount([P1H, P3])
        // (40, 12) is 17° -> 0°. Without Shift, y 152 snaps nowhere and would
        // stay; with it, the handle is flat at length hypot(40, 12).
        dragHandle(170, 152, magerie.Modifier.Shift)
        const [ox, oy] = handleOf(host).out
        expect(ox).toBeCloseTo(Math.hypot(40, 12), 3)
        expect(oy).toBe(0)
    })

    test("inside a scaled group, Shift's 45° is the angle as drawn (#993)", () => {
        // g1 scales 2x about world (250, 150); q's anchor 0 is stored at
        // (250, 150) with a 10-unit out handle, drawn as 20: its end at
        // (270, 150).
        const g1: VectorGroup = {
            id: "g1", frameId: "vf1", order: 0,
            transform: { pivot: { x: 150, y: 50 }, translate: { x: 0, y: 0 }, scale: { x: 2, y: 2 }, rotation: 0, opacity: 1 },
        }
        const base = poly("q", [[250, 150], [270, 150], [270, 170], [250, 170]])
        const q: VectorPath = { ...base, parentId: "g1", anchors: base.anchors.map((a, i) => (i === 0 ? { ...a, outDx: 10, inDx: -10 } : a)) }
        const host = mount([q, P3], [g1])
        const CMD = primaryModifier(), SHIFT = magerie.Modifier.Shift
        pointerSequence([{ type: "down", x: 280, y: 180, modifiers: CMD }, { type: "up", x: 280, y: 180, modifiers: CMD }])
        pressKey("Enter", "Enter")
        expect(elementExists("vector-handle-0-out")).toBe(true)
        // Drawn from the anchor: (40, 35), 41° -> 45°.
        pointerSequence([
            { type: "down", x: 270, y: 150 }, { type: "move", x: 275, y: 160, modifiers: SHIFT },
            { type: "move", x: 290, y: 185, modifiers: SHIFT }, { type: "up", x: 290, y: 185, modifiers: SHIFT },
        ])
        const a = host.current!.graph.annotations!.paths!.find(p => p.id === "q")!.anchors[0]
        // 45° as drawn, half the drawn length as stored.
        const half = Math.hypot(40, 35) / Math.SQRT2 / 2
        expect(a.outDx).toBeCloseTo(half, 3)
        expect(a.outDy).toBeCloseTo(half, 3)
        expect([a.x, a.y]).toEqual([250, 150])
    })

    test("Ctrl held: the handle lands where the pointer is", () => {
        const host = mount([P1H, P3])
        // Liveness: the same point without Ctrl snaps (the first test).
        dragHandle(157.4, 182.6, magerie.Modifier.Ctrl)
        const [ox, oy] = handleOf(host).out
        expect(ox).toBeCloseTo(27.4, 3)
        expect(oy).toBeCloseTo(42.6, 3)
    })
})
