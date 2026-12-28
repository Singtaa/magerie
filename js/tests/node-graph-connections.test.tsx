import React from "react"
import { describe, test, expect, mountTestHarness, drag, primaryKeyFlag, pointerSequence } from "./framework"
import {
    type Graph,
} from "../src/node-graph/types"
import { needsCoercion } from "../src/graph-model"
import { coerceOutput } from "../src/pipeline"
import type { NodeOutput } from "../src/pipeline/types"
import { NodeGraph } from "../src/node-graph"
import { clickConnection, getNodeGraphDebugState, dragPortTo, cancelDrag, NodeGraphWithProviders, getPathBounds } from "./node-graph-utils"

// Test graph with multiple nodes and port types (extends basic graph with extra ports)
const createTestGraph = (): Graph => ({
    nodes: [
        {
            id: "source",
            type: "noise",
            x: 50,
            y: 100,
            label: "Noise",
            inputs: [],
            outputs: [
                { id: "out-image", name: "Image", type: "image" },
                { id: "out-number", name: "Value", type: "number" },
            ],
        },
        {
            id: "filter",
            type: "filter",
            x: 280,
            y: 80,
            label: "Blur",
            inputs: [
                { id: "in-image", name: "Input", type: "image" },
                { id: "in-amount", name: "Amount", type: "number" },
            ],
            outputs: [
                { id: "out-image", name: "Output", type: "image" },
            ],
        },
        {
            id: "output",
            type: "export",
            x: 500,
            y: 100,
            label: "Export",
            inputs: [
                { id: "in-any", name: "Input", type: "any" },
            ],
            outputs: [],
        },
    ],
    connections: [],
})

// Port Hit Area Tests

describe("Port Hit Area", () => {
    test("port hit area is larger than visual size (via hitSlop)", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        const port = magerie.findElementByTestId("port-source-out-image")
        expect(port).toBeTruthy()

        const rect = port.getScreenRect()
        // Port element has hitSlop which expands its interactive area
        // beyond the visual PORT_SIZE (14). The reported rect includes
        // this expansion for Path elements.
        expect(rect.width).toBeGreaterThanOrEqual(14)
        expect(rect.height).toBeGreaterThanOrEqual(14)

        // Verify hover works (proves expanded hit area)
        const result = magerie.injectHoverOnElement("port-source-out-image")
        expect(result).toBe(true)
    })

    test("clicking port at edge of hit area works", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        const port = magerie.findElementByTestId("port-source-out-image")
        expect(port).toBeTruthy()

        const rect = port.getScreenRect()
        // Click near the edge of the hit area (not center)
        const edgeX = rect.x + 2
        const edgeY = rect.y + rect.height / 2

        const result = magerie.injectClick(edgeX, edgeY)
        expect(result).toBe(true)
    })
})

// Connection Selection Tests

