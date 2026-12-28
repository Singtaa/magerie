// NodeGraph Actions and Undo/Redo Tests
// Tests the action-based system for undo/redo with param changes

import { useState, useCallback } from "react"
import { View, Text } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    mountTestHarness,
    click,
    drag,
    getText,
} from "./framework"
import {
    NodeGraph,
    useGraphActions,
    useUndoState,
    createGraphNode,
    type Graph,
    type GraphNode,
    type NodeGraphAction,
    isUndoableAction,
    getActionLabel,
} from "../src/node-graph"

// Unit Tests for Action Type Utilities

describe("NodeGraph Actions - isUndoableAction", () => {
    test("addNode is undoable", () => {
        const action: NodeGraphAction = {
            type: "addNode",
            node: { id: "1", type: "blur", x: 0, y: 0, label: "Blur", inputs: [], outputs: [] },
        }
        expect(isUndoableAction(action)).toBe(true)
    })

    test("removeNodes is undoable", () => {
        const action: NodeGraphAction = { type: "removeNodes", nodeIds: ["1", "2"] }
        expect(isUndoableAction(action)).toBe(true)
    })

    test("addConnection is undoable", () => {
        const action: NodeGraphAction = {
            type: "addConnection",
            connection: { id: "c1", fromNodeId: "1", fromPortId: "out", toNodeId: "2", toPortId: "in" },
        }
        expect(isUndoableAction(action)).toBe(true)
    })

    test("removeConnections is undoable", () => {
        const action: NodeGraphAction = { type: "removeConnections", connectionIds: ["c1"] }
        expect(isUndoableAction(action)).toBe(true)
    })

    test("interim moveNodes is not undoable", () => {
        const action: NodeGraphAction = {
            type: "moveNodes",
            nodeIds: ["1"],
            dx: 10,
            dy: 10,
            interim: true,
        }
        expect(isUndoableAction(action)).toBe(false)
    })

    test("final moveNodes is undoable", () => {
        const action: NodeGraphAction = {
            type: "moveNodes",
            nodeIds: ["1"],
            dx: 0,
            dy: 0,
            interim: false,
        }
        expect(isUndoableAction(action)).toBe(true)
    })

    test("interim paramChange is not undoable", () => {
        const action: NodeGraphAction = {
            type: "paramChange",
            nodeId: "1",
            paramKey: "radius",
            value: 10,
            interim: true,
        }
        expect(isUndoableAction(action)).toBe(false)
    })

    test("final paramChange is undoable", () => {
        const action: NodeGraphAction = {
            type: "paramChange",
            nodeId: "1",
            paramKey: "radius",
            value: 10,
            interim: false,
        }
        expect(isUndoableAction(action)).toBe(true)
    })

    test("setGraph is undoable by default", () => {
        const action: NodeGraphAction = {
            type: "setGraph",
            graph: { nodes: [], connections: [] },
        }
        expect(isUndoableAction(action)).toBe(true)
    })

    test("setGraph with nonUndoable opts out of history", () => {
        // Reactive computed-from-state updates (Text directive sync,
        // Renderer2D probe-compile error refresh) pass `nonUndoable: true`
        // so a single text edit doesn't drop multiple entries on the
        // undo stack. Undoing the underlying edit auto-resyncs the
        // derived state on the next reactive tick.
        const action: NodeGraphAction = {
            type: "setGraph",
            graph: { nodes: [], connections: [] },
            nonUndoable: true,
        }
        expect(isUndoableAction(action)).toBe(false)
    })

    test("selectNodes is not undoable", () => {
        const action: NodeGraphAction = { type: "selectNodes", nodeIds: ["1"], additive: false }
        expect(isUndoableAction(action)).toBe(false)
    })

    test("interim resizeNode is not undoable", () => {
        const action: NodeGraphAction = {
            type: "resizeNode",
            nodeId: "1",
            width: 250,
            height: 180,
            interim: true,
        }
        expect(isUndoableAction(action)).toBe(false)
    })

    test("final resizeNode is undoable", () => {
        const action: NodeGraphAction = {
            type: "resizeNode",
            nodeId: "1",
            width: 250,
            height: 180,
            interim: false,
        }
        expect(isUndoableAction(action)).toBe(true)
    })

    test("clearSelection is not undoable", () => {
        const action: NodeGraphAction = { type: "clearSelection" }
        expect(isUndoableAction(action)).toBe(false)
    })
})

