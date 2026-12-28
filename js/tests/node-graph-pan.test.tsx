import React from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, pointerSequence } from "./framework"
import {
    getNodeGraphDebugState,
    NodeGraphWithProviders,
} from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"

const createTestGraph = (): Graph => ({
    nodes: [
        {
            id: "node-a",
            type: "noise",
            x: 100,
            y: 100,
            width: 160,
            height: 80,
            label: "Node A",
            inputs: [],
            outputs: [{ id: "out", name: "Output", type: "image" }],
        },
    ],
    connections: [],
})

/** Focus the node-graph so keyboard events reach it */
function focusNodeGraph() {
    magerie.setFocusByTestId("node-graph")
    flushAll()
}

describe("NodeGraph Pan", () => {
    beforeEach(() => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createTestGraph()} />)
    })

    describe("Middle mouse button pan", () => {
        test("MB3 drag pans viewport", () => {
            const before = getNodeGraphDebugState().viewport

            // Middle-button pointer down at (200, 200)
            pointerSequence([{ type: "down", x: 200, y: 200, button: 1 }])

            // Drag to (300, 250) — delta of (+100, +50)
            pointerSequence([{ type: "move", x: 300, y: 250 }])

            // Release
            pointerSequence([{ type: "up", x: 300, y: 250, button: 1 }])

            const after = getNodeGraphDebugState().viewport
            expect(after.x).toBe(before.x + 100)
            expect(after.y).toBe(before.y + 50)
        })

        test("MB3 does not trigger box selection or node interaction", () => {
            // Middle-button drag over a node
            pointerSequence([{ type: "down", x: 100, y: 100, button: 1 }])
            pointerSequence([{ type: "move", x: 200, y: 200 }])

            const state = getNodeGraphDebugState()
            // Should not start box selection
            expect(state.dragType).toBe("idle")
            // Should not select any nodes
            expect(state.selectedNodeIds.length).toBe(0)

            pointerSequence([{ type: "up", x: 200, y: 200, button: 1 }])
        })
    })

    describe("Space+click-drag pan", () => {
        test("Space+drag pans viewport", () => {
            focusNodeGraph()
            const before = getNodeGraphDebugState().viewport

            // Press space (hold)
            magerie.injectKeyboardEvent("down", " ", "Space")
            flushAll()

            // Left-click and drag in clear empty space (right of node-a, which now
            // has a title pill rendered just below the body)
            pointerSequence([{ type: "down", x: 350, y: 200 }])
            pointerSequence([{ type: "move", x: 500, y: 300 }])
            pointerSequence([{ type: "up", x: 500, y: 300 }])

            // Release space
            magerie.injectKeyboardEvent("up", " ", "Space")
            flushAll()

            const after = getNodeGraphDebugState().viewport
            expect(after.x).toBe(before.x + 150)
            expect(after.y).toBe(before.y + 100)
        })

        test("Space release ends pan mid-drag", () => {
            focusNodeGraph()
            const before = getNodeGraphDebugState().viewport

            // Press space, start dragging in empty space (right of node-a)
            magerie.injectKeyboardEvent("down", " ", "Space")
            flushAll()
            pointerSequence([{ type: "down", x: 350, y: 200 }])
            pointerSequence([{ type: "move", x: 450, y: 250 }])

            // Release space mid-drag — should end pan
            magerie.injectKeyboardEvent("up", " ", "Space")
            flushAll()

            const afterSpaceUp = getNodeGraphDebugState().viewport
            // Should have panned by (100, 50)
            expect(afterSpaceUp.x).toBe(before.x + 100)
            expect(afterSpaceUp.y).toBe(before.y + 50)

            // Further mouse movement should NOT continue panning
            pointerSequence([{ type: "move", x: 550, y: 350 }])
            pointerSequence([{ type: "up", x: 550, y: 350 }])

            const afterMove = getNodeGraphDebugState().viewport
            expect(afterMove.x).toBe(afterSpaceUp.x)
            expect(afterMove.y).toBe(afterSpaceUp.y)
        })

        test("Space held does not interfere with normal clicks after release", () => {
            focusNodeGraph()

            // Press and release space (no drag)
            magerie.injectKeyboardEvent("down", " ", "Space")
            flushAll()
            magerie.injectKeyboardEvent("up", " ", "Space")
            flushAll()

            // Click on the node to select it
            const nodeEl = magerie.findElementByTestId("node-node-a")
            expect(nodeEl).toBeDefined()
            const rect = nodeEl!.getScreenRect()
            pointerSequence([{ type: "down", x: rect.x + 40, y: rect.y + 12 }])
            pointerSequence([{ type: "up", x: rect.x + 40, y: rect.y + 12 }])

            const state = getNodeGraphDebugState()
            expect(state.selectedNodeIds).toContain("node-a")
        })

        test("Repeat space keydown events are ignored", () => {
            focusNodeGraph()
            const before = getNodeGraphDebugState().viewport

            // First space down
            magerie.injectKeyboardEvent("down", " ", "Space")
            flushAll()

            // Start pan in empty space (right of node-a)
            pointerSequence([{ type: "down", x: 350, y: 200 }])
            pointerSequence([{ type: "move", x: 400, y: 225 }])

            // Continue panning — repeat keydowns should not reset pan origin
            pointerSequence([{ type: "move", x: 450, y: 250 }])

            pointerSequence([{ type: "up", x: 450, y: 250 }])
            magerie.injectKeyboardEvent("up", " ", "Space")
            flushAll()

            const after = getNodeGraphDebugState().viewport
            expect(after.x).toBe(before.x + 100)
            expect(after.y).toBe(before.y + 50)
        })
    })
})