describe("Connection Selection", () => {
    // Helper to create a graph with multiple connections for testing.
    // Uses a fake "testSource" type so the source node skips the in-body
    // output preview (which would push its output ports down relative to
    // the other stub nodes and produce a steep connection path the hit
    // tester can't reliably click). The test is about connection
    // selection, not noise-node behavior.
    const createMultiConnectionGraph = (): Graph => ({
        nodes: [
            {
                id: "source",
                type: "testSource",
                x: 50,
                y: 100,
                width: 200,
                height: 100,
                label: "Source",
                inputs: [],
                outputs: [
                    { id: "out-image", name: "Image", type: "image" },
                    { id: "out-number", name: "Value", type: "number" },
                ],
            },
            {
                id: "filter",
                type: "filter",
                x: 340,
                y: 80,
                width: 200,
                height: 100,
                label: "Blur",
                inputs: [
                    { id: "in-image", name: "Input", type: "image" },
                    { id: "in-amount", name: "Amount", type: "number" },
                ],
                outputs: [
                    { id: "out-image", name: "Output", type: "image" },
                ],
            },
            {
                id: "output",
                type: "export",
                x: 620,
                y: 100,
                width: 200,
                height: 100,
                label: "Export",
                inputs: [
                    { id: "in-any", name: "Input", type: "any" },
                ],
                outputs: [],
            },
        ],
        connections: [
            {
                id: "conn1",
                fromNodeId: "source",
                fromPortId: "out-image",
                toNodeId: "filter",
                toPortId: "in-image",
            },
            {
                id: "conn2",
                fromNodeId: "source",
                fromPortId: "out-number",
                toNodeId: "filter",
                toPortId: "in-amount",
            },
            {
                id: "conn3",
                fromNodeId: "filter",
                fromPortId: "out-image",
                toNodeId: "output",
                toPortId: "in-any",
            },
        ],
    })

    test("clicking a connection selects it", () => {
        const graph = createMultiConnectionGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        const result = clickConnection("connection-conn1")
        expect(result).toBe(true)

        // Check that connection is selected via debug state
        const state = getNodeGraphDebugState()
        expect(state.selectedConnectionIds).toContain("conn1")
    })

    test("clicking connection without modifier replaces selection", () => {
        const graph = createMultiConnectionGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Select first connection
        clickConnection("connection-conn1")

        // Now click second connection without modifier
        clickConnection("connection-conn2")

        // conn1 should no longer be selected, conn2 should be selected
        const state = getNodeGraphDebugState()
        expect(state.selectedConnectionIds).not.toContain("conn1")
        expect(state.selectedConnectionIds).toContain("conn2")
    })

    test("Cmd+click adds connection to selection (multi-select)", () => {
        const graph = createMultiConnectionGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Select first connection
        clickConnection("connection-conn1")

        // Cmd+click second connection to add to selection
        clickConnection("connection-conn2", primaryKeyFlag())

        // Both should be selected
        const state = getNodeGraphDebugState()
        expect(state.selectedConnectionIds).toContain("conn1")
        expect(state.selectedConnectionIds).toContain("conn2")
    })

    test("Cmd+click on selected connection deselects it", () => {
        const graph = createMultiConnectionGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Select first connection
        clickConnection("connection-conn1")

        // Cmd+click second connection to add
        clickConnection("connection-conn2", primaryKeyFlag())

        // Cmd+click first connection to deselect
        clickConnection("connection-conn1", primaryKeyFlag())

        // conn1 should be deselected, conn2 still selected
        const state = getNodeGraphDebugState()
        expect(state.selectedConnectionIds).not.toContain("conn1")
        expect(state.selectedConnectionIds).toContain("conn2")
    })

    test("Ctrl+click works as multi-select (Windows style)", () => {
        const graph = createMultiConnectionGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Select first connection
        clickConnection("connection-conn1")

        // Ctrl+click second connection (Windows-style multi-select)
        clickConnection("connection-conn2", { ctrlKey: true })

        // Both should be selected
        const state = getNodeGraphDebugState()
        expect(state.selectedConnectionIds).toContain("conn1")
        expect(state.selectedConnectionIds).toContain("conn2")
    })

    test("selecting multiple connections then Delete removes all", () => {
        const graph = createMultiConnectionGraph()
        // Use wrapper with KeybindingsProvider for Delete shortcut to work
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        magerie.flushLayout()

        // Multi-select two connections
        clickConnection("connection-conn1")
        clickConnection("connection-conn2", primaryKeyFlag())

        // Verify both selected
        let state = getNodeGraphDebugState()
        expect(state.selectedConnectionIds).toContain("conn1")
        expect(state.selectedConnectionIds).toContain("conn2")

        // Focus graph for keyboard events
        magerie.setFocusByTestId("node-graph")

        // Press Delete
        magerie.injectKey("Delete", "Delete")
        magerie.flushLayout()

        // Both selected connections should be gone
        const conn1 = magerie.findElementByTestId("connection-conn1")
        const conn2 = magerie.findElementByTestId("connection-conn2")
        const conn3 = magerie.findElementByTestId("connection-conn3")

        expect(conn1).toBeFalsy()
        expect(conn2).toBeFalsy()
        // conn3 was not selected, should still exist
        expect(conn3).toBeTruthy()
    })

    test("selecting a connection clears node selection", () => {
        const graph = createMultiConnectionGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // First select a node
        magerie.injectClickOnElement("node-source")
        magerie.flushLayout()

        // Node should be selected
        let state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("source")

        // Now click a connection
        clickConnection("connection-conn1")

        // Node should be deselected, connection should be selected
        state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).not.toContain("source")
        expect(state.selectedConnectionIds).toContain("conn1")
    })

    test("connection has expanded hit area (hitSlop)", () => {
        const graph = createMultiConnectionGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Verify connection is clickable using our helper
        const result = clickConnection("connection-conn1")
        expect(result).toBe(true)
    })
})

