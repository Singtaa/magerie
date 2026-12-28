// Tests for NodeGraph test utilities
// Verifies that the high-level test helpers work correctly

import React from "react"
import { describe, test, expect, beforeEach, mountTestHarness, advanceFrames, getElement, primaryKeyFlag, pointerSequence } from "./framework"
import { NodeGraph } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import {
    getNodeGraphDebugState,
    hasDebugState,
    getPortCenter,
    getBezierMidpoint,
    getConnectionMidpointFromPorts,
    connectPorts,
    selectNode,
    selectNodes,
    clearSelection,
    dragPortTo,
    releaseDrag,
    cancelDrag,
    isNodeSelected,
    createBasicTestGraph,
    createConnectedTestGraph,
    DRAG_THRESHOLD,
} from "./node-graph-utils"

// Debug State Tests

describe("NodeGraph Debug State", () => {
    test("hasDebugState returns true when NodeGraph is mounted", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        expect(hasDebugState()).toBe(true)
    })

    test("getNodeGraphDebugState returns initial state", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds.length).toBe(0)
        expect(state.selectedConnectionIds.length).toBe(0)
        expect(state.isDragging).toBe(false)
        expect(state.dragType).toBe("idle")
        expect(state.hoveredPort).toBe(null)
    })

    test("debug state reflects node selection", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        selectNode("source")
        advanceFrames(1)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("source")
        expect(state.selectedNodeIds.length).toBe(1)
    })

    test("debug state reflects multiple selection", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        // Select multiple nodes
        selectNodes(["source", "filter"])
        advanceFrames(1)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds.length).toBe(2)
        expect(state.selectedNodeIds).toContain("source")
        expect(state.selectedNodeIds).toContain("filter")
    })

    test("debug state reflects connection selection", () => {
        mountTestHarness(<NodeGraph initialGraph={createConnectedTestGraph()} />)
        magerie.flushLayout()

        // Click on the connection (need to use the midpoint)
        const midpoint = getConnectionMidpointFromPorts("source", "out-image", "filter", "in-image")
        expect(midpoint).not.toBeNull()

        magerie.injectClick(midpoint!.x, midpoint!.y)
        magerie.flushLayout()
        advanceFrames(1)

        const state = getNodeGraphDebugState()
        expect(state.selectedConnectionIds).toContain("conn1")
    })
})

// Port Position Tests

describe("Port Position Helpers", () => {
    test("getPortCenter returns valid position for output port", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        const pos = getPortCenter("source", "out-image")
        expect(pos).not.toBeNull()
        expect(pos!.x).toBeGreaterThan(0)
        expect(pos!.y).toBeGreaterThan(0)
    })

    test("getPortCenter returns valid position for input port", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        const pos = getPortCenter("filter", "in-image")
        expect(pos).not.toBeNull()
        expect(pos!.x).toBeGreaterThan(0)
        expect(pos!.y).toBeGreaterThan(0)
    })

    test("getPortCenter returns null for non-existent port", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        const pos = getPortCenter("nonexistent", "port")
        expect(pos).toBeNull()
    })

    test("output port is to the right of input port for connected nodes", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        const outputPos = getPortCenter("source", "out-image")
        const inputPos = getPortCenter("filter", "in-image")

        expect(outputPos).not.toBeNull()
        expect(inputPos).not.toBeNull()
        expect(outputPos!.x).toBeLessThan(inputPos!.x)
    })
})

// Bezier Midpoint Tests

describe("Bezier Midpoint Calculation", () => {
    test("midpoint is between start and end points", () => {
        const midpoint = getBezierMidpoint(0, 0, 100, 100)

        expect(midpoint.x).toBeGreaterThan(0)
        expect(midpoint.x).toBeLessThan(100)
        expect(midpoint.y).toBeGreaterThan(0)
        expect(midpoint.y).toBeLessThan(100)
    })

    test("midpoint at t=0 is at start", () => {
        const midpoint = getBezierMidpoint(0, 0, 100, 100, 0)

        expect(midpoint.x).toBeCloseTo(0, 5)
        expect(midpoint.y).toBeCloseTo(0, 5)
    })

    test("midpoint at t=1 is at end", () => {
        const midpoint = getBezierMidpoint(0, 0, 100, 100, 1)

        expect(midpoint.x).toBeCloseTo(100, 5)
        expect(midpoint.y).toBeCloseTo(100, 5)
    })

    test("getConnectionMidpointFromPorts works with valid ports", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        const midpoint = getConnectionMidpointFromPorts("source", "out-image", "filter", "in-image")
        expect(midpoint).not.toBeNull()

        // Midpoint should be between the two ports
        const fromPos = getPortCenter("source", "out-image")
        const toPos = getPortCenter("filter", "in-image")

        expect(midpoint!.x).toBeGreaterThan(Math.min(fromPos!.x, toPos!.x))
        expect(midpoint!.x).toBeLessThan(Math.max(fromPos!.x, toPos!.x))
    })
})

// Selection Tests