describe("NodeGraph Actions - getActionLabel", () => {
    test("addNode has correct label", () => {
        const action: NodeGraphAction = {
            type: "addNode",
            node: { id: "1", type: "blur", x: 0, y: 0, label: "Blur", inputs: [], outputs: [] },
        }
        expect(getActionLabel(action)).toBe("Add Blur")
    })

    test("removeNodes singular has correct label", () => {
        const action: NodeGraphAction = { type: "removeNodes", nodeIds: ["1"] }
        expect(getActionLabel(action)).toBe("Delete node")
    })

    test("removeNodes plural has correct label", () => {
        const action: NodeGraphAction = { type: "removeNodes", nodeIds: ["1", "2", "3"] }
        expect(getActionLabel(action)).toBe("Delete 3 nodes")
    })

    test("paramChange has correct label", () => {
        const action: NodeGraphAction = {
            type: "paramChange",
            nodeId: "1",
            paramKey: "radius",
            value: 10,
            interim: false,
        }
        expect(getActionLabel(action)).toBe("Change radius")
    })
})

// Integration Tests for useGraphActions Hook

// Test harness that uses useGraphActions
function GraphActionsTestHarness() {
    const initialGraph: Graph = {
        nodes: [
            { id: "node-1", type: "blur", x: 0, y: 0, label: "Node 1", inputs: [], outputs: [], params: { radius: 5 } },
            { id: "node-2", type: "blur", x: 100, y: 0, label: "Node 2", inputs: [], outputs: [], params: { radius: 10 } },
        ],
        connections: [],
    }

    const {
        graph,
        handleAction,
        undo,
        redo,
        actionLog,
    } = useGraphActions(initialGraph)
    const { canUndo, canRedo, undoCount, redoCount } = useUndoState(actionLog)

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
            {/* Graph state display */}
            <Text testID="node-count" style={{ color: "#fff" }}>
                {graph.nodes.length.toString()}
            </Text>
            <Text testID="node-1-x" style={{ color: "#fff" }}>
                {graph.nodes.find(n => n.id === "node-1")?.x?.toString() ?? "N/A"}
            </Text>
            <Text testID="node-1-radius" style={{ color: "#fff" }}>
                {(graph.nodes.find(n => n.id === "node-1")?.params?.radius as number)?.toString() ?? "N/A"}
            </Text>
            <Text testID="node-1-width" style={{ color: "#fff" }}>
                {graph.nodes.find(n => n.id === "node-1")?.width?.toString() ?? "N/A"}
            </Text>
            <Text testID="node-1-height" style={{ color: "#fff" }}>
                {graph.nodes.find(n => n.id === "node-1")?.height?.toString() ?? "N/A"}
            </Text>

            {/* Undo/Redo state */}
            <Text testID="can-undo" style={{ color: "#fff" }}>
                {canUndo ? "yes" : "no"}
            </Text>
            <Text testID="can-redo" style={{ color: "#fff" }}>
                {canRedo ? "yes" : "no"}
            </Text>
            <Text testID="undo-count" style={{ color: "#fff" }}>
                {undoCount.toString()}
            </Text>
            <Text testID="redo-count" style={{ color: "#fff" }}>
                {redoCount.toString()}
            </Text>

            {/* Action buttons */}
            <View
                testID="add-node-btn"
                style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    handleAction({
                        type: "addNode",
                        node: {
                            id: `node-${Date.now()}`,
                            type: "blur",
                            x: 200,
                            y: 0,
                            label: "New Node",
                            inputs: [],
                            outputs: [],
                            params: { radius: 1 },
                        },
                    })
                }}
            />

            <View
                testID="remove-node-btn"
                style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    handleAction({
                        type: "removeNodes",
                        nodeIds: ["node-2"],
                    })
                }}
            />

            <View
                testID="change-param-btn"
                style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    // Final param change (for undo recording)
                    handleAction({
                        type: "paramChange",
                        nodeId: "node-1",
                        paramKey: "radius",
                        value: 20,
                        previousValue: 5,
                        interim: false,
                    })
                }}
            />

            <View
                testID="interim-param-btn"
                style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    // Interim param change (during slider drag)
                    handleAction({
                        type: "paramChange",
                        nodeId: "node-1",
                        paramKey: "radius",
                        value: 15,
                        interim: true,
                    })
                }}
            />

            <View
                testID="move-node-btn"
                style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    // Move node and then finalize
                    handleAction({
                        type: "moveNodes",
                        nodeIds: ["node-1"],
                        dx: 50,
                        dy: 50,
                        interim: true,
                    })
                }}
            />

            <View
                testID="finalize-move-btn"
                style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    handleAction({
                        type: "moveNodes",
                        nodeIds: ["node-1"],
                        dx: 0,
                        dy: 0,
                        interim: false,
                    })
                }}
            />

            <View
                testID="resize-node-btn"
                style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    handleAction({
                        type: "resizeNode",
                        nodeId: "node-1",
                        width: 250,
                        height: 180,
                        interim: false,
                    })
                }}
            />

            <View
                testID="undo-btn"
                style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => undo()}
            />

            <View
                testID="redo-btn"
                style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => redo()}
            />
        </View>
    )
}

