// Enter (or Escape) in a field of the Frame's inspector closes it and the field
// keeps the keys (the field still has the "focus"); a second Escape hands
// them back: focus goes back to what had it when the field opened (pressing a
// field focuses its popover), so the arrow nudge and the board's other keys
// work then, as in Figma. Before, the field blurred to nothing and the
// board's keys were dead until a click; and the nudge took only keys the
// board itself had focus for, so not from the open Contents. The fields moved
// from Contents to the inspector right of the Frame, which takes the keys a
// frame after it opens, as Contents does; the nudge takes them from either.
// The field keys themselves: field-tab-keys.test.tsx.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300; p1 at (130, 140) 60 x 60.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, click, type, clearInput, pressKey, elementExists, pointerSequence } from "./framework"
import { showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode, useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, Graph, GraphNode } from "../src/node-graph"
import type { VectorPath } from "../src/graph-model"

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true, order: 0,
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}

let board: Graph = { nodes: [], connections: [] }

/** Board controls that can hold the keys beside the Frame: a text node's
 *  editor and a Subgraph's port handles. */
function others(): GraphNode[] {
    const slot = (nodeId: string, label: string) => ({ nodeId, label, type: "number" as const, direction: "input" as const })
    return [
        createGraphNode({ type: "text", x: 600, y: 100, id: "txt-1", label: "Text" }),
        createGraphNode({ type: "subgraph", x: 600, y: 400, id: "sg1", params: { portSlots: [slot("i1", "In 1"), slot("i2", "In 2")], assetSlots: [] } }),
    ]
}

function Board({ withOthers = false }: { withOthers?: boolean }) {
    const nodes = withOthers ? [frame(), ...others()] : [frame()]
    const initial: Graph = { nodes, connections: [], annotations: { strokes: [], paths: [rect("p1", 130, 140, 60, 60)] } }
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    board = graph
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

/** The Frame's Contents open, then p1 picked on the board; the inspector
 *  that opens for it takes the keys. */
function mount() {
    magerie.setWindowSize(1200, 900)
    mountTestHarness(<Board />)
    flushAll()
    advanceFrames(3)
    showFrameContents()
    flushAll()
    // The popover takes the keys a frame after it opens.
    advanceFrames(2)
    expect(magerie.getFocusedTestId?.()).toBe("vector-frame-popover-vf1")
    pointerSequence([{ type: "down", x: 160, y: 170 }, { type: "up", x: 160, y: 170 }])
    flushAll()
    advanceFrames(1)
}

function openX(text: string) {
    click("frame-member-x-vf1")
    flushAll()
    expect(elementExists("number-control-edit")).toBe(true)
    clearInput("number-control-edit")
    type("number-control-edit", text)
}

function arrow() {
    magerie.injectKeyboardEvent("down", "ArrowRight", "ArrowRight", 0)
    magerie.injectKeyboardEvent("up", "ArrowRight", "ArrowRight", 0)
    flushAll()
    advanceFrames(2)
}

const left = () => Math.min(...(board.annotations?.paths?.find(p => p.id === "p1")?.anchors.map(a => a.x) ?? [NaN]))

describe("a second Escape in an inspector field hands the keys back to the board", () => {
    test("Enter commits and the field keeps the keys; Escape then puts focus back on the inspector, and an arrow nudges the member", () => {
        mount()
        expect(magerie.getFocusedTestId?.()).toBe("frame-inspector-panel-vf1")
        openX("150")
        pressKey("Enter", "Enter")
        flushAll()
        advanceFrames(1)
        // Liveness: the field committed and closed.
        expect(elementExists("number-control-edit")).toBe(false)
        const at = left()
        expect(at).not.toBe(130)
        expect(magerie.getFocusedTestId?.()).toBe("number-control-edit-held")
        // Held: the arrow is the field's.
        arrow()
        expect(left()).toBe(at)
        pressKey("Escape", "Escape")
        flushAll()
        expect(magerie.getFocusedTestId?.()).toBe("frame-inspector-panel-vf1")
        arrow()
        expect(left()).toBe(at + 1)
    })

    test("Escape cancels and the field keeps the keys; a second Escape puts focus back on the inspector, and an arrow nudges the member", () => {
        mount()
        openX("150")
        pressKey("Escape", "Escape")
        flushAll()
        advanceFrames(1)
        expect(elementExists("number-control-edit")).toBe(false)
        expect(left()).toBe(130)
        expect(magerie.getFocusedTestId?.()).toBe("number-control-edit-held")
        pressKey("Escape", "Escape")
        flushAll()
        expect(magerie.getFocusedTestId?.()).toBe("frame-inspector-panel-vf1")
        arrow()
        expect(left()).toBe(131)
    })

    test("with the field open, an arrow is the field's: it nudges nothing", () => {
        mount()
        openX("150")
        arrow()
        expect(left()).toBe(130)
        // Liveness: the field still had the keys, so Enter commits it.
        expect(elementExists("number-control-edit")).toBe(true)
        pressKey("Enter", "Enter")
        flushAll()
        expect(left()).not.toBe(130)
    })

    test("with nothing selected and the Contents focused, an arrow nudges nothing; a member picked there nudges", () => {
        magerie.setWindowSize(1200, 900)
        mountTestHarness(<Board />)
        flushAll()
        advanceFrames(3)
        showFrameContents()
        flushAll()
        advanceFrames(2)
        expect(magerie.getFocusedTestId?.()).toBe("vector-frame-popover-vf1")
        arrow()
        expect(left()).toBe(130)
        // The same key from the same focus, with the member picked in Contents.
        click("vfrow-p1")
        flushAll()
        expect(magerie.getFocusedTestId?.()).toBe("vector-frame-popover-vf1")
        arrow()
        expect(left()).toBe(131)
    })

    // Only the board, the Frame's Contents and its inspector hand the arrows
    // on: any other control that holds the keys keeps them, even one that
    // lets an arrow by.
    for (const [what, holder] of [
        ["a text node's editor", "text-editor-txt-1"],
        ["a Subgraph's port handle (Up / Down are its own; Right passes it by)", "port-reorder-handle-sg1-in-i1"],
    ] as const) {
        test(`a member selected and ${what} focused: the arrow nudges nothing`, () => {
            magerie.setWindowSize(1200, 900)
            mountTestHarness(<Board withOthers />)
            flushAll()
            advanceFrames(3)
            showFrameContents()
            flushAll()
            advanceFrames(2)
            click("vfrow-p1")
            flushAll()
            expect(magerie.setFocusByTestId(holder)).toBe(true)
            flushAll()
            arrow()
            expect(left()).toBe(130)
            // Liveness: the same press from the Contents nudges.
            magerie.setFocusByTestId("vector-frame-popover-vf1")
            flushAll()
            arrow()
            expect(left()).toBe(131)
        })
    }
})
