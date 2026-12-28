// The board keeps its keys when the focused element goes away (hotkeys
// review 4.2.12).
//
// Keys reach the focused element and bubble up from it. The board's own raw
// keys (Space to pan, the member nudge, the glide arrows) are on the board's
// root, so they work only while focus is on the board or inside it. A field
// that unmounts while it has focus left focus on nothing: a slider's typed
// value committed with Enter, cancelled with Escape or closed by a click
// outside, and Space did not pan again until the next click on the board.
// Space comes the OS's way (docs/testing-api.md, "The OS Key Path").

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, pointerSequence, click, getRect } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { getNodeGraphDebugState, showFrameContents } from "./node-graph-utils"
import { useGraphActions, createGraphNode } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorAnchor, VectorPath } from "../src/graph-model"
import type { FrameState } from "../src/node-types"

const MUST = { mustRun: "the OS key path: a broken sender must fail, not skip" }

function board(): Graph {
    return { nodes: [createGraphNode({ type: "blur", id: "b", x: 120, y: 100 })], connections: [] }
}

const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })

/** A States Frame vf1 at (100, 100), 400 x 300, holding a 100 x 40 bar m1
 *  at (150, 150): its inspector shows m1's Opacity as a slider row. */
function frameBoard(): Graph {
    const states: FrameState[] = [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }]
    const frame: GraphNode = {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, states, activeState: 0 },
    }
    // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
    const m1: VectorPath = { id: "m1", anchors: [A(150, 150), A(250, 150), A(250, 190), A(150, 190)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }
    return { nodes: [frame], connections: [], annotations: { strokes: [], paths: [m1] } }
}

let live: Graph = { nodes: [], connections: [] }

function Board({ initial = board() }: { initial?: Graph }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    live = graph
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

function mount(initial?: Graph) {
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<Board initial={initial} />)
    advanceFrames(2)
    magerie.setFocusByTestId("node-graph")
    flushAll()
}

function tick() {
    flushAll()
    advanceFrames(3)
    flushAll()
}

function space(type: "down" | "up") {
    expect(magerie._sendOSKeyForTests("Space", 0, type)).toBe(true)
    flushAll()
}

/** How far a Space+drag of (150, 100) on empty board moved the view. */
function spaceDragPan() {
    const before = getNodeGraphDebugState().viewport
    space("down")
    pointerSequence([
        { type: "down", x: 700, y: 500 },
        { type: "move", x: 770, y: 550 },
        { type: "move", x: 850, y: 600 },
        { type: "up", x: 850, y: 600 },
    ])
    space("up")
    const v = getNodeGraphDebugState().viewport
    return { x: v.x - before.x, y: v.y - before.y }
}

/** Open the radius slider's typed-value editor: it has focus. */
function openEditor() {
    click("driven-value-b-radius")
    tick()
    // Liveness: the editor is open and focused.
    expect(magerie.findElementByTestId("node-slider-edit")).toBeTruthy()
    expect(magerie.getFocusedTestId?.()).toBe("node-slider-edit")
}

describe("a field that closes gives the keys back to the board (4.2.12)", () => {
    test("control: Space+drag pans with the board focused", MUST, () => {
        mount()
        expect(spaceDragPan()).toEqual({ x: 150, y: 100 })
    })

    // Enter and Escape close the field and it keeps the keys (fieldKeys);
    // Escape then lets go.
    test("a slider's typed value committed with Enter, then let go with Escape: Space still pans", MUST, () => {
        mount()
        openEditor()
        magerie.injectKey("Enter", "Enter")
        tick()
        expect(magerie.findElementByTestId("node-slider-edit")).toBeFalsy()
        magerie.injectKey("Escape", "Escape")
        tick()
        expect(spaceDragPan()).toEqual({ x: 150, y: 100 })
    })

    test("cancelled with Escape, then let go with a second: Space still pans", MUST, () => {
        mount()
        openEditor()
        magerie.injectKey("Escape", "Escape")
        tick()
        expect(magerie.findElementByTestId("node-slider-edit")).toBeFalsy()
        magerie.injectKey("Escape", "Escape")
        tick()
        expect(spaceDragPan()).toEqual({ x: 150, y: 100 })
    })

    test("a field in a Frame's inspector, let go after Enter: focus lands on the inspector, and an arrow nudges the member", () => {
        mount(frameBoard())
        showFrameContents()
        tick()
        click("vfrow-m1")
        tick()
        click("frame-member-opacity-value-vf1")
        tick()
        // Liveness: Opacity's typed value is open and has the keys.
        expect(magerie.getFocusedTestId?.()).toBe("node-slider-edit")
        magerie.injectKey("Enter", "Enter")
        tick()
        expect(magerie.findElementByTestId("node-slider-edit")).toBeFalsy()
        expect(magerie.getFocusedTestId?.()).toBe("node-slider-edit-held")
        magerie.injectKey("Escape", "Escape")
        tick()
        expect(magerie.getFocusedTestId?.()).toBe("frame-inspector-panel-vf1")
        const left = () => Math.min(...(live.annotations?.paths?.find(p => p.id === "m1")?.anchors.map(a => a.x) ?? [NaN]))
        expect(left()).toBe(150)
        magerie.injectKeyboardEvent("down", "ArrowRight", "ArrowRight", 0)
        magerie.injectKeyboardEvent("up", "ArrowRight", "ArrowRight", 0)
        tick()
        expect(left()).toBe(151)
    })

    test("closed by a click outside it: Space still pans", MUST, () => {
        mount()
        openEditor()
        const node = getRect("node-b")
        magerie.injectClick(node.x + node.width + 200, node.y + 40)
        tick()
        expect(magerie.findElementByTestId("node-slider-edit")).toBeFalsy()
        expect(spaceDragPan()).toEqual({ x: 150, y: 100 })
    })
})