function ensureMounted() {
    mountTestHarness(<GraphActionsTestHarness />)
    advanceFrames(2)
}

describe("useGraphActions - Basic Operations", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("initial graph has correct node count", () => {
        expect(getText("node-count")).toBe("2")
    })

    test("initial graph has no undo history", () => {
        expect(getText("can-undo")).toBe("no")
        expect(getText("undo-count")).toBe("0")
    })

    test("addNode increases node count", () => {
        click("add-node-btn")
        expect(getText("node-count")).toBe("3")
    })

    test("addNode enables undo", () => {
        click("add-node-btn")
        expect(getText("can-undo")).toBe("yes")
        expect(getText("undo-count")).toBe("1")
    })

    test("removeNodes decreases node count", () => {
        click("remove-node-btn")
        expect(getText("node-count")).toBe("1")
    })
})

describe("useGraphActions - Undo/Redo", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("undo reverts addNode", () => {
        click("add-node-btn")
        expect(getText("node-count")).toBe("3")

        click("undo-btn")
        expect(getText("node-count")).toBe("2")
    })

    test("redo restores addNode", () => {
        click("add-node-btn")
        click("undo-btn")
        expect(getText("node-count")).toBe("2")

        click("redo-btn")
        expect(getText("node-count")).toBe("3")
    })

    test("undo after undo works", () => {
        click("add-node-btn")
        click("add-node-btn")
        expect(getText("node-count")).toBe("4")
        expect(getText("undo-count")).toBe("2")

        click("undo-btn")
        expect(getText("node-count")).toBe("3")

        click("undo-btn")
        expect(getText("node-count")).toBe("2")
    })

    test("new action clears redo stack", () => {
        click("add-node-btn")
        click("undo-btn")
        expect(getText("can-redo")).toBe("yes")

        click("add-node-btn")
        expect(getText("can-redo")).toBe("no")
        expect(getText("redo-count")).toBe("0")
    })
})

describe("useGraphActions - Param Changes", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("final paramChange updates value", () => {
        expect(getText("node-1-radius")).toBe("5")

        click("change-param-btn")
        expect(getText("node-1-radius")).toBe("20")
    })

    test("final paramChange is undoable", () => {
        click("change-param-btn")
        expect(getText("can-undo")).toBe("yes")

        click("undo-btn")
        expect(getText("node-1-radius")).toBe("5")
    })

    test("interim paramChange updates value but doesn't create undo entry immediately", () => {
        const initialUndoCount = parseInt(getText("undo-count") || "0", 10)

        click("interim-param-btn")
        expect(getText("node-1-radius")).toBe("15")

        // Interim changes should not immediately increase the undo count
        const afterUndoCount = parseInt(getText("undo-count") || "0", 10)
        expect(afterUndoCount).toBe(initialUndoCount)
    })
})