// Connection Validation UX Tests

describe("Connection Validation UX", () => {
    // Graph with mixed port types to test type-based target filtering
    const createTypedGraph = (): Graph => ({
        nodes: [
            {
                id: "gen",
                type: "generator",
                x: 50,
                y: 100,
                label: "Generator",
                inputs: [],
                outputs: [
                    { id: "out-image", name: "Image", type: "image" },
                ],
            },
            {
                id: "numbers",
                type: "math",
                x: 50,
                y: 300,
                label: "Math",
                inputs: [],
                outputs: [
                    { id: "out-number", name: "Value", type: "number" },
                ],
            },
            {
                id: "filter",
                type: "filter",
                x: 300,
                y: 100,
                label: "Filter",
                inputs: [
                    { id: "in-image", name: "Input", type: "image" },
                    { id: "in-amount", name: "Amount", type: "number" },
                ],
                outputs: [
                    { id: "out-image", name: "Output", type: "image" },
                ],
            },
            {
                id: "sink",
                type: "export",
                x: 550,
                y: 100,
                label: "Export",
                inputs: [
                    { id: "in-any", name: "Input", type: "any" },
                ],
                outputs: [],
            },
        ],
        connections: [],
    })

    test("dragging from image output shows only compatible targets", () => {
        const graph = createTypedGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Start drag from image output port
        dragPortTo("gen", "out-image", 200, 200)

        const state = getNodeGraphDebugState()
        expect(state.dragType).toBe("connection")

        // Valid targets should include image input and "any" input
        const targetKeys = state.validDropTargets.map(t => `${t.nodeId}:${t.portId}`)
        expect(targetKeys).toContain("filter:in-image")
        expect(targetKeys).toContain("sink:in-any")

        // Number input should NOT be a valid target for image output
        expect(targetKeys).not.toContain("filter:in-amount")

        // Clean up drag
        cancelDrag()
    })

    test("dragging from number output shows only compatible targets", () => {
        const graph = createTypedGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        dragPortTo("numbers", "out-number", 200, 300)

        const state = getNodeGraphDebugState()
        expect(state.dragType).toBe("connection")

        const targetKeys = state.validDropTargets.map(t => `${t.nodeId}:${t.portId}`)
        // Number output matches number input and "any" input
        expect(targetKeys).toContain("filter:in-amount")
        expect(targetKeys).toContain("sink:in-any")
        // Image input should NOT be valid for number output
        expect(targetKeys).not.toContain("filter:in-image")

        cancelDrag()
    })

    test("existing connection is excluded from valid targets", () => {
        const graph: Graph = {
            ...createTypedGraph(),
            connections: [
                {
                    id: "conn1",
                    fromNodeId: "gen",
                    fromPortId: "out-image",
                    toNodeId: "filter",
                    toPortId: "in-image",
                },
            ],
        }
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Drag from same output that already has a connection
        dragPortTo("gen", "out-image", 200, 200)

        const state = getNodeGraphDebugState()
        const targetKeys = state.validDropTargets.map(t => `${t.nodeId}:${t.portId}`)

        // filter:in-image already connected — should NOT appear
        expect(targetKeys).not.toContain("filter:in-image")
        // "any" input should still be valid
        expect(targetKeys).toContain("sink:in-any")

        cancelDrag()
    })

    test("no valid targets when no compatible ports exist", () => {
        // Graph with only one node — nowhere to connect to
        const singleNodeGraph: Graph = {
            nodes: [
                {
                    id: "solo",
                    type: "generator",
                    x: 100,
                    y: 100,
                    label: "Solo",
                    inputs: [],
                    outputs: [{ id: "out-image", name: "Image", type: "image" }],
                },
            ],
            connections: [],
        }
        mountTestHarness(<NodeGraph initialGraph={singleNodeGraph} />)
        magerie.flushLayout()

        dragPortTo("solo", "out-image", 200, 200)

        const state = getNodeGraphDebugState()
        expect(state.dragType).toBe("connection")
        expect(state.validDropTargets.length).toBe(0)

        cancelDrag()
    })

    test("drag state resets after cancel", () => {
        const graph = createTypedGraph()
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        magerie.flushLayout()

        dragPortTo("gen", "out-image", 200, 200)
        expect(getNodeGraphDebugState().dragType).toBe("connection")

        cancelDrag()

        const state = getNodeGraphDebugState()
        expect(state.dragType).toBe("idle")
        expect(state.validDropTargets.length).toBe(0)
    })
})

