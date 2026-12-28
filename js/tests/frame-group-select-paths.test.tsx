// Group or member: which one a click on the board picks, Figma's model, one
// test per path (after a group is cloned and moved away, a double click picks
// a child, and the group can be picked again on the Frame):
// - a click picks the outermost group; a double-click goes one level in;
// - Esc with a member picked picks its group, Esc again lets go;
// - a click on the Frame's empty area or beside the group leaves it, so the
//   next click picks the outermost group again;
// - Enter picks the children, Shift+Enter the parent;
// - a group's copy (Cmd+D) is a group like the first: its members hang off
//   the copy, and a click on one picks the copy.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getElement, elementExists, pressKey, pointerSequence, advanceFrames, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { hideFrameContents } from "./node-graph-utils"
import { useGraphActions } from "../src/node-graph"
import type { Graph, GraphNode, VectorPath, VectorGroup } from "../src/graph-model"
import type { NodeGraphAction } from "../src/node-graph/types"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }
const CMD = primaryModifier()
const SHIFT = magerie.Modifier.Shift

function frame(): GraphNode {
    return { id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false } }
}
/** A bar 100 wide, 10 tall at world y. */
const bar = (id: string, y: number, parentId?: string): VectorPath =>
    ({ id, anchors: [A(200, y), A(300, y), A(300, y + 10), A(200, y + 10)], closed: true, style: RED, frameId: "vf1", ...(parentId ? { parentId } : {}) })

