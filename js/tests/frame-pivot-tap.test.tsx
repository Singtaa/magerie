// A tap on a member box's pivot dot reaches the member under it (#1017, Figma):
// the dot passes the press through (PointerEvent.passThrough), so the board's
// own click rules run there, double-click included. A drag on the dot still
// moves the pivot. The boxes with a dot: the joint box, the group box, and a
// path or image box past base.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, pointerSequence, elementExists, getElement, primaryModifier } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorGroup } from "../src/graph-model"

function frame(params: Record<string, unknown> = {}): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 500, height: 400, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 500, height: 400, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false }, ...params },
    }
}
const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const RING = { fill: "none", stroke: "#0000ff", strokeWidth: 4 }
const rect = (id: string, x0: number, y0: number, x1: number, y1: number, extra: Partial<VectorPath> = {}): VectorPath =>
    ({ id, anchors: [A(x0, y0), A(x1, y0), A(x1, y1), A(x0, y1)], closed: true, style: RED, frameId: "vf1", ...extra })

function RoundTrip({ initial }: { initial: Graph }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}
function mount(paths: VectorPath[], groups: VectorGroup[] = [], params: Record<string, unknown> = {}) {
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={{ nodes: [frame(params)], connections: [], annotations: { strokes: [], paths, groups } }} />)
    flushAll()
    hideFrameContents()
}

const tap = (x: number, y: number, modifiers = 0) => pointerSequence([{ type: "down", x, y, modifiers }, { type: "up", x, y, modifiers }])
const centre = (id: string) => { const r = getElement(id)!.getScreenRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }
/** The pivot dot's centre on screen; it must sit over (240..260, 160..180). */
function dot(): { x: number; y: number } {
    expect(elementExists("lasso-transform-hit-pivot")).toBe(true)
    const d = centre("lasso-transform-pivot")
    expect([d.x > 240 && d.x < 260, d.y > 160 && d.y < 180]).toEqual([true, true])
    return d
}
/** The box's width on screen, or null with no box. */
function boxWidth(): number | null {
    if (!elementExists("lasso-transform-handle-corner-br")) return null
    return Math.round(centre("lasso-transform-handle-corner-br").x - centre("lasso-transform-handle-corner-tl").x)
}
const pathSelected = (id: string) => elementExists(`vector-path-selection-${id}`)

// p1 and p3 either side; p2, 20 px, under the middle (250, 170).
const P1 = rect("p1", 150, 150, 190, 190)
const P2 = rect("p2", 240, 160, 260, 180)
const P3 = rect("p3", 310, 150, 350, 190)

describe("frame pivot dot: a tap reaches the member under it", () => {
    test("joint box: a tap on its dot selects the member under it", () => {
        mount([P1, P2, P3])
        tap(170, 170)
        tap(330, 170, magerie.Modifier.Shift)
        expect(boxWidth()).toBe(200)
        const d = dot()
        tap(d.x, d.y)
        expect([pathSelected("p2"), pathSelected("p1"), pathSelected("p3")]).toEqual([true, false, false])
        expect(boxWidth()).toBe(20)
    })

    test("group box: a tap on its dot selects the loose member under it", () => {
        mount([{ ...P1, parentId: "g1" }, P2, { ...P3, parentId: "g1" }], [{ id: "g1", frameId: "vf1", order: 0, name: "Group" }])
        tap(170, 170)
        expect(boxWidth()).toBe(200)
        const d = dot()
        tap(d.x, d.y)
        expect(pathSelected("p2")).toBe(true)
        expect(boxWidth()).toBe(20)
    })

    test("group box: a double-click on its dot enters the group at the member under it", () => {
        mount([{ ...P1, parentId: "g1" }, { ...P2, parentId: "g1" }, { ...P3, parentId: "g1" }], [{ id: "g1", frameId: "vf1", order: 0, name: "Group" }])
        tap(170, 170)
        expect(boxWidth()).toBe(200)
        const d = dot()
        // A second later, so the selecting tap and the first dot tap are not
        // a double-click on the group themselves.
        const now = Date.now
        Date.now = () => now() + 1000
        try {
            // The first tap is a plain click inside the selected group: it stays.
            tap(d.x, d.y)
            expect(boxWidth()).toBe(200)
            tap(d.x, d.y)
        } finally { Date.now = now }
        expect(pathSelected("p2")).toBe(true)
        expect(boxWidth()).toBe(20)
    })

    test("group box: a Cmd-click on its dot deep-selects the member under it in one tap", () => {
        mount([{ ...P1, parentId: "g1" }, { ...P2, parentId: "g1" }, { ...P3, parentId: "g1" }], [{ id: "g1", frameId: "vf1", order: 0, name: "Group" }])
        tap(170, 170)
        // Liveness: the group is selected whole.
        expect(boxWidth()).toBe(200)
        const d = dot()
        const now = Date.now
        Date.now = () => now() + 1000
        try {
            tap(d.x, d.y, primaryModifier())
        } finally { Date.now = now }
        expect([pathSelected("p2"), pathSelected("p1"), pathSelected("p3")]).toEqual([true, false, false])
        expect(boxWidth()).toBe(20)
    })

    test("path box past base: a tap on its dot inside a ring selects the member in the ring", () => {
        const states = [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }]
        mount([rect("p1", 150, 130, 350, 210, { style: RING }), P2], [], { states, activeState: 1 })
        // The ring's left side.
        tap(151, 170)
        expect(boxWidth()).toBe(200)
        const d = dot()
        tap(d.x, d.y)
        expect(pathSelected("p2")).toBe(true)
        expect(boxWidth()).toBe(20)
    })

    test("a drag on the dot still moves the pivot, and the selection stays", () => {
        mount([{ ...P1, parentId: "g1" }, P2, { ...P3, parentId: "g1" }], [{ id: "g1", frameId: "vf1", order: 0, name: "Group" }])
        tap(170, 170)
        const d = dot()
        pointerSequence([{ type: "down", x: d.x, y: d.y }])
        for (let i = 1; i <= 4; i++) pointerSequence([{ type: "move", x: d.x + 10 * i, y: d.y + 10 * i }])
        pointerSequence([{ type: "up", x: d.x + 40, y: d.y + 40 }])
        const moved = centre("lasso-transform-pivot")
        expect([Math.abs(moved.x - (d.x + 40)) <= 2, Math.abs(moved.y - (d.y + 40)) <= 2]).toEqual([true, true])
        expect(pathSelected("p2")).toBe(false)
        expect(boxWidth()).toBe(200)
    })
})