describe("Selection Helpers", () => {
    test("selectNode selects a single node", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        const result = selectNode("source")
        expect(result).toBe(true)

        advanceFrames(1)

        expect(isNodeSelected("source")).toBe(true)
        expect(isNodeSelected("filter")).toBe(false)
    })

    test("selectNode with metaKey adds to selection", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        selectNode("source")
        advanceFrames(1)

        selectNode("filter", primaryKeyFlag())
        advanceFrames(1)

        expect(isNodeSelected("source")).toBe(true)
        expect(isNodeSelected("filter")).toBe(true)
    })

    test("selectNodes selects multiple nodes", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        const result = selectNodes(["source", "filter", "output"])
        expect(result).toBe(true)

        advanceFrames(1)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds.length).toBe(3)
    })

    test("clearSelection clears all selections", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        selectNodes(["source", "filter"])
        advanceFrames(1)

        clearSelection()
        advanceFrames(1)

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds.length).toBe(0)
    })
})

// Connection Tests

describe("Connection Helpers", () => {
    // The runner leaves the root native graph handle alone between suites
    // (the runner's suite globals, framework/suite-globals.ts). A suite that left a node
    // called "source" in it makes useConnectionDrag validate this graph
    // against that stale shadow: no valid drop targets, and the drop on
    // filter's input lands as addNodeWithConnection. Shard plans that put
    // such a suite earlier in this shard showed it (11 Oct).
    beforeEach(() => {
        _resetRootGraphHandleForTests()
    })

    test("connectPorts creates a connection", () => {
        let capturedAction: any = null
        mountTestHarness(
            <NodeGraph
                initialGraph={createBasicTestGraph()}
                onAction={(action) => { capturedAction = action }}
            />
        )
        magerie.flushLayout()

        const result = connectPorts("source", "out-image", "filter", "in-image")
        expect(result).toBe(true)

        advanceFrames(2)

        // Verify connection was created via action
        expect(capturedAction).not.toBeNull()
        expect(capturedAction.type).toBe("addConnection")
    })

    test("connectPorts returns false for non-existent ports", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        const result = connectPorts("nonexistent", "port", "filter", "in-image")
        expect(result).toBe(false)
    })

    // Tests enabled after adding pointer capture to NodeGraph during connection drag.
    // When connection drag starts (from Port), NodeGraph captures the pointer so
    // subsequent move/up events are routed directly to NodeGraph's handlers.
    test("dragPortTo starts a connection drag", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        // Start dragging from source output port
        const result = dragPortTo("source", "out-image", 250, 100)
        expect(result).toBe(true)

        advanceFrames(1)

        // Verify drag state is active
        const state = getNodeGraphDebugState()
        expect(state.isDragging).toBe(true)
        expect(state.dragType).toBe("connection")

        // Clean up - release drag
        releaseDrag(250, 100)
    })

    test("dragPortTo shows valid drop targets", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        // Drag from source output - should show filter's input as valid target
        dragPortTo("source", "out-image", 280, 80)
        advanceFrames(1)

        const state = getNodeGraphDebugState()
        expect(state.isDragging).toBe(true)

        // Valid drop targets should include compatible input ports
        // (filter has "in-image" which is compatible with "image" output)
        const hasFilterInput = state.validDropTargets.some(
            t => t.nodeId === "filter" && t.portId === "in-image"
        )
        expect(hasFilterInput).toBe(true)

        // Clean up
        releaseDrag(280, 80)
    })

    test("releaseDrag at invalid position cancels drag", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        // Verify initial state
        let state = getNodeGraphDebugState()
        expect(state.isDragging).toBe(false)

        // Get port position
        const fromPos = getPortCenter("source", "out-image")
        expect(fromPos).not.toBeNull()

        // Start drag (pointer capture happens synchronously)
        pointerSequence([{ type: "down", x: fromPos!.x, y: fromPos!.y }], { flush: "layout" })
        advanceFrames(1)

        // Move past threshold
        pointerSequence([{ type: "move", x: fromPos!.x + DRAG_THRESHOLD + 2, y: fromPos!.y }], { flush: "layout" })
        advanceFrames(1)

        // Verify drag is active
        state = getNodeGraphDebugState()
        expect(state.isDragging).toBe(true)
        expect(state.dragType).toBe("connection")

        // Release at invalid position
        pointerSequence([{ type: "up", x: 5000, y: 5000 }], { flush: "layout" })
        advanceFrames(1)

        // Verify drag ended
        state = getNodeGraphDebugState()
        expect(state.isDragging).toBe(false)
        expect(state.dragType).toBe("idle")
    })
})

// Verification Helper Tests

describe("Verification Helpers", () => {
    test("isNodeSelected returns correct value", () => {
        mountTestHarness(<NodeGraph initialGraph={createBasicTestGraph()} />)
        magerie.flushLayout()

        expect(isNodeSelected("source")).toBe(false)

        selectNode("source")
        advanceFrames(1)

        expect(isNodeSelected("source")).toBe(true)
    })
})