interface Host { graph: () => Graph; undo: () => void }
const host: Host = { graph: () => ({ nodes: [], connections: [] }), undo: () => {} }
function Board({ initial }: { initial: Graph }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    host.graph = () => graph
    host.undo = undo
    return <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => handleAction(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
}

/** g1 holds m1 (y 200..210) and inner group h1, which holds m2 (y 240..250);
 *  l1 (y 320..330) is loose in the Frame. */
function mount() {
    const groups: VectorGroup[] = [{ id: "g1", frameId: "vf1", order: 0, name: "Outer" }, { id: "h1", frameId: "vf1", parentId: "g1", order: 1, name: "Inner" }]
    const graph: Graph = { nodes: [frame()], connections: [], annotations: { strokes: [], paths: [bar("m1", 200, "g1"), bar("m2", 240, "h1"), bar("l1", 320)], groups } }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<Board initial={graph} />)
    advanceFrames(2)
    flushAll()
    // The Frame is near the board's left edge, where Contents would cover it.
    hideFrameContents()
}
// The taps' own clock, in seconds, as the OS stamps a press (#488). A
// double-click is judged by the events' stamps when they have them and by
// the wall clock when they do not (utils/pressTime.ts), so unstamped taps
// under a loaded machine arrived more than the double-click window apart
// and were two single clicks (#1202). Stamped, two taps are 50 ms apart
// however long the flush between them took.
let tapClock = 1000
function tap(x: number, y: number, modifiers = 0) {
    tapClock += 0.05
    pointerSequence([{ type: "down", x, y, modifiers, timestamp: tapClock }])
    pointerSequence([{ type: "up", x, y, modifiers, timestamp: tapClock }])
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
const esc = () => { pressKey("Escape", "Escape"); magerie.forceRender(); flushAll() }

describe("group or member: a click and a double-click", () => {
    test("a click picks the outermost group", () => {
        mount()
        tap(220, 245)
        expect(boxHeight()).toBe(50)
        expect(pathSelected("m2")).toBe(false)
    })

    test("a double-click goes one level in", () => {
        mount()
        tap(220, 245); tap(220, 245)
        expect(boxHeight()).toBe(10)
        expect(pathSelected("m2")).toBe(false)
        tap(220, 245)
        tap(220, 245)
        expect(pathSelected("m2")).toBe(true)
    })
})

describe("group or member: leaving a group on the board", () => {
    test("after a double-click in, a click on the Frame's empty area leaves: the next click picks the outermost group", () => {
        mount()
        tap(220, 205); tap(220, 205)
        expect(pathSelected("m1")).toBe(true)
        tap(400, 380)
        expect(pathSelected("m1")).toBe(false)
        expect(boxHeight()).toBe(null)
        tap(220, 205)
        expect(pathSelected("m1")).toBe(false)
        expect(boxHeight()).toBe(50)
    })

    test("after a double-click in, a click off the Frame leaves too", () => {
        mount()
        tap(220, 205); tap(220, 205)
        expect(pathSelected("m1")).toBe(true)
        tap(800, 700)
        tap(220, 205)
        expect(boxHeight()).toBe(50)
    })

    test("after a double-click in, a click on a shape beside the group leaves", () => {
        mount()
        tap(220, 205); tap(220, 205)
        expect(pathSelected("m1")).toBe(true)
        tap(220, 325)
        expect(pathSelected("l1")).toBe(true)
        tap(220, 205)
        expect(boxHeight()).toBe(50)
    })
})

describe("group or member: Esc steps out", () => {
    test("Esc with a member picked picks its group; Esc again lets go", () => {
        mount()
        tap(220, 205); tap(220, 205)
        expect(pathSelected("m1")).toBe(true)
        esc()
        expect(pathSelected("m1")).toBe(false)
        expect(boxHeight()).toBe(50)
        esc()
        expect(boxHeight()).toBe(null)
        // Let go, not entered: a click picks the outermost group again.
        tap(220, 205)
        expect(boxHeight()).toBe(50)
    })

    test("Esc on an inner group picks its parent", () => {
        mount()
        tap(220, 245); tap(220, 245)
        expect(boxHeight()).toBe(10)
        esc()
        expect(boxHeight()).toBe(50)
    })
})

describe("group or member: a group's copy", () => {
    function duplicateG1(): { copy: VectorGroup; members: VectorPath[] } {
        tap(220, 205)
        expect(boxHeight()).toBe(50)
        pressKey("d", "KeyD", CMD)
        magerie.forceRender(); flushAll()
        const a = host.graph().annotations!
        const copy = a.groups!.find(g => g.id !== "g1" && g.id !== "h1" && g.parentId === undefined)!
        expect(copy).toBeTruthy()
        const inner = a.groups!.filter(g => g.parentId === copy.id)
        const members = a.paths!.filter(p => p.parentId === copy.id || inner.some(g => g.id === p.parentId))
        return { copy, members }
    }

    test("Cmd+D on a group: the copy's members hang off the copy and its inner copy, none off the first", () => {
        mount()
        const { copy, members } = duplicateG1()
        const a = host.graph().annotations!
        expect(a.groups!.length).toBe(4)
        expect(members.length).toBe(2)
        expect(members.every(p => p.id !== "m1" && p.id !== "m2")).toBe(true)
        expect(a.paths!.find(p => p.id === "m1")!.parentId).toBe("g1")
        expect(a.paths!.find(p => p.id === "m2")!.parentId).toBe("h1")
        expect(copy.frameId).toBe("vf1")
    })

    test("Cmd+D, then undo: back to the first group alone", () => {
        mount()
        duplicateG1()
        host.undo()
        flushAll()
        const a = host.graph().annotations!
        expect(a.groups!.map(g => g.id).sort()).toEqual(["g1", "h1"])
        expect(a.paths!.map(p => p.id).sort()).toEqual(["l1", "m1", "m2"])
    })

    test("a click on the copy's member picks the copy; double-click in, a click on empty Frame, and the copy is picked again", () => {
        mount()
        const { members } = duplicateG1()
        const m1c = members.find(p => p.parentId !== undefined && !host.graph().annotations!.groups!.find(g => g.id === p.parentId)!.parentId)!
        const at = { x: m1c.anchors[0].x + 20, y: m1c.anchors[0].y + 5 }
        tap(400, 380)
        expect(boxHeight()).toBe(null)
        tap(at.x, at.y)
        expect(boxHeight()).toBe(50)
        tap(at.x, at.y)
        expect(pathSelected(m1c.id)).toBe(true)
        tap(400, 380)
        tap(at.x, at.y)
        expect(pathSelected(m1c.id)).toBe(false)
        expect(boxHeight()).toBe(50)
    })
})

describe("group or member: Enter and Shift+Enter", () => {
    test("Enter picks the children, Shift+Enter the parent", () => {
        mount()
        tap(220, 205)
        pressKey("Enter", "Enter")
        expect(pathSelected("m1")).toBe(true)
        pressKey("Enter", "Enter", SHIFT)
        expect(pathSelected("m1")).toBe(false)
        expect(boxHeight()).toBe(50)
    })
})