// Port Hover During Connection Drag

describe("Port hover during connection drag", () => {
    test("hoveredPort is detected when cursor moves over target port during drag", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Get the target port's screen position
        const targetPortEl = magerie.findElementByTestId("port-filter-in-image")
        expect(targetPortEl).toBeTruthy()
        const targetRect = targetPortEl.getScreenRect()
        const targetX = targetRect.x + targetRect.width / 2
        const targetY = targetRect.y + targetRect.height / 2

        // Start drag from source output port
        dragPortTo("source", "out-image", targetX, targetY)

        // Check that hoveredPort is detected
        const state = getNodeGraphDebugState()
        expect(state.dragType).toBe("connection")
        expect(state.hoveredPort).not.toBe(null)
        expect(state.hoveredPort?.nodeId).toBe("filter")
        expect(state.hoveredPort?.portId).toBe("in-image")

        cancelDrag()
    })

    test("port element enlarges when hovered during connection drag", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // Get initial port size
        const portEl = magerie.findElementByTestId("port-filter-in-image")
        expect(portEl).toBeTruthy()
        const initialRect = portEl.getScreenRect()
        const initialWidth = initialRect.width

        // Get port center for drag target
        const targetX = initialRect.x + initialRect.width / 2
        const targetY = initialRect.y + initialRect.height / 2

        // Start drag from source output and move to target port
        dragPortTo("source", "out-image", targetX, targetY)

        // Port should be enlarged (either 1.25x from hover or 1.4x from drop-hover)
        const hoveredRect = portEl.getScreenRect()
        expect(hoveredRect.width).toBeGreaterThan(initialWidth)

        cancelDrag()
    })
})

// Edge Cases


// Auto-Coercion Tests