describe("useGraphActions - Node Movement", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("interim move updates position", () => {
        expect(getText("node-1-x")).toBe("0")

        click("move-node-btn")
        expect(getText("node-1-x")).toBe("50")
    })

    test("finalize move enables undo", () => {
        click("move-node-btn")
        click("finalize-move-btn")

        expect(getText("can-undo")).toBe("yes")
    })

    // Note: The undo after move test is complex due to merge behavior.
    // The merge mechanism requires rapid updates within the debounce window
    // to properly track the "before" state. A single interim update followed
    // by a finalize won't work as expected because the merge window expires.
    // This would need a more sophisticated test that simulates rapid drag updates.
})

describe("useGraphActions - Node Resize", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("resizeNode updates dimensions", () => {
        expect(getText("node-1-width")).toBe("N/A")
        expect(getText("node-1-height")).toBe("N/A")

        click("resize-node-btn")
        expect(getText("node-1-width")).toBe("250")
        expect(getText("node-1-height")).toBe("180")
    })

    test("resizeNode is undoable", () => {
        click("resize-node-btn")
        expect(getText("can-undo")).toBe("yes")
        expect(getText("undo-count")).toBe("1")

        click("undo-btn")
        expect(getText("node-1-width")).toBe("N/A")
        expect(getText("node-1-height")).toBe("N/A")
    })

    test("no-op resizeNode does not create undo entry", () => {
        click("resize-node-btn")
        expect(getText("undo-count")).toBe("1")

        // Same dimensions again — should not add to undo stack
        click("resize-node-btn")
        expect(getText("undo-count")).toBe("1")
    })
})

// No-op Final Actions Must Not Fire onActionApplied
// Regression: clicking on resize/rotate handles or selecting a dropdown's
// current value emits a final action (interim:false) with no actual change.
// These must not call onActionApplied, which is the hook subscribers use to
// mark the document dirty. See useGraphActions.handleAction.

function NoOpApplyHarness({ onApplied }: { onApplied: (action: NodeGraphAction) => void }) {
    const initialGraph: Graph = {
        nodes: [
            {
                id: "node-1", type: "blur", x: 0, y: 0, label: "Node 1",
                inputs: [], outputs: [], params: { radius: 5 },
                width: 200, height: 100, rotation: 0,
            },
        ],
        connections: [],
    }

    const { graph, handleAction, actionLog } = useGraphActions(initialGraph, {
        onActionApplied: onApplied,
    })
    const { undoCount } = useUndoState(actionLog)

    return (
        <View testID="no-op-harness" style={{ padding: 10 }}>
            <Text testID="undo-count">{undoCount.toString()}</Text>
            <Text testID="current-radius">{(graph.nodes[0].params?.radius as number)?.toString() ?? "N/A"}</Text>

            {/* No-op: same width/height as current */}
            <View
                testID="noop-resize-btn"
                style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    handleAction({ type: "resizeNode", nodeId: "node-1", width: 200, height: 100, interim: false })
                }}
            />
            {/* No-op: same rotation as current */}
            <View
                testID="noop-rotate-btn"
                style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    handleAction({ type: "rotateNode", nodeId: "node-1", rotation: 0, interim: false })
                }}
            />
            {/* No-op: same paramChange value, no prior gesture */}
            <View
                testID="noop-param-btn"
                style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    handleAction({
                        type: "paramChange", nodeId: "node-1", paramKey: "radius",
                        value: 5, previousValue: 5, interim: false,
                    })
                }}
            />
            {/* Interim paramChange with a different value — starts a gesture */}
            <View
                testID="interim-param-btn"
                style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    handleAction({
                        type: "paramChange", nodeId: "node-1", paramKey: "radius",
                        value: 12, previousValue: 5, interim: true,
                    })
                }}
            />
            {/* Final paramChange back to original — finalizes the pending gesture */}
            <View
                testID="final-param-back-btn"
                style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    handleAction({
                        type: "paramChange", nodeId: "node-1", paramKey: "radius",
                        value: 5, previousValue: 12, interim: false,
                    })
                }}
            />
        </View>
    )
}

