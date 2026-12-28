// Groups as board selections (#993), Figma's rules: a click on a grouped
// member selects its outermost group (its own box, around everything it
// holds), Cmd-click picks the member, a double-click enters the group, a
// drag on a grouped member moves the group, the group's box rotates it, and
// the arrows nudge it: the rest transform at base, a key past it.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getElement, elementExists, pixelAt, primaryModifier } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { Graph, GraphNode, VectorPath, VectorGroup } from "../src/graph-model"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { FrameKeyframes, VectorFrameParams } from "../src/node-types"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const CMD = primaryModifier()
function frame(params: Record<string, unknown> = {}): GraphNode {
    return { id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false, ...params } }
}
/** Two bars in one group: world x 200..300, y 200..210 and y 240..250. */
const bars = (): VectorPath[] => [
    { id: "m1", anchors: [A(200, 200), A(300, 200), A(300, 210), A(200, 210)], closed: true, style: RED, frameId: "vf1", parentId: "g1" },
    { id: "m2", anchors: [A(200, 240), A(300, 240), A(300, 250), A(200, 250)], closed: true, style: RED, frameId: "vf1", parentId: "g1" },
]
const G1: VectorGroup = { id: "g1", frameId: "vf1", order: 0, name: "Disk" }

function mount(params: Record<string, unknown> = {}, groups: VectorGroup[] = [G1]): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const graph: Graph = { nodes: [frame(params)], connections: [], annotations: { strokes: [], paths: bars(), groups } }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
    flushAll()
    hideFrameContents()
    return log
}
function tap(x: number, y: number, modifiers = 0) {
    magerie.injectPointerEvent("down", x, y, { modifiers }); flushAll()
    magerie.injectPointerEvent("up", x, y, { modifiers }); flushAll()
    magerie.forceRender(); flushAll()
}
function dragPath(points: Array<[number, number]>) {
    const [x0, y0] = points[0]
    magerie.injectPointerEvent("down", x0, y0); flushAll()
    for (const [x, y] of points.slice(1)) { magerie.injectPointerEvent("move", x, y); flushAll() }
    const [x1, y1] = points[points.length - 1]
    magerie.injectPointerEvent("up", x1, y1); flushAll()
}
const centre = (id: string) => { const r = getElement(id)!.getScreenRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, r } }
const isRed = (x: number, y: number) => { const p = pixelAt(x, y); return p.r > 200 && p.g < 80 && p.b < 80 }
/** The box's height on screen, from its corner handles. */
const boxHeight = () => Math.round(centre("lasso-transform-handle-corner-br").y - centre("lasso-transform-handle-corner-tl").y)
const groupWrites = (log: NodeGraphAction[]) => log.filter((a): a is Extract<NodeGraphAction, { type: "setVectorGroupProps" }> => a.type === "setVectorGroupProps" && a.transform !== undefined)

describe("frame hierarchy select - Figma's click rules", () => {
    test("a click on a grouped member selects the group: one box around both bars", () => {
        mount()
        expect(elementExists("lasso-transform-bbox")).toBe(false)
        tap(250, 205)
        expect(elementExists("lasso-transform-bbox")).toBe(true)
        const tl = centre("lasso-transform-handle-corner-tl"), br = centre("lasso-transform-handle-corner-br")
        // Both bars (50 tall), not the clicked one (10 tall).
        expect(Math.abs(br.y - tl.y - 50) < 2).toBe(true)
        expect(Math.abs(br.x - tl.x - 100) < 2).toBe(true)
        // The member's own anchor chrome stays down.
        expect(elementExists("vector-body")).toBe(false)
    })

    test("Cmd-click picks the member itself: its own box, 10 tall", () => {
        mount()
        tap(250, 205, CMD)
        expect(elementExists("vector-path-selection-m1")).toBe(true)
        expect(boxHeight()).toBe(10)
    })

    test("a double-click enters the group and picks the member: its own box", () => {
        mount()
        // Clear of the box's top mid handle, which a selected group shows.
        tap(220, 205)
        expect(boxHeight()).toBe(50)
        tap(220, 205)
        expect(elementExists("vector-path-selection-m1")).toBe(true)
        expect(boxHeight()).toBe(10)
    })
})