describe("Port Type Coercion", () => {
    test("number broadcasts to vector2/3/4", () => {
        const num: NodeOutput = { type: "number", value: 0.5 }

        const v2 = coerceOutput(num, "vector2")
        expect(v2).not.toBeNull()
        expect(v2!.type).toBe("vector2")
        if (v2!.type === "vector2") {
            expect(v2!.x).toBe(0.5)
            expect(v2!.y).toBe(0.5)
        }

        const v3 = coerceOutput(num, "vector3")
        expect(v3!.type).toBe("vector3")
        if (v3!.type === "vector3") {
            expect(v3!.x).toBe(0.5)
            expect(v3!.y).toBe(0.5)
            expect(v3!.z).toBe(0.5)
        }

        const v4 = coerceOutput(num, "vector4")
        expect(v4!.type).toBe("vector4")
        if (v4!.type === "vector4") {
            expect(v4!.x).toBe(0.5)
            expect(v4!.y).toBe(0.5)
            expect(v4!.z).toBe(0.5)
            expect(v4!.w).toBe(0.5)
        }
    })

    test("number to color broadcasts rgb with a=1", () => {
        const num: NodeOutput = { type: "number", value: 0.7 }
        const col = coerceOutput(num, "color")
        expect(col!.type).toBe("color")
        if (col!.type === "color") {
            expect(col!.r).toBe(0.7)
            expect(col!.g).toBe(0.7)
            expect(col!.b).toBe(0.7)
            expect(col!.a).toBe(1)
        }
    })

    test("vector2 upcast pads z=0, w=1", () => {
        const v2: NodeOutput = { type: "vector2", x: 1, y: 2 }

        const v3 = coerceOutput(v2, "vector3")
        expect(v3?.type).toBe("vector3")
        if (v3!.type === "vector3") {
            expect(v3!.x).toBe(1)
            expect(v3!.y).toBe(2)
            expect(v3!.z).toBe(0)
        }

        const v4 = coerceOutput(v2, "vector4")
        expect(v4?.type).toBe("vector4")
        if (v4!.type === "vector4") {
            expect(v4!.x).toBe(1)
            expect(v4!.y).toBe(2)
            expect(v4!.z).toBe(0)
            expect(v4!.w).toBe(1)
        }
    })

    test("vector3 upcast pads w=1", () => {
        const v3: NodeOutput = { type: "vector3", x: 1, y: 2, z: 3 }
        const v4 = coerceOutput(v3, "vector4")
        expect(v4?.type).toBe("vector4")
        if (v4!.type === "vector4") {
            expect(v4!.x).toBe(1)
            expect(v4!.y).toBe(2)
            expect(v4!.z).toBe(3)
            expect(v4!.w).toBe(1)
        }
    })

    test("vector downcast trims extra components", () => {
        const v4: NodeOutput = { type: "vector4", x: 1, y: 2, z: 3, w: 4 }

        const v3 = coerceOutput(v4, "vector3")
        expect(v3?.type).toBe("vector3")
        if (v3!.type === "vector3") {
            expect(v3!.x).toBe(1)
            expect(v3!.y).toBe(2)
            expect(v3!.z).toBe(3)
        }

        const v2 = coerceOutput(v4, "vector2")
        expect(v2?.type).toBe("vector2")
        if (v2!.type === "vector2") {
            expect(v2!.x).toBe(1)
            expect(v2!.y).toBe(2)
        }

        const num = coerceOutput(v4, "number")
        expect(num?.type).toBe("number")
        if (num!.type === "number") {
            expect(num!.value).toBe(1)
        }
    })

    test("color <-> vector4 are interchangeable", () => {
        const col: NodeOutput = { type: "color", r: 0.1, g: 0.2, b: 0.3, a: 0.4 }
        const v4 = coerceOutput(col, "vector4")
        expect(v4?.type).toBe("vector4")
        if (v4!.type === "vector4") {
            expect(v4!.x).toBe(0.1)
            expect(v4!.y).toBe(0.2)
            expect(v4!.z).toBe(0.3)
            expect(v4!.w).toBe(0.4)
        }

        const v4Out: NodeOutput = { type: "vector4", x: 0.5, y: 0.6, z: 0.7, w: 0.8 }
        const colBack = coerceOutput(v4Out, "color")
        expect(colBack?.type).toBe("color")
        if (colBack!.type === "color") {
            expect(colBack!.r).toBe(0.5)
            expect(colBack!.g).toBe(0.6)
            expect(colBack!.b).toBe(0.7)
            expect(colBack!.a).toBe(0.8)
        }
    })

    test("incompatible coercion returns null", () => {
        const img: NodeOutput = { type: "image", handle: { id: "t", width: 1, height: 1, refCount: 1 } }
        expect(coerceOutput(img, "number")).toBeNull()
        expect(coerceOutput(img, "text")).toBeNull()

        const txt: NodeOutput = { type: "text", value: "hello" }
        expect(coerceOutput(txt, "number")).toBeNull()
        expect(coerceOutput(txt, "image")).toBeNull()
    })

    test("empty and error pass through unchanged", () => {
        const empty: NodeOutput = { type: "empty" }
        expect(coerceOutput(empty, "number")).toBe(empty)

        const err: NodeOutput = { type: "error", message: "fail" }
        expect(coerceOutput(err, "image")).toBe(err)
    })

    test("same type returns original object (no copy)", () => {
        const num: NodeOutput = { type: "number", value: 42 }
        expect(coerceOutput(num, "number")).toBe(num)
    })

    test("needsCoercion detects when coercion is required", () => {
        expect(needsCoercion("number", "number")).toBe(false)
        expect(needsCoercion("any", "number")).toBe(false)
        expect(needsCoercion("number", "vector2")).toBe(true)
        expect(needsCoercion("color", "vector4")).toBe(true)
        expect(needsCoercion("image", "number")).toBe(false)  // incompatible, not coercible
    })
})