describe("useGraphActions - No-op finals do not fire onActionApplied", () => {
    test("no-op resizeNode (same width/height) does not fire onActionApplied", () => {
        let applyCount = 0
        mountTestHarness(<NoOpApplyHarness onApplied={() => applyCount++} />)
        advanceFrames(1)

        click("noop-resize-btn")
        expect(applyCount).toBe(0)
        expect(getText("undo-count")).toBe("0")
    })

    test("no-op rotateNode (same rotation) does not fire onActionApplied", () => {
        let applyCount = 0
        mountTestHarness(<NoOpApplyHarness onApplied={() => applyCount++} />)
        advanceFrames(1)

        click("noop-rotate-btn")
        expect(applyCount).toBe(0)
        expect(getText("undo-count")).toBe("0")
    })

    test("no-op paramChange (same value, no gesture) does not fire onActionApplied", () => {
        let applyCount = 0
        mountTestHarness(<NoOpApplyHarness onApplied={() => applyCount++} />)
        advanceFrames(1)

        click("noop-param-btn")
        expect(applyCount).toBe(0)
        expect(getText("undo-count")).toBe("0")
    })

    test("final paramChange back to original DOES fire onActionApplied (finalizes pending gesture)", () => {
        let applyCount = 0
        mountTestHarness(<NoOpApplyHarness onApplied={() => applyCount++} />)
        advanceFrames(1)

        // Start a gesture with an interim change
        click("interim-param-btn")
        expect(getText("current-radius")).toBe("12")

        // Resetting counter to focus on the final-back behavior
        applyCount = 0

        // Final action returning to original value — gesture MUST be finalized
        click("final-param-back-btn")
        expect(applyCount).toBe(1)  // gesture finalization fired onActionApplied
        expect(getText("undo-count")).toBe("1")  // and created an undo entry
    })
})

// postApply Hook Tests

