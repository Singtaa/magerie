import React from "react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, getElement, getRect, flushAll, pointerSequence } from "./framework"
import { NodeGraph } from "../src/node-graph"
import {
    boxSelect,
    getNodeGraphDebugState,
    selectNode,
    selectNodes,
    clearSelection,
    getPortCenter,
    NodeGraphWithProviders,
} from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"

// Test graph with multiple nodes at known positions
const createTestGraph = (): Graph => ({
    nodes: [
        {
            id: "node-a",
            type: "noise",
            x: 50,
            y: 50,
            width: 160,
            height: 80,
            label: "Node A",
            inputs: [],
            outputs: [{ id: "out", name: "Output", type: "image" }],
        },
        {
            id: "node-b",
            type: "filter",
            x: 50,
            y: 200,
            width: 160,
            height: 80,
            label: "Node B",
            inputs: [{ id: "in", name: "Input", type: "image" }],
            outputs: [{ id: "out", name: "Output", type: "image" }],
        },
        {
            id: "node-c",
            type: "export",
            x: 300,
            y: 50,
            width: 160,
            height: 80,
            label: "Node C",
            inputs: [{ id: "in", name: "Input", type: "any" }],
            outputs: [],
        },
        {
            id: "node-d",
            type: "generator",
            x: 300,
            y: 200,
            width: 160,
            height: 80,
            label: "Node D",
            inputs: [],
            outputs: [{ id: "out", name: "Output", type: "image" }],
        },
    ],
    connections: [],
})

// Test graph with connections for connection selection testing
const createGraphWithConnections = (): Graph => ({
    nodes: [
        {
            id: "source",
            type: "noise",
            x: 50,
            y: 100,
            width: 160,
            height: 80,
            label: "Source",
            inputs: [],
            outputs: [{ id: "out", name: "Output", type: "image" }],
        },
        {
            id: "filter",
            type: "filter",
            x: 300,
            y: 100,
            width: 160,
            height: 80,
            label: "Filter",
            inputs: [{ id: "in", name: "Input", type: "image" }],
            outputs: [{ id: "out", name: "Output", type: "image" }],
        },
        {
            id: "output",
            type: "export",
            x: 550,
            y: 100,
            width: 160,
            height: 80,
            label: "Output",
            inputs: [{ id: "in", name: "Input", type: "any" }],
            outputs: [],
        },
    ],
    connections: [
        {
            id: "conn1",
            fromNodeId: "source",
            fromPortId: "out",
            toNodeId: "filter",
            toPortId: "in",
        },
        {
            id: "conn2",
            fromNodeId: "filter",
            fromPortId: "out",
            toNodeId: "output",
            toPortId: "in",
        },
    ],
})

// Basic Box Selection Tests

describe("Box Selection - Basic", () => {
    test("drag on empty background starts box selection", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Start drag on empty area (far from any nodes)
        const startX = 600
        const startY = 400

        pointerSequence([{ type: "down", x: startX, y: startY }])

        // Move to create selection box
        pointerSequence([{ type: "move", x: startX + 100, y: startY + 100 }])

        // Check that box select state is active
        const state = getNodeGraphDebugState()
        expect(state.dragType).toBe("box-select")

        // Clean up: release pointer to avoid affecting subsequent tests
        pointerSequence([{ type: "up", x: startX + 100, y: startY + 100 }])
    })

    test("box selection without shift key works (default drag behavior)", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Drag over nodes without shift key
        boxSelect(0, 0, 250, 300)

        // Nodes A and B should be selected
        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")
        expect(state.selectedNodeIds).toContain("node-b")
        expect(state.selectedNodeIds).not.toContain("node-c")
        expect(state.selectedNodeIds).not.toContain("node-d")
    })

    test("box select around single node", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Drag just around node-a
        boxSelect(40, 40, 220, 140)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")
        expect(state.selectedNodeIds.length).toBe(1)
    })

    test("box select around all nodes", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Drag around all nodes
        boxSelect(0, 0, 500, 300)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")
        expect(state.selectedNodeIds).toContain("node-b")
        expect(state.selectedNodeIds).toContain("node-c")
        expect(state.selectedNodeIds).toContain("node-d")
        expect(state.selectedNodeIds.length).toBe(4)
    })

    test("box select in empty area clears selection", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // First select a node
        selectNode("node-a")
        let state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")

        // Box select in empty area
        boxSelect(600, 400, 700, 500)

        // Selection should be cleared
        state = getNodeGraphDebugState()
        expect(state.selectedNodeIds.length).toBe(0)
    })
})