// Drag updates connection wire endpoints

describe("Ports follow dragged nodes", () => {
    // Regression: NodeGraph does not re-render per pointer frame during a drag
    // (perf optimization — see commit 008e120). Port circles are rendered as
    // siblings of the node element in NodeGraph's flatMap, so they receive a
    // dragSharedTransform when their owning node is being dragged. Without that
    // transform, ports stay visually stuck at the pre-drag position until the
    // drag ends and React commits the new node positions to state.
    test("port screen position updates while dragging (no release)", () => {
        const graph: Graph = {
            nodes: [{
                id: "src",
                type: "noise",
                x: 100,
                y: 200,
                label: "Noise",
                inputs: [],
                outputs: [{ id: "src-out-image", name: "Image", type: "image" }],
            }],
            connections: [],
        }
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        const bodyBefore = magerie.findElementByTestId("node-src")?.getScreenRect()
        const portElBefore = magerie.findElementByTestId("port-src-src-out-image")
        expect(bodyBefore).not.toBeNull()
        expect(portElBefore).toBeDefined()
        if (!bodyBefore || !portElBefore) return
        const portBefore = portElBefore.getScreenRect()

        // Click in the dead center of the actual rendered body
        const clickX = bodyBefore.x + bodyBefore.width / 2
        const clickY = bodyBefore.y + bodyBefore.height / 2

        pointerSequence([{ type: "down", x: clickX, y: clickY }])
        pointerSequence([{ type: "move", x: clickX + 10, y: clickY }])
        pointerSequence([{ type: "move", x: clickX + 100, y: clickY + 100 }])

        const bodyMid = magerie.findElementByTestId("node-src")?.getScreenRect()
        const portMid = magerie.findElementByTestId("port-src-src-out-image")?.getScreenRect()

        // Release for cleanup
        pointerSequence([{ type: "up", x: clickX + 100, y: clickY + 100 }])

        // Both body and port should reflect the drag offset (~100, 100)
        expect((bodyMid?.x ?? 0) - bodyBefore.x).toBeGreaterThan(50)
        expect((portMid?.x ?? 0) - portBefore.x).toBeGreaterThan(50)
        expect((portMid?.y ?? 0) - portBefore.y).toBeGreaterThan(50)
    })
})

describe("Connection wires follow dragged nodes", () => {
    // Regression for the DragConnectionsLayer fix: per-pointer-frame node moves
    // bypass NodeGraph's main re-render path, but the layer is supposed to pick
    // up the new endpoint position so the wire visually tracks the node. If the
    // layer is missing or its bumpRef isn't wired, dragging stops moving wires.
    test("dragging a connected node moves the connection's path bounds", () => {
        const graph: Graph = {
            nodes: [
                {
                    id: "src",
                    type: "noise",
                    x: 100,
                    y: 200,
                    label: "Noise",
                    inputs: [],
                    outputs: [{ id: "src-out-image", name: "Image", type: "image" }],
                },
                {
                    id: "dst",
                    type: "blur",
                    x: 400,
                    y: 200,
                    label: "Blur",
                    inputs: [{ id: "dst-in-image", name: "Input", type: "image" }],
                    outputs: [{ id: "dst-out-image", name: "Output", type: "image" }],
                },
            ],
            connections: [{
                id: "c1",
                fromNodeId: "src",
                fromPortId: "src-out-image",
                toNodeId: "dst",
                toPortId: "dst-in-image",
            }],
        }
        mountTestHarness(<NodeGraph initialGraph={graph} />)

        const before = getPathBounds("connection-c1")
        expect(before).not.toBeNull()

        // Drag the source node 80px down. The connection's `from` endpoint
        // sits on src; if DragConnectionsLayer is wired correctly, the path
        // bounds y/height should expand downward by the drag delta.
        drag("node-src", 0, 80)

        const after = getPathBounds("connection-c1")
        expect(after).not.toBeNull()
        // Y of the path bounds should increase (the curve now starts lower).
        expect(after!.y + after!.height).toBeGreaterThan(before!.y + before!.height + 40)
    })
})