// Simulates the Image node layer reset scenario: when connecting to an Image
// node's in-image port, postApply replaces layers with a single blank layer.
function PostApplyTestHarness() {
    const initialGraph: Graph = {
        nodes: [
            {
                id: "source", type: "noise", x: 0, y: 0, label: "Source",
                inputs: [], outputs: [{ id: "out-image", type: "image" }],
            },
            {
                id: "img-1", type: "image", x: 200, y: 0, label: "Image",
                inputs: [{ id: "in-image", type: "image" }], outputs: [{ id: "out-image", type: "image" }],
                params: {
                    layers: [
                        { id: "painted-1", name: "Background", visible: true, opacity: 1, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false },
                        { id: "painted-2", name: "Details", visible: true, opacity: 0.8, blendMode: "multiply", locked: false, alphaLock: false, clippingMask: false },
                    ],
                    activeLayerId: "painted-2",
                },
            },
            {
                id: "blur-1", type: "blur", x: 200, y: 200, label: "Blur",
                inputs: [{ id: "in-image", type: "image" }], outputs: [{ id: "out-image", type: "image" }],
                params: { radius: 5 },
            },
        ],
        connections: [],
    }

    // postApply: reset Image node layers when connecting to in-image port
    const postApply = (action: NodeGraphAction, graph: Graph): Graph => {
        if (action.type !== "addConnection" && action.type !== "replaceConnection") {
            return graph
        }
        const conn = action.connection
        if (conn.toPortId !== "in-image") return graph
        const node = graph.nodes.find(n => n.id === conn.toNodeId)
        if (!node || node.type !== "image") return graph

        const newLayer = {
            id: "reset-layer", name: "Layer 1", visible: true,
            opacity: 1, blendMode: "normal" as const, locked: false,
            alphaLock: false, clippingMask: false,
        }
        return {
            ...graph,
            nodes: graph.nodes.map(n =>
                n.id === conn.toNodeId
                    ? { ...n, params: { ...n.params, layers: [newLayer], activeLayerId: newLayer.id } }
                    : n
            ),
        }
    }

    const {
        graph,
        handleAction,
        undo,
        redo,
        actionLog,
    } = useGraphActions(initialGraph, { postApply })
    const { canUndo, canRedo, undoCount } = useUndoState(actionLog)

    const imgNode = graph.nodes.find(n => n.id === "img-1")
    const blurNode = graph.nodes.find(n => n.id === "blur-1")
    const imgLayers = (imgNode?.params as any)?.layers as any[] | undefined
    const imgActiveLayer = (imgNode?.params as any)?.activeLayerId as string | undefined

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
            <Text testID="layer-count">{imgLayers?.length?.toString() ?? "0"}</Text>
            <Text testID="layer-names">{imgLayers?.map((l: any) => l.name).join(",") ?? ""}</Text>
            <Text testID="active-layer">{imgActiveLayer ?? ""}</Text>
            <Text testID="connection-count">{graph.connections.length.toString()}</Text>
            <Text testID="can-undo">{canUndo ? "yes" : "no"}</Text>
            <Text testID="can-redo">{canRedo ? "yes" : "no"}</Text>
            <Text testID="undo-count">{undoCount.toString()}</Text>
            <Text testID="blur-radius">{(blurNode?.params as any)?.radius?.toString() ?? ""}</Text>

            {/* Connect source → image node */}
            <View testID="connect-to-image-btn" style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    handleAction({
                        type: "addConnection",
                        connection: { id: "c1", fromNodeId: "source", fromPortId: "out-image", toNodeId: "img-1", toPortId: "in-image" },
                    })
                }}
            />

            {/* Connect source → blur node (non-image, should NOT trigger layer reset) */}
            <View testID="connect-to-blur-btn" style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    handleAction({
                        type: "addConnection",
                        connection: { id: "c2", fromNodeId: "source", fromPortId: "out-image", toNodeId: "blur-1", toPortId: "in-image" },
                    })
                }}
            />

            {/* Disconnect image node */}
            <View testID="disconnect-image-btn" style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    handleAction({
                        type: "removeConnections",
                        connectionIds: ["c1"],
                    })
                }}
            />

            {/* Replace connection on image node */}
            <View testID="replace-connection-btn" style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => {
                    handleAction({
                        type: "replaceConnection",
                        removeConnectionId: "c1",
                        connection: { id: "c3", fromNodeId: "source", fromPortId: "out-image", toNodeId: "img-1", toPortId: "in-image" },
                    })
                }}
            />

            <View testID="undo-btn" style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => undo()}
            />
            <View testID="redo-btn" style={{ width: 100, height: 30, backgroundColor: "#333" }}
                onPointerDown={() => redo()}
            />
        </View>
    )
}

function ensurePostApplyMounted() {
    mountTestHarness(<PostApplyTestHarness />)
    advanceFrames(2)
}