// Box Selection Direction Tests

describe("Box Selection - Directions", () => {
    test("box select from top-left to bottom-right", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        boxSelect(40, 40, 220, 140)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")
    })

    test("box select from bottom-right to top-left", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Drag in reverse direction
        boxSelect(220, 140, 40, 40)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")
    })

    test("box select from top-right to bottom-left", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        boxSelect(220, 40, 40, 140)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")
    })

    test("box select from bottom-left to top-right", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        boxSelect(40, 140, 220, 40)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")
    })
})

// Box Selection Intersection Tests

describe("Box Selection - Node Intersection", () => {
    test("partial intersection selects node (box overlaps top edge)", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Box that just overlaps top of node-a
        boxSelect(40, 0, 100, 60)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")
    })

    test("partial intersection selects node (box overlaps left edge)", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Box that just overlaps left of node-a
        boxSelect(0, 60, 60, 100)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")
    })

    test("partial intersection selects node (box overlaps bottom edge)", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Box that just overlaps bottom of node-a. node-a y=50, rendered height ~54
        // (HEADER_HEIGHT + ports section), so the body bottom sits around y≈104.
        // Uses measured layout height, not the static node.height.
        boxSelect(60, 95, 100, 200)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")
    })

    test("box just touching edge does not select (no overlap)", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Box that ends exactly at node-a's left edge (node-a x=50)
        boxSelect(0, 60, 49, 100)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).not.toContain("node-a")
    })

    test("box fully contained inside node selects it", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Small box inside node-a
        boxSelect(60, 60, 100, 100)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")
    })
})

// Box Selection with Connections Tests

describe("Box Selection - Connections", () => {
    test("box select over connection selects it", () => {
        const graph = createGraphWithConnections()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Box select over the area where conn1 is (between source and filter).
        // conn1 goes from source (x=210) to filter (x=300) with port y derived
        // from HEADER_HEIGHT (12) + ports padding (8) + half-row (12) = 32 from
        // node top, so y ≈ 132 for sources at y=100.
        boxSelect(220, 100, 290, 160)

        const state = getNodeGraphDebugState()
        expect(state.selectedConnectionIds).toContain("conn1")
        // Should not select nodes since box doesn't intersect them
        expect(state.selectedNodeIds.length).toBe(0)
    })

    test("box select over node and connection selects both", () => {
        const graph = createGraphWithConnections()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Box that covers filter node and both connections
        boxSelect(200, 80, 480, 200)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("filter")
        expect(state.selectedConnectionIds).toContain("conn1")
        expect(state.selectedConnectionIds).toContain("conn2")
    })

    test("box select missing connection does not select it", () => {
        const graph = createGraphWithConnections()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Box select below where connections are
        boxSelect(200, 200, 400, 300)

        const state = getNodeGraphDebugState()
        expect(state.selectedConnectionIds.length).toBe(0)
    })
})

// Click vs Drag Threshold Tests