describe("frame hierarchy select - moving and turning a group", () => {
    test("a drag on a grouped member moves the whole group (its rest transform)", () => {
        const log = mount()
        expect(isRed(210, 245)).toBe(true)
        dragPath([[250, 245], [260, 245], [275, 245], [290, 245]])
        const w = groupWrites(log)
        expect(w.length).toBe(1)
        expect(Math.abs(w[0].transform!.translate.x - 40) < 0.01 && Math.abs(w[0].transform!.translate.y) < 0.01).toBe(true)
        // Both bars moved, not just the dragged one.
        expect(isRed(330, 205)).toBe(true)
        expect(isRed(330, 245)).toBe(true)
        expect(isRed(210, 205)).toBe(false)
        // The drag selected the group.
        expect(elementExists("lasso-transform-bbox")).toBe(true)
    })

    test("the group box's rotate handle turns the group a quarter at base", () => {
        const log = mount()
        tap(250, 205)
        const pivot = centre("lasso-transform-pivot")
        const h = centre("lasso-transform-handle-rotate")
        const r = Math.hypot(h.x - pivot.x, h.y - pivot.y)
        // From above the pivot, sweep a quarter turn clockwise.
        const pts: Array<[number, number]> = []
        for (let i = 0; i <= 6; i++) {
            const a = -Math.PI / 2 + (i / 6) * (Math.PI / 2)
            pts.push([pivot.x + r * Math.cos(a), pivot.y + r * Math.sin(a)])
        }
        dragPath(pts)
        const w = groupWrites(log)
        expect(w.length).toBe(1)
        expect(Math.abs(w[0].transform!.rotation - Math.PI / 2) < 0.05).toBe(true)
        // Stood up about the box centre (250, 225): x 225..235 and 265..275,
        // probed off the box's mid-edge handles.
        expect(isRed(230, 250)).toBe(true)
        expect(isRed(270, 250)).toBe(true)
        expect(isRed(210, 205)).toBe(false)
    })

    test("past base, the box keys the group instead (THE RULE)", () => {
        const tracks: FrameKeyframes["tracks"] = { g1: { pivot: { x: 150, y: 125 }, rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 1, v: 0 }] } }
        const log = mount({ animationMode: "keyframes", keyframes: { tracks, fps: 10, playhead: 1 } })
        tap(250, 205)
        expect(elementExists("lasso-transform-bbox")).toBe(true)
        // A press on a bar (the box takes input only on its handles), clear of
        // the bottom edge's mid handle: the selected group moves.
        magerie.injectPointerEvent("down", 220, 245); flushAll()
        for (const x of [230, 245, 260]) { magerie.injectPointerEvent("move", x, 245); flushAll() }
        // Mid-gesture the live override draws the move (this harness feeds
        // no action back into the graph, so after the commit it shows the
        // stored params again; the App does).
        expect(isRed(330, 245)).toBe(true)
        expect(isRed(330, 205)).toBe(true)
        magerie.injectPointerEvent("up", 260, 245); flushAll()
        expect(groupWrites(log).length).toBe(0)
        const kf = [...log].reverse().find(a => a.type === "paramChange" && a.paramKey === "keyframes" && !a.interim)
        expect(kf !== undefined).toBe(true)
        const value = (kf as Extract<NodeGraphAction, { type: "paramChange" }>).value as VectorFrameParams["keyframes"]
        const keys = value!.tracks.g1.translate ?? []
        const at1 = keys.find(k => Math.abs(k.t - 1) < 1e-6)
        expect(at1 !== undefined && Math.abs(at1.v.x - 40) < 0.01).toBe(true)
    })
})

describe("frame hierarchy select - arrows move a selected group", () => {
    const arrow = (key: string, modifiers = 0) => {
        magerie.setFocusByTestId("node-graph")
        magerie.injectKey(key, key, { modifiers }); flushAll()
        magerie.forceRender(); flushAll()
    }

    test("at base, Right then Shift+Down write the group's translate, one commit each", () => {
        const log = mount()
        tap(250, 205)
        expect(elementExists("lasso-transform-bbox")).toBe(true)
        arrow("ArrowRight")
        arrow("ArrowDown", magerie.Modifier.Shift)
        const w = groupWrites(log)
        expect(w.length).toBe(2)
        expect(Math.abs(w[0].transform!.translate.x - 1) < 0.01 && Math.abs(w[0].transform!.translate.y) < 0.01).toBe(true)
        expect(Math.abs(w[1].transform!.translate.x - 1) < 0.01 && Math.abs(w[1].transform!.translate.y - 10) < 0.01).toBe(true)
        // No member moved on its own.
        expect(log.some(a => a.type === "updateVectorPath")).toBe(false)
    })

    test("past base, an arrow keys the group at the playhead (THE RULE)", () => {
        const tracks: FrameKeyframes["tracks"] = { g1: { pivot: { x: 150, y: 125 }, rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 1, v: 0 }] } }
        const log = mount({ animationMode: "keyframes", keyframes: { tracks, fps: 10, playhead: 1 } })
        tap(250, 205)
        arrow("ArrowRight", magerie.Modifier.Shift)
        expect(groupWrites(log).length).toBe(0)
        const kf = [...log].reverse().find(a => a.type === "paramChange" && a.paramKey === "keyframes" && !a.interim)
        expect(kf !== undefined).toBe(true)
        const value = (kf as Extract<NodeGraphAction, { type: "paramChange" }>).value as VectorFrameParams["keyframes"]
        const at1 = (value!.tracks.g1.translate ?? []).find(k => Math.abs(k.t - 1) < 1e-6)
        expect(at1 !== undefined && Math.abs(at1.v.x - 10) < 0.01).toBe(true)
    })
})