describe("useGraphActions - postApply hook", () => {
    beforeEach(() => {
        ensurePostApplyMounted()
    })

    test("initial state has original layers", () => {
        expect(getText("layer-count")).toBe("2")
        expect(getText("layer-names")).toBe("Background,Details")
        expect(getText("active-layer")).toBe("painted-2")
    })

    test("connecting to Image in-image port resets layers", () => {
        click("connect-to-image-btn")

        expect(getText("layer-count")).toBe("1")
        expect(getText("layer-names")).toBe("Layer 1")
        expect(getText("active-layer")).toBe("reset-layer")
        expect(getText("connection-count")).toBe("1")
    })

    test("connection + layer reset is a single undo step", () => {
        click("connect-to-image-btn")

        // Should be exactly 1 undo entry (not 2)
        expect(getText("undo-count")).toBe("1")
    })

    test("undo restores original layers and removes connection", () => {
        click("connect-to-image-btn")
        expect(getText("layer-count")).toBe("1")

        click("undo-btn")
        expect(getText("layer-count")).toBe("2")
        expect(getText("layer-names")).toBe("Background,Details")
        expect(getText("active-layer")).toBe("painted-2")
        expect(getText("connection-count")).toBe("0")
    })

    test("redo restores reset layers and connection", () => {
        click("connect-to-image-btn")
        click("undo-btn")
        expect(getText("layer-count")).toBe("2")

        click("redo-btn")
        expect(getText("layer-count")).toBe("1")
        expect(getText("layer-names")).toBe("Layer 1")
        expect(getText("connection-count")).toBe("1")
    })

    test("connecting to non-Image node does not reset layers", () => {
        click("connect-to-blur-btn")

        // Image node layers should be untouched
        expect(getText("layer-count")).toBe("2")
        expect(getText("layer-names")).toBe("Background,Details")
        // Blur node params should be untouched
        expect(getText("blur-radius")).toBe("5")
        // Connection was still added
        expect(getText("connection-count")).toBe("1")
    })

    test("disconnect preserves layers (no reset on remove)", () => {
        // Connect first (resets layers)
        click("connect-to-image-btn")
        expect(getText("layer-count")).toBe("1")

        // Disconnect — layers should stay as-is
        click("disconnect-image-btn")
        expect(getText("layer-count")).toBe("1")
        expect(getText("layer-names")).toBe("Layer 1")
        expect(getText("connection-count")).toBe("0")
    })

    test("replaceConnection also triggers layer reset", () => {
        // First connect
        click("connect-to-image-btn")
        expect(getText("layer-count")).toBe("1")

        // Replace connection — should still trigger reset (layers already reset,
        // but verifies replaceConnection goes through postApply)
        click("replace-connection-btn")
        expect(getText("layer-count")).toBe("1")
        expect(getText("layer-names")).toBe("Layer 1")
        expect(getText("connection-count")).toBe("1")
    })
})

// Mode-switch connection pruning (Number node's visibleWhen ports)

function NumberModeTestHarness() {
    const numNode = createGraphNode({
        type: "number",
        x: 0,
        y: 0,
        id: "num1",
        params: { mode: "scalar", value: 0, x: 0, y: 0, z: 0, w: 0 },
    })
    const mathNode = createGraphNode({ type: "math", x: 200, y: 0, id: "math1" })

    const initialGraph: Graph = {
        nodes: [numNode, mathNode],
        connections: [
            {
                id: "c1",
                fromNodeId: "num1",
                fromPortId: "num1-out-value",
                toNodeId: "math1",
                toPortId: "math1-in-param-a",
            },
        ],
    }

    const { graph, handleAction } = useGraphActions(initialGraph)

    return (
        <View testID="number-harness" style={{ flex: 1 }}>
            <Text testID="conn-count">{graph.connections.length.toString()}</Text>
            <View
                testID="switch-to-vec2"
                style={{ width: 100, height: 30 }}
                onPointerDown={() => {
                    handleAction({
                        type: "paramChange",
                        nodeId: "num1",
                        paramKey: "mode",
                        value: "vec2",
                        interim: false,
                    })
                }}
            />
            <View
                testID="switch-to-scalar"
                style={{ width: 100, height: 30 }}
                onPointerDown={() => {
                    handleAction({
                        type: "paramChange",
                        nodeId: "num1",
                        paramKey: "mode",
                        value: "scalar",
                        interim: false,
                    })
                }}
            />
            <View
                testID="change-value"
                style={{ width: 100, height: 30 }}
                onPointerDown={() => {
                    handleAction({
                        type: "paramChange",
                        nodeId: "num1",
                        paramKey: "value",
                        value: 42,
                        interim: false,
                    })
                }}
            />
        </View>
    )
}

