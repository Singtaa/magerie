// The points lasso (docs/frame-points-lasso-design.md): with a path's points
// open, Q turns on a lasso, and a drag draws a loop that selects the points
// inside it as it grows. While it is on, the points box's handles and the
// selected points keep their drags; every other press lassos. The loop rule
// is points-lasso.test.ts; selecting points is frame-multi-point.test.tsx.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, getElement, pressKey, pointerSequence, primaryModifier } from "./framework"
import { getNodeGraphDebugState, hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorAnchor, VectorGroup } from "../src/graph-model"
import { TooltipProvider } from "../src/tooltip"

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }
}
const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0, corner: true })
// A diamond: points 0 (top), 1 (right), 2 (bottom), 3 (left).
const D: VectorPath = {
    id: "d", anchors: [A(200, 150), A(250, 200), A(200, 250), A(150, 200)],
    closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
}

interface Host { graph: Graph }
function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host | null } }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.current = { graph }
    return (
        <TooltipProvider>
            <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => handleAction(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
        </TooltipProvider>
    )
}
function mount(paths: VectorPath[] = [D], groups: VectorGroup[] = []): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.injectModifierState(0)
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={{ nodes: [frame()], connections: [], annotations: { strokes: [], paths, groups } }} host={host} />)
    flushAll()
    hideFrameContents()
    return host
}

const SHIFT = () => magerie.Modifier.Shift
const CTRL = () => magerie.Modifier.Ctrl
type Pt = [number, number]
const tap = (x: number, y: number, modifiers = 0) => pointerSequence([{ type: "down", x, y, modifiers }, { type: "up", x, y, modifiers }])
/** Opens the diamond's points: a click on it, then Enter. */
function openPoints(at: Pt = [200, 200]) {
    tap(at[0], at[1])
    pressKey("Enter", "Enter")
}
const lassoKey = () => pressKey("q", "KeyQ")
/** A loop through `pts`, pressed at the first and let go at the last, each leg in steps. */
function loop(pts: Pt[], modifiers = 0, end = true) {
    pointerSequence([{ type: "down", x: pts[0][0], y: pts[0][1], modifiers }])
    for (let i = 1; i < pts.length; i++) {
        const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]
        for (const k of [0.25, 0.5, 0.75, 1]) pointerSequence([{ type: "move", x: x0 + (x1 - x0) * k, y: y0 + (y1 - y0) * k, modifiers }])
    }
    const last = pts[pts.length - 1]
    if (end) pointerSequence([{ type: "up", x: last[0], y: last[1], modifiers }])
}
function drag(from: Pt, to: Pt, modifiers = 0) {
    pointerSequence([{ type: "down", x: from[0], y: from[1], modifiers }])
    for (const k of [0.25, 0.5, 0.75, 1]) pointerSequence([{ type: "move", x: from[0] + (to[0] - from[0]) * k, y: from[1] + (to[1] - from[1]) * k, modifiers }])
    pointerSequence([{ type: "up", x: to[0], y: to[1], modifiers }])
}
const selectedPts = () => [0, 1, 2, 3].filter(i => elementExists(`vector-anchor-selected-${i}`))
const pts = (host: { current: Host | null }, id = "d") => host.current!.graph.annotations!.paths!.find(p => p.id === id)!.anchors.map(a => [Math.round(a.x), Math.round(a.y)])
const DIAMOND = [[200, 150], [250, 200], [200, 250], [150, 200]]
// Round the top and right points (0 and 1), clear of the other two. Each
// loop starts below the shape's style bar, which sits above the lasso.
const ROUND_TOP_RIGHT: Pt[] = [[180, 165], [180, 135], [275, 135], [275, 220], [235, 220]]
const centre = (id: string) => { const r = getElement(id)!.getScreenRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }

describe("frame points lasso - selecting", () => {
    test("Q, then a loop round two points selects them, the ants showing while it grows", () => {
        mount()
        openPoints()
        lassoKey()
        loop(ROUND_TOP_RIGHT, 0, false)
        expect(elementExists("vector-points-lasso-dashed")).toBe(true)
        expect(selectedPts()).toEqual([0, 1])
        pointerSequence([{ type: "up", x: 235, y: 220 }])
        expect(elementExists("vector-points-lasso-dashed")).toBe(false)
        expect(selectedPts()).toEqual([0, 1])
    })

    test("a loop that starts over the path's body lassos and moves nothing", () => {
        const host = mount()
        openPoints()
        lassoKey()
        loop([[200, 200], [130, 180], [130, 225], [190, 215]])
        expect(selectedPts()).toEqual([3])
        expect(pts(host)).toEqual(DIAMOND)
    })

    test("a press on a point not selected lassos, not drags", () => {
        const host = mount()
        openPoints()
        lassoKey()
        // Pressed on the left point, round the bottom one.
        loop([[150, 200], [185, 235], [215, 235], [215, 265], [185, 265], [170, 230]])
        expect(selectedPts().includes(2)).toBe(true)
        expect(pts(host)).toEqual(DIAMOND)
    })

    test("Shift adds to the selection", () => {
        mount()
        openPoints()
        lassoKey()
        loop([[185, 165], [185, 135], [215, 135], [215, 165]])
        loop([[185, 235], [215, 235], [215, 265], [185, 265]], SHIFT())
        expect(selectedPts()).toEqual([0, 2])
    })

    test("a press without a move clears, and the lasso stays on", () => {
        mount()
        openPoints()
        lassoKey()
        loop(ROUND_TOP_RIGHT)
        tap(400, 320)
        expect(selectedPts()).toEqual([])
        loop([[185, 235], [215, 235], [215, 265], [185, 265]])
        expect(selectedPts()).toEqual([2])
    })

    test("a grouped, turned path selects by its drawn points", () => {
        // The group turns the diamond a quarter about its centre (Frame-local
        // (100, 100)): stored point 0 (top) draws at the right (250, 200).
        const g: VectorGroup = { id: "g1", frameId: "vf1", order: 0, name: "Group", transform: { pivot: { x: 100, y: 100 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: Math.PI / 2, opacity: 1 } }
        const host = mount([{ ...D, parentId: "g1" }], [g])
        // A Cmd-click picks the member in the group, then Enter opens its points.
        tap(200, 200, primaryModifier())
        pressKey("Enter", "Enter")
        lassoKey()
        // Round the drawn right point only.
        loop([[235, 185], [265, 185], [265, 215], [235, 215]])
        expect(selectedPts()).toEqual([0])
        expect(pts(host)).toEqual(DIAMOND)
    })
})

describe("frame points lasso - what keeps its drag", () => {
    test("a selected point keeps its drag: the selection moves", () => {
        const host = mount()
        openPoints()
        lassoKey()
        loop(ROUND_TOP_RIGHT)
        drag([200, 150], [213, 161], CTRL())
        expect(pts(host)).toEqual([[213, 161], [263, 211], [200, 250], [150, 200]])
    })

    test("the points box's corner keeps its drag: the points scale", () => {
        const host = mount()
        openPoints()
        lassoKey()
        loop(ROUND_TOP_RIGHT)
        const tr = centre("lasso-transform-handle-corner-tr")
        drag([tr.x, tr.y], [300, 100], CTRL())
        expect(pts(host)).toEqual([[200, 100], [300, 200], [200, 250], [150, 200]])
    })

    test("Q again turns it off: a press on a point drags it again", () => {
        const host = mount()
        openPoints()
        lassoKey()
        lassoKey()
        drag([150, 200], [140, 210], CTRL())
        expect(pts(host)[3]).toEqual([140, 210])
    })
})

describe("frame points lasso - Escape and the way out", () => {
    test("Escape lets go of the points, then turns the lasso off, then closes the points", () => {
        const host = mount()
        openPoints()
        lassoKey()
        loop(ROUND_TOP_RIGHT)
        pressKey("Escape", "Escape")
        expect(selectedPts()).toEqual([])
        // Still on: a loop selects.
        loop(ROUND_TOP_RIGHT)
        expect(selectedPts()).toEqual([0, 1])
        pressKey("Escape", "Escape")
        pressKey("Escape", "Escape")
        // Off, and the points still open: a press on a point drags it.
        expect(elementExists("vector-anchor-3")).toBe(true)
        drag([150, 200], [140, 210], CTRL())
        expect(pts(host)[3]).toEqual([140, 210])
        pressKey("Escape", "Escape")
        pressKey("Escape", "Escape")
        expect(elementExists("vector-anchor-3")).toBe(false)
    })

    test("held out: Enter closes the points and the lasso with them", () => {
        const host = mount()
        openPoints()
        lassoKey()
        pressKey("Enter", "Enter")
        pressKey("Enter", "Enter")
        drag([150, 200], [140, 210], CTRL())
        expect(pts(host)[3]).toEqual([140, 210])
    })

    test("held out: Q with the points shut does nothing; a drag on the shape moves it", () => {
        const host = mount()
        tap(200, 200)
        lassoKey()
        drag([200, 200], [210, 200])
        expect(pts(host)).toEqual([[210, 150], [260, 200], [210, 250], [160, 200]])
    })

    test("held out: Space+drag pans with the lasso on, and selects nothing", () => {
        mount()
        openPoints()
        lassoKey()
        magerie.setFocusByTestId("node-graph")
        flushAll()
        const before = getNodeGraphDebugState().viewport
        expect(magerie._sendOSKeyForTests("Space", 0, "down")).toBe(true)
        flushAll()
        drag([180, 130], [260, 190])
        expect(magerie._sendOSKeyForTests("Space", 0, "up")).toBe(true)
        flushAll()
        const v = getNodeGraphDebugState().viewport
        expect([Math.round(v.x - before.x), Math.round(v.y - before.y)]).toEqual([80, 60])
        expect(selectedPts()).toEqual([])
    })
})