describe("Box Selection - Click vs Drag Threshold", () => {
    test("click without drag clears selection", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // First select a node
        selectNode("node-a")
        let state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")

        // Click on empty area without dragging
        const emptyX = 600
        const emptyY = 400
        pointerSequence([{ type: "down", x: emptyX, y: emptyY }])
        pointerSequence([{ type: "up", x: emptyX, y: emptyY }])

        // Selection should be cleared
        state = getNodeGraphDebugState()
        expect(state.selectedNodeIds.length).toBe(0)
    })

    test("small movement (< threshold) acts as click", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // First select a node
        selectNode("node-a")
        let state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")

        // Click with tiny movement (less than 3px threshold)
        const emptyX = 600
        const emptyY = 400
        pointerSequence([{ type: "down", x: emptyX, y: emptyY }])
        pointerSequence([{ type: "move", x: emptyX + 1, y: emptyY + 1 }], { flush: "none" }) // 1.4px diagonal
        flushAll()
        pointerSequence([{ type: "up", x: emptyX + 1, y: emptyY + 1 }])

        // Should act as click and clear selection (not start box select)
        state = getNodeGraphDebugState()
        expect(state.selectedNodeIds.length).toBe(0)
    })

    test("movement past threshold starts box select", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // First select a node
        selectNode("node-a")

        // Drag past threshold in empty area (threshold is 3px)
        const emptyX = 600
        const emptyY = 400
        pointerSequence([{ type: "down", x: emptyX, y: emptyY }])
        pointerSequence([{ type: "move", x: emptyX + 10, y: emptyY + 10 }], { flush: "none" }) // 14px diagonal, > threshold
        flushAll()

        // Should be in box select state
        const state = getNodeGraphDebugState()
        expect(state.dragType).toBe("box-select")

        // Clean up: release pointer to avoid affecting subsequent tests
        pointerSequence([{ type: "up", x: emptyX + 10, y: emptyY + 10 }])
    })
})

// Box Selection Interaction with Other States

describe("Box Selection - State Interactions", () => {
    test("double-click opens omni menu (not box select)", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        magerie.flushLayout()

        // Double-click in empty area
        const emptyX = 600
        const emptyY = 400
        magerie.injectClick(emptyX, emptyY)
        magerie.injectClick(emptyX, emptyY)
        flushAll()

        // Should not be in box select mode (omni menu opened)
        const state = getNodeGraphDebugState()
        expect(state.dragType).not.toBe("box-select")
    })

    test("clicking node does not trigger box select", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Click on node
        selectNode("node-a")

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")
        expect(state.dragType).toBe("idle")
    })

    test("box select replaces previous selection", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // First select nodes C and D
        selectNodes(["node-c", "node-d"])
        let state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-c")
        expect(state.selectedNodeIds).toContain("node-d")

        // Box select over nodes A and B
        boxSelect(0, 0, 250, 300)

        // Only A and B should be selected
        state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")
        expect(state.selectedNodeIds).toContain("node-b")
        expect(state.selectedNodeIds).not.toContain("node-c")
        expect(state.selectedNodeIds).not.toContain("node-d")
    })
})

// Drag-after-box-select (regression)

describe("Box Selection - Drag after box-select", () => {
    test("clicking a selected node after box-select starts a node drag, not a new box-select", () => {
        // Regression: with the pen overlay mounted above the node graph, the
        // strokes-layer container was silently acting as a full-screen hit
        // absorber (box-none is not implemented in the native binding —
        // silently coerced to auto). Clicks on empty pixels landed on the
        // strokes layer instead of passing through to nodes, and the pointer
        // never reached the Node's useDrag — so the attempt to drag a
        // selected node started a new box-select via the NodeGraph root
        // handlers.
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} activeDesignTool="pointer" />)
        magerie.flushLayout()

        // Box-select over nodes A and B.
        boxSelect(0, 0, 250, 300)
        let state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("node-a")
        expect(state.selectedNodeIds).toContain("node-b")

        // Now start a drag on selected node-a. If the strokes layer absorbs
        // the pointer-down, dragType becomes "box-select"; if it passes
        // through to the Node, dragType becomes "nodes".
        const rect = getRect("node-node-a")
        pointerSequence([{ type: "down", x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }])
        pointerSequence([{ type: "move", x: rect.x + rect.width / 2 + 40, y: rect.y + rect.height / 2 + 40 }])

        state = getNodeGraphDebugState()
        expect(state.dragType).toBe("nodes")

        pointerSequence([{ type: "up", x: rect.x + rect.width / 2 + 40, y: rect.y + rect.height / 2 + 40 }])
    })
})

// Box Selection Visual Feedback Tests

describe("Box Selection - Visual Feedback", () => {
    test("box selection rectangle disappears after release", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        boxSelect(600, 400, 700, 500)

        // Drag should be idle after release
        const state = getNodeGraphDebugState()
        expect(state.dragType).toBe("idle")
    })
})