describe("useGraphActions - Number mode switch prunes stale connections", () => {
    beforeEach(() => {
        mountTestHarness(<NumberModeTestHarness />)
    })

    test("switching from scalar to vec2 removes the dangling out-value connection", () => {
        expect(getText("conn-count")).toBe("1")
        click("switch-to-vec2")
        // The connection referenced `num1-out-value` which is now hidden by
        // visibleWhen (mode=vec2 only exposes out-vec2). It should be pruned.
        expect(getText("conn-count")).toBe("0")
    })

    test("param changes that don't affect port visibility leave connections alone", () => {
        expect(getText("conn-count")).toBe("1")
        click("change-value")
        // Changing `value` doesn't move any visibleWhen gate — connection survives.
        expect(getText("conn-count")).toBe("1")
    })

    test("switching back to scalar after disconnection does not resurrect stale connections", () => {
        click("switch-to-vec2")
        expect(getText("conn-count")).toBe("0")
        click("switch-to-scalar")
        // Connections aren't resurrected when a port becomes visible again —
        // they were pruned on the first switch and stay gone.
        expect(getText("conn-count")).toBe("0")
    })
})

// Regression: node add/remove must NOT drop board annotations (#351)
// A reducer case that returns a fresh { nodes, connections } without spreading
// ...graph silently deletes annotations.strokes AND annotations.paths. Deleting
// a Noise node wiped every vector path; pinned here for add/remove/with-conn.

function AnnotHarness({ dispatchRef }: { dispatchRef: { current: (a: NodeGraphAction) => void } }) {
    const initialGraph: Graph = {
        nodes: [{ id: "n1", type: "noise", x: 0, y: 0, label: "Noise", inputs: [], outputs: [] }],
        connections: [],
        annotations: {
            strokes: [{ id: "s1", points: [], color: "#fff", size: 4 }],
            paths: [{
                id: "p1",
                anchors: [{ x: 0, y: 0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }],
                closed: false,
                style: { fill: "none", stroke: "#fff", strokeWidth: 2 },
            }],
        },
    }
    const { graph, handleAction } = useGraphActions(initialGraph)
    dispatchRef.current = handleAction
    const ann = graph.annotations
    return (
        <View testID="ann-root">
            <Text testID="ann-paths">{String(ann?.paths?.length ?? 0)}</Text>
            <Text testID="ann-strokes">{String(ann?.strokes?.length ?? 0)}</Text>
            <Text testID="ann-nodes">{String(graph.nodes.length)}</Text>
        </View>
    )
}

function mountAnnot(): { current: (a: NodeGraphAction) => void } {
    const ref = { current: (() => {}) as (a: NodeGraphAction) => void }
    mountTestHarness(<AnnotHarness dispatchRef={ref} />)
    advanceFrames(1)
    return ref
}

describe("node ops preserve annotations (#351 regression)", () => {
    test("removeNodes keeps strokes + vector paths", () => {
        const d = mountAnnot()
        d.current({ type: "removeNodes", nodeIds: ["n1"] })
        advanceFrames(1)
        expect(getText("ann-nodes")).toBe("0")
        expect(getText("ann-paths")).toBe("1")
        expect(getText("ann-strokes")).toBe("1")
    })

    test("addNodes keeps strokes + vector paths", () => {
        const d = mountAnnot()
        d.current({ type: "addNodes", nodes: [{ id: "n2", type: "blur", x: 0, y: 0, label: "Blur", inputs: [], outputs: [] }] })
        advanceFrames(1)
        expect(getText("ann-nodes")).toBe("2")
        expect(getText("ann-paths")).toBe("1")
        expect(getText("ann-strokes")).toBe("1")
    })

    test("addNodeWithConnection keeps strokes + vector paths", () => {
        const d = mountAnnot()
        d.current({
            type: "addNodeWithConnection",
            node: { id: "n2", type: "blur", x: 0, y: 0, label: "Blur", inputs: [], outputs: [] },
            connection: { id: "c1", fromNodeId: "n1", fromPortId: "out", toNodeId: "n2", toPortId: "in" },
        })
        advanceFrames(1)
        expect(getText("ann-paths")).toBe("1")
        expect(getText("ann-strokes")).toBe("1")
    })
})
