// Enter and Shift+Enter walk a Frame's group tree, Figma's keys
// (help.figma.com "Select layers and objects": Select Child Enter, Select
// Parent Shift+Enter). Enter on a selected group selects all its children
// (members and groups) and enters it, so the next click picks inside;
// Shift+Enter selects the parent group, or clears at the top. Enter's four
// existing uses (an animated Frame's preview, a path's points, a lasso
// transform's commit, a Flipbook's play) keep the key where they are.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getElement, elementExists, pressKey, getPathBounds, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { Graph, GraphNode, VectorPath, VectorGroup } from "../src/graph-model"
import type { NodeGraphAction } from "../src/node-graph/types"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const CMD = primaryModifier()
const SHIFT = magerie.Modifier.Shift

function frame(params: Record<string, unknown> = {}): GraphNode {
    return { id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false, ...params } }
}
/** A bar 100 wide, 10 tall at world y. */
const bar = (id: string, y: number, parentId: string): VectorPath =>
    ({ id, anchors: [A(200, y), A(300, y), A(300, y + 10), A(200, y + 10)], closed: true, style: RED, frameId: "vf1", parentId })

/** g1 holds m1 (y 200..210) and inner group h1, which holds m2 (y 240..250). */
function mount(params: Record<string, unknown> = {}): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const groups: VectorGroup[] = [{ id: "g1", frameId: "vf1", order: 0, name: "Outer" }, { id: "h1", frameId: "vf1", parentId: "g1", order: 1, name: "Inner" }]
    const graph: Graph = { nodes: [frame(params)], connections: [], annotations: { strokes: [], paths: [bar("m1", 200, "g1"), bar("m2", 240, "h1")], groups } }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
    flushAll()
    return log
}
function tap(x: number, y: number, modifiers = 0) {
    magerie.injectPointerEvent("down", x, y, { modifiers }); flushAll()
    magerie.injectPointerEvent("up", x, y, { modifiers }); flushAll()
    magerie.forceRender(); flushAll()
}
/** The group box's height on screen, or null when no group box shows. */
function boxHeight(): number | null {
    if (!elementExists("lasso-transform-bbox")) return null
    const tl = getElement("lasso-transform-handle-corner-tl")!.getScreenRect()
    const br = getElement("lasso-transform-handle-corner-br")!.getScreenRect()
    return Math.round(br.y - tl.y)
}
const pathSelected = (id: string) => elementExists(`vector-path-selection-${id}`)

describe("frame group keys - Enter steps in", () => {
    test("Enter on a selected group selects its children; the next click picks inside", () => {
        mount()
        tap(220, 205)
        // Liveness: the click selected g1, whose box spans both bars (50).
        expect(boxHeight()).toBe(50)
        pressKey("Enter", "Enter")
        // Its children now: m1 and h1, one joint box around both (50). A path
        // beside a group is a mixed selection, so m1 shows no points.
        expect(pathSelected("m1")).toBe(true)
        expect(pathSelected("m2")).toBe(false)
        expect(elementExists("vector-body")).toBe(false)
        expect(boxHeight()).toBe(50)
        // Entered: a click on m2 picks h1 (one level in), not g1.
        tap(220, 245)
        expect(boxHeight()).toBe(10)
    })

    test("Enter again goes one more level in", () => {
        mount()
        tap(220, 245)
        expect(boxHeight()).toBe(50)
        pressKey("Enter", "Enter")
        // Select h1 alone (a click on m2 picks it, entered at g1), then Enter.
        tap(220, 245)
        expect(boxHeight()).toBe(10)
        pressKey("Enter", "Enter")
        // m2 alone: its own box; one more Enter opens its points.
        expect(pathSelected("m2")).toBe(true)
        expect(boxHeight()).toBe(10)
        pressKey("Enter", "Enter")
        expect(elementExists("vector-body")).toBe(true)
        expect(boxHeight()).toBe(null)
    })
})

