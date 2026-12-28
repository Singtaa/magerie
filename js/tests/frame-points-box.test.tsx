// The points box (docs/frame-points-box-design.md): with two or more points
// selected in points mode, a box around them scales and turns them
// together, as the joint box does members. A corner or edge scales about the
// opposite one (Shift keeps the aspect), the turn zone turns about the box's
// centre (Shift for 15° steps) and the label reads the angle, each gesture
// one undo entry, the dragged corner snapping as a point does. The geometry
// is points-box.test.ts; selecting points is frame-multi-point.test.tsx.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, getElement, getText, pressKey, pointerSequence, primaryModifier } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorAnchor } from "../src/graph-model"
import { TooltipProvider } from "../src/tooltip"

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }
}
const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0, corner: true })
// A diamond: points 0 and 1 make a 50 x 50 box whose top-right and
// bottom-left corners hold no point.
const D: VectorPath = {
    id: "d", anchors: [A(200, 150), A(250, 200), A(200, 250), A(150, 200)],
    closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
}

interface Host { graph: Graph; undo: () => void; cursor: () => number }
function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host | null } }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    host.current = { graph, undo, cursor: () => actionLog.getCursor() }
    return (
        <TooltipProvider>
            <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => handleAction(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
        </TooltipProvider>
    )
}
function mount(): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.injectModifierState(0)
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={{ nodes: [frame()], connections: [], annotations: { strokes: [], paths: [D] } }} host={host} />)
    flushAll()
    hideFrameContents()
    return host
}

const SHIFT = () => magerie.Modifier.Shift
const CTRL = () => magerie.Modifier.Ctrl
const tap = (x: number, y: number, modifiers = 0) => pointerSequence([{ type: "down", x, y, modifiers }, { type: "up", x, y, modifiers }])
/** Opens the diamond's points and selects `pts`, the first with a click. */
function select(pts: [number, number][]) {
    tap(200, 200)
    pressKey("Enter", "Enter")
    pts.forEach(([x, y], i) => tap(x, y, i === 0 ? 0 : SHIFT()))
}
const centre = (id: string) => { const r = getElement(id)!.getScreenRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }
const corner = (name: "tl" | "tr" | "br" | "bl") => centre(`lasso-transform-handle-corner-${name}`)
function drag(from: { x: number; y: number }, to: { x: number; y: number }, modifiers = 0, end = true) {
    pointerSequence([{ type: "down", x: from.x, y: from.y, modifiers }])
    for (const k of [0.25, 0.5, 0.75, 1]) pointerSequence([{ type: "move", x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, modifiers }])
    if (end) pointerSequence([{ type: "up", x: to.x, y: to.y, modifiers }])
}
const pts = (host: { current: Host | null }) => host.current!.graph.annotations!.paths!.find(p => p.id === "d")!.anchors.map(a => [Math.round(a.x), Math.round(a.y)])
const near = (a: number, b: number, eps = 1) => Math.abs(a - b) <= eps

describe("frame points box - when it shows", () => {
    test("two points: a box round them, the label its size", () => {
        mount()
        select([[200, 150], [250, 200]])
        expect(elementExists("vector-points-box")).toBe(true)
        const tl = corner("tl"), br = corner("br")
        expect([near(tl.x, 200), near(tl.y, 150), near(br.x, 250), near(br.y, 200)]).toEqual([true, true, true, true])
        expect(getText("frame-size-label-text")).toBe("50 × 50")
    })

    test("held out: one point, points on one line, or the points shut: no points box", () => {
        mount()
        select([[200, 150]])
        expect(elementExists("vector-points-box")).toBe(false)
        tap(150, 200, SHIFT())
        tap(250, 200)
        tap(150, 200, SHIFT())
        expect(elementExists("vector-points-box")).toBe(false)
        pressKey("Escape", "Escape")
        pressKey("Escape", "Escape")
        expect(elementExists("vector-points-box")).toBe(false)
    })
})

describe("frame points box - scale and turn", () => {
    test("a corner drag scales the points about the opposite corner, one undo entry; the rest stay", () => {
        const host = mount()
        select([[200, 150], [250, 200]])
        const before = host.current!.cursor()
        // Ctrl: no snapping, so the numbers are the drag's.
        drag(corner("tr"), { x: 300, y: 100 }, CTRL())
        expect(pts(host)).toEqual([[200, 100], [300, 200], [200, 250], [150, 200]])
        expect(host.current!.cursor()).toBe(before + 1)
        // Still selected, the box on them.
        expect(elementExists("vector-anchor-selected-0") && elementExists("vector-anchor-selected-1")).toBe(true)
        host.current!.undo()
        flushAll()
        expect(pts(host)).toEqual([[200, 150], [250, 200], [200, 250], [150, 200]])
    })

    test("the turn zone turns the points about the box's centre, Shift in 15° steps, the label the angle", () => {
        const host = mount()
        select([[200, 150], [250, 200]])
        const c = { x: 225, y: 175 }
        // The turn handle above the box: the style bar lifts clear of it.
        const p0 = centre("lasso-transform-handle-rotate")
        const r = Math.hypot(p0.x - c.x, p0.y - c.y)
        const a0 = Math.atan2(p0.y - c.y, p0.x - c.x)
        const at = (k: number) => ({ x: c.x + r * Math.cos(a0 + (Math.PI / 2) * (k / 8)), y: c.y + r * Math.sin(a0 + (Math.PI / 2) * (k / 8)) })
        pointerSequence([{ type: "down", x: p0.x, y: p0.y, modifiers: SHIFT() }])
        for (let k = 1; k <= 8; k++) pointerSequence([{ type: "move", ...at(k), modifiers: SHIFT() }])
        expect(getText("frame-size-label-text")).toBe("90°")
        pointerSequence([{ type: "up", ...at(8), modifiers: SHIFT() }])
        // A quarter turn clockwise: (200, 150) to (250, 150), (250, 200) to (200, 200).
        expect(pts(host)).toEqual([[250, 150], [200, 200], [200, 250], [150, 200]])
    })

    test("the dragged corner snaps as a point does; Ctrl held, it does not", () => {
        const host = mount()
        select([[200, 150], [250, 200]])
        // x 302 is 2 px from the Frame's centre line (300).
        drag(corner("tr"), { x: 302, y: 152 })
        expect(pts(host)[1]).toEqual([300, 200])
        host.current!.undo()
        flushAll()
        drag(corner("tr"), { x: 302, y: 152 }, CTRL())
        expect(pts(host)[1]).toEqual([302, 200])
    })

    test("held out: a press on a selected point still drags the points, not the box", () => {
        const host = mount()
        select([[200, 150], [250, 200]])
        drag({ x: 200, y: 150 }, { x: 213, y: 161 }, CTRL())
        expect(pts(host)).toEqual([[213, 161], [263, 211], [200, 250], [150, 200]])
    })

    test("Cmd+A then a corner scales the whole path", () => {
        const host = mount()
        tap(200, 200)
        pressKey("Enter", "Enter")
        pressKey("a", "KeyA", primaryModifier())
        expect(elementExists("vector-points-box")).toBe(true)
        // The top-right corner (250, 150) holds no point.
        drag(corner("tr"), { x: 350, y: 50 }, CTRL())
        // x2 about the bottom-left corner (150, 250).
        expect(pts(host)).toEqual([[250, 50], [350, 150], [250, 250], [150, 150]])
    })
})