describe("frame group keys - Shift+Enter steps out", () => {
    test("Shift+Enter on a member selects its group", () => {
        mount()
        tap(220, 245, CMD)
        // Liveness: the member itself.
        expect(pathSelected("m2")).toBe(true)
        pressKey("Enter", "Enter", SHIFT)
        expect(pathSelected("m2")).toBe(false)
        expect(boxHeight()).toBe(10)
        pressKey("Enter", "Enter", SHIFT)
        expect(boxHeight()).toBe(50)
    })

    test("Shift+Enter on a top-level group clears the selection", () => {
        mount()
        tap(220, 205)
        expect(boxHeight()).toBe(50)
        pressKey("Enter", "Enter", SHIFT)
        expect(boxHeight()).toBe(null)
        expect(pathSelected("m1")).toBe(false)
        // Cleared, not entered: a click picks the outermost group again.
        tap(220, 245)
        expect(boxHeight()).toBe(50)
    })
})

describe("frame group keys - Enter's other uses keep it", () => {
    test("in an animated Frame, Enter on a selected group still steps in (the preview's Enter wants the Frame itself selected)", () => {
        mount({ keyframes: { playhead: 0, tracks: { m1: { pivot: { x: 150, y: 105 }, rotation: [{ t: 0, v: 0 }, { t: 1, v: 1 }] } } } })
        tap(220, 205)
        expect(boxHeight()).toBe(50)
        pressKey("Enter", "Enter")
        // Stepped in: m1 is selected, under the joint box around m1 and h1.
        expect(pathSelected("m1")).toBe(true)
        expect(boxHeight()).toBe(50)
    })

    test("a lone path keeps Enter for its points: Enter opens and closes them, and Shift+Enter then steps out", () => {
        mount()
        tap(220, 205, CMD)
        pressKey("Enter", "Enter")
        expect(elementExists("vector-body")).toBe(true)
        pressKey("Enter", "Enter")
        // Closed back to m1's own box (10); nothing was stepped into.
        expect(elementExists("vector-body")).toBe(false)
        expect(pathSelected("m1")).toBe(true)
        expect(boxHeight()).toBe(10)
        // In points mode Shift+Enter closes them; with the box, it steps out.
        pressKey("Enter", "Enter")
        pressKey("Enter", "Enter", SHIFT)
        expect(elementExists("vector-body")).toBe(false)
        expect(pathSelected("m1")).toBe(true)
        pressKey("Enter", "Enter", SHIFT)
        expect(boxHeight()).toBe(50)
    })

    test("Enter walks in to a lone path, which then keeps Enter for its points; Shift+Enter walks back out", () => {
        mount()
        tap(220, 205)
        pressKey("Enter", "Enter")
        // m1 and h1: a mixed selection, no chrome of m1's own, so Enter is
        // the group's and steps into h1: m2 alone, shown by its box.
        expect(elementExists("vector-body")).toBe(false)
        pressKey("Enter", "Enter")
        expect(pathSelected("m2")).toBe(true)
        expect(elementExists("vector-body")).toBe(false)
        expect(boxHeight()).toBe(10)
        // Now Enter is the path's: it opens m2's points, nothing is stepped into.
        pressKey("Enter", "Enter")
        expect(elementExists("vector-body")).toBe(true)
        expect(Math.abs(getPathBounds("vector-body")!.y - 240) < 3).toBe(true)
        expect(boxHeight()).toBe(null)
        // Shift+Enter closes them, then steps out: h1, then g1.
        pressKey("Enter", "Enter", SHIFT)
        expect(elementExists("vector-body")).toBe(false)
        expect(pathSelected("m2")).toBe(true)
        pressKey("Enter", "Enter", SHIFT)
        expect(pathSelected("m2")).toBe(false)
        expect(boxHeight()).toBe(10)
        pressKey("Enter", "Enter", SHIFT)
        expect(boxHeight()).toBe(50)
    })
})
