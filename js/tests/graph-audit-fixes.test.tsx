// Graph Audit Fixes Tests
// Tests covering gaps in undo/redo for specific action types,
// connection edge cases, and export node execution.

import React, { useCallback, useMemo } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, click, getText } from "./framework"
import { View, Text } from "magerie-react"
import {
    useGraphActions,
    useUndoState,
    createGraphNode,
    type Graph,
    type NodeGraphAction,
} from "../src/node-graph"
import {
    canConnect,
} from "../src/graph-model"
import type { Connection } from "../src/graph-model"
import type { NodeOutput } from "../src/pipeline"
import { createMockContext } from "./test-helpers"
import { exportNode } from "../src/nodes/io/export"
import { isWaiting } from "./test-helpers"

// Test Harness for useGraphActions undo/redo

function createBaseGraph(): Graph {
    const node1 = createGraphNode({ type: "noise", x: 50, y: 100, id: "node1" })
    const node2 = createGraphNode({ type: "blur", x: 280, y: 80, id: "node2" })
    return {
        nodes: [node1, node2],
        connections: [],
    }
}

function createGraphWithConnection(): Graph {
    const node1 = createGraphNode({ type: "noise", x: 50, y: 100, id: "node1" })
    const node2 = createGraphNode({ type: "blur", x: 280, y: 80, id: "node2" })
    return {
        nodes: [node1, node2],
        connections: [
            {
                id: "conn1",
                fromNodeId: "node1",
                fromPortId: "node1-out-image",
                toNodeId: "node2",
                toPortId: "node2-in-image",
            },
        ],
    }
}

/**
 * Generic test harness that exposes graph state and action dispatch via testIDs.
 * Dispatches actions via button clicks, reads state via Text elements.
 */
function ActionTestHarness({ initialGraph, actions }: {
    initialGraph: Graph
    actions: { id: string; action: NodeGraphAction }[]
}) {
    const {
        graph,
        handleAction,
        undo,
        redo,
        actionLog,
    } = useGraphActions(useMemo(() => initialGraph, []))
    const { undoCount, redoCount } = useUndoState(actionLog)

    return (
        <View testID="root" style={{ width: 600, height: 400 }}>
            <Text testID="undo-count">{undoCount}</Text>
            <Text testID="redo-count">{redoCount}</Text>
            <Text testID="node-count">{graph.nodes.length}</Text>
            <Text testID="connection-count">{graph.connections.length}</Text>
            <Text testID="node-ids">{graph.nodes.map(n => n.id).join(",")}</Text>
            <Text testID="connection-ids">{graph.connections.map(c => c.id).join(",")}</Text>
            <Text testID="node1-radius">{
                graph.nodes.find(n => n.id === "node2")?.params?.radius ?? "none"
            }</Text>
            {actions.map(({ id, action }) => (
                <View
                    key={id}
                    testID={id}
                    onPress={() => handleAction(action)}
                    style={{ height: 20, backgroundColor: "#333" }}
                >
                    <Text>{id}</Text>
                </View>
            ))}
            <View testID="undo-btn" onPress={undo} style={{ height: 20, backgroundColor: "#444" }}>
                <Text>Undo</Text>
            </View>
            <View testID="redo-btn" onPress={redo} style={{ height: 20, backgroundColor: "#444" }}>
                <Text>Redo</Text>
            </View>
        </View>
    )
}

// 1. Undo/redo for addConnection action

describe("graph audit - undo/redo addConnection", () => {
    const connection: Connection = {
        id: "conn-new",
        fromNodeId: "node1",
        fromPortId: "node1-out-image",
        toNodeId: "node2",
        toPortId: "node2-in-image",
    }

    test("addConnection creates an undo entry", () => {
        mountTestHarness(
            <ActionTestHarness
                initialGraph={createBaseGraph()}
                actions={[
                    { id: "add-conn", action: { type: "addConnection", connection } },
                ]}
            />
        )
        advanceFrames(2)

        expect(getText("connection-count")).toBe("0")
        expect(getText("undo-count")).toBe("0")

        click("add-conn")
        advanceFrames(2)

        expect(getText("connection-count")).toBe("1")
        expect(getText("undo-count")).toBe("1")
    })

    test("undo addConnection removes the connection", () => {
        mountTestHarness(
            <ActionTestHarness
                initialGraph={createBaseGraph()}
                actions={[
                    { id: "add-conn", action: { type: "addConnection", connection } },
                ]}
            />
        )
        advanceFrames(2)

        // Add the connection
        click("add-conn")
        advanceFrames(2)

        expect(getText("connection-count")).toBe("1")

        click("undo-btn")
        advanceFrames(2)

        expect(getText("connection-count")).toBe("0")
        expect(getText("undo-count")).toBe("0")
        expect(getText("redo-count")).toBe("1")
    })

    test("redo addConnection restores the connection", () => {
        mountTestHarness(
            <ActionTestHarness
                initialGraph={createBaseGraph()}
                actions={[
                    { id: "add-conn", action: { type: "addConnection", connection } },
                ]}
            />
        )
        advanceFrames(2)

        // Add, undo, then redo
        click("add-conn")
        advanceFrames(2)

        click("undo-btn")
        advanceFrames(2)

        expect(getText("connection-count")).toBe("0")

        click("redo-btn")
        advanceFrames(2)

        expect(getText("connection-count")).toBe("1")
        expect(getText("undo-count")).toBe("1")
        expect(getText("redo-count")).toBe("0")
    })
})

// 2. Undo/redo for removeConnections action

describe("graph audit - undo/redo removeConnections", () => {
    test("removeConnections creates an undo entry", () => {
        mountTestHarness(
            <ActionTestHarness
                initialGraph={createGraphWithConnection()}
                actions={[
                    { id: "rm-conn", action: { type: "removeConnections", connectionIds: ["conn1"] } },
                ]}
            />
        )
        advanceFrames(2)

        expect(getText("connection-count")).toBe("1")

        click("rm-conn")
        advanceFrames(2)

        expect(getText("connection-count")).toBe("0")
        expect(getText("undo-count")).toBe("1")
    })

    test("undo removeConnections restores the connection", () => {
        mountTestHarness(
            <ActionTestHarness
                initialGraph={createGraphWithConnection()}
                actions={[
                    { id: "rm-conn", action: { type: "removeConnections", connectionIds: ["conn1"] } },
                ]}
            />
        )
        advanceFrames(2)

        // Remove
        click("rm-conn")
        advanceFrames(2)

        expect(getText("connection-count")).toBe("0")

        click("undo-btn")
        advanceFrames(2)

        expect(getText("connection-count")).toBe("1")
        expect(getText("connection-ids")).toBe("conn1")
    })

    test("redo removeConnections re-removes the connection", () => {
        mountTestHarness(
            <ActionTestHarness
                initialGraph={createGraphWithConnection()}
                actions={[
                    { id: "rm-conn", action: { type: "removeConnections", connectionIds: ["conn1"] } },
                ]}
            />
        )
        advanceFrames(2)

        // Remove, undo, redo
        click("rm-conn")
        advanceFrames(2)

        click("undo-btn")
        advanceFrames(2)

        expect(getText("connection-count")).toBe("1")

        click("redo-btn")
        advanceFrames(2)

        expect(getText("connection-count")).toBe("0")
        expect(getText("redo-count")).toBe("0")
    })
})

// 3. Undo/redo for paramChange action

describe("graph audit - undo/redo paramChange", () => {
    // Note: createGraphNode("blur") gives node2 default params including radius=5.
    // We change radius from 5 to 42 and verify undo/redo restores the original.

    test("paramChange creates an undo entry", () => {
        mountTestHarness(
            <ActionTestHarness
                initialGraph={createBaseGraph()}
                actions={[
                    {
                        id: "change-param",
                        action: {
                            type: "paramChange",
                            nodeId: "node2",
                            paramKey: "radius",
                            value: 42,
                            interim: false,
                        },
                    },
                ]}
            />
        )
        advanceFrames(2)

        // Blur node default radius is 5
        expect(getText("node1-radius")).toBe("5")

        click("change-param")
        advanceFrames(2)

        expect(getText("node1-radius")).toBe("42")
        expect(getText("undo-count")).toBe("1")
    })

    test("undo paramChange restores previous value", () => {
        mountTestHarness(
            <ActionTestHarness
                initialGraph={createBaseGraph()}
                actions={[
                    {
                        id: "change-param",
                        action: {
                            type: "paramChange",
                            nodeId: "node2",
                            paramKey: "radius",
                            value: 42,
                            interim: false,
                        },
                    },
                ]}
            />
        )
        advanceFrames(2)

        click("change-param")
        advanceFrames(2)

        expect(getText("node1-radius")).toBe("42")

        click("undo-btn")
        advanceFrames(2)

        expect(getText("node1-radius")).toBe("5")
        expect(getText("undo-count")).toBe("0")
        expect(getText("redo-count")).toBe("1")
    })

    test("redo paramChange re-applies the value", () => {
        mountTestHarness(
            <ActionTestHarness
                initialGraph={createBaseGraph()}
                actions={[
                    {
                        id: "change-param",
                        action: {
                            type: "paramChange",
                            nodeId: "node2",
                            paramKey: "radius",
                            value: 42,
                            interim: false,
                        },
                    },
                ]}
            />
        )
        advanceFrames(2)

        // Change, undo, redo
        click("change-param")
        advanceFrames(2)

        click("undo-btn")
        advanceFrames(2)

        expect(getText("node1-radius")).toBe("5")

        click("redo-btn")
        advanceFrames(2)

        expect(getText("node1-radius")).toBe("42")
        expect(getText("undo-count")).toBe("1")
        expect(getText("redo-count")).toBe("0")
    })
})

// 4. Connection edge cases - self-connections

describe("graph audit - self-connection rejection", () => {
    test("canConnect rejects output-to-input on same node", () => {
        const result = canConnect(
            { nodeId: "node1", portId: "out-image", isOutput: true },
            { nodeId: "node1", portId: "in-image", isOutput: false },
            []
        )
        expect(result.valid).toBe(false)
        expect(result.reason).toBe("Cannot connect to same node")
    })

    test("canConnect rejects input-to-output on same node", () => {
        const result = canConnect(
            { nodeId: "node1", portId: "in-image", isOutput: false },
            { nodeId: "node1", portId: "out-image", isOutput: true },
            []
        )
        expect(result.valid).toBe(false)
        expect(result.reason).toBe("Cannot connect to same node")
    })

    test("canConnect rejects self-connection even with existing connections", () => {
        const existing: Connection[] = [
            {
                id: "c1",
                fromNodeId: "nodeA",
                fromPortId: "out-1",
                toNodeId: "nodeB",
                toPortId: "in-1",
            },
        ]
        const result = canConnect(
            { nodeId: "nodeA", portId: "out-1", isOutput: true },
            { nodeId: "nodeA", portId: "in-1", isOutput: false },
            existing
        )
        expect(result.valid).toBe(false)
        expect(result.reason).toBe("Cannot connect to same node")
    })

    test("canConnect allows connection between different nodes", () => {
        const result = canConnect(
            { nodeId: "node1", portId: "out-image", isOutput: true },
            { nodeId: "node2", portId: "in-image", isOutput: false },
            []
        )
        expect(result.valid).toBe(true)
    })
})

// 5. Export node execution

function createImageOutput(width: number, height: number): NodeOutput {
    const data = new Uint8Array(width * height * 4)
    for (let i = 0; i < data.length; i += 4) {
        data[i] = 200
        data[i + 1] = 100
        data[i + 2] = 50
        data[i + 3] = 255
    }
    return {
        type: "image",
        handle: {
            id: "test-input-handle",
            width,
            height,
            refCount: 1,
            data,
            isGPU: false,
        },
    }
}

describe("graph audit - export node execution", () => {
    test("export node waits when no input connected", async () => {
        const ctx = createMockContext()
        const result = await exportNode.execute(
            exportNode.getDefaultParams(),
            ctx
        )

        expect(result).toHaveLength(1)
        expect(result[0].portId).toBe("result")
        expect(isWaiting(result[0].output)).toBe(true)
    })

    test("export node returns image when input is provided (CPU path)", async () => {
        const image = createImageOutput(8, 8)
        const ctx = createMockContext({
            getInput: (portId: string) => portId === "in-image" ? image : null,
        })

        const result = await exportNode.execute(
            exportNode.getDefaultParams(),
            ctx
        )

        // Export node is a sink, returns the input image (or a copy) via "result" port
        expect(result).toHaveLength(1)
        expect(result[0].portId).toBe("result")
        expect(result[0].output.type).toBe("image")
    })

    test("export node returns empty when cancelled", async () => {
        const image = createImageOutput(8, 8)
        const ctx = createMockContext({
            getInput: (portId: string) => portId === "in-image" ? image : null,
            isCancelled: () => true,
        })

        const result = await exportNode.execute(
            exportNode.getDefaultParams(),
            ctx
        )

        expect(result).toHaveLength(1)
        expect(result[0].output.type).toBe("empty")
    })

    test("export node has no output ports (sink node)", () => {
        expect(exportNode.ports.outputs).toHaveLength(0)
    })

    test("export node takes an image OR a material, and nothing else", () => {
        // Since #587: an image writes one file, a material writes the whole
        // channel set; an Alpha input goes with the image. Still a sink - no
        // outputs.
        expect(exportNode.ports.inputs).toHaveLength(3)
        expect(exportNode.ports.inputs[0].type).toBe("image")
        expect(exportNode.ports.inputs[0].id).toBe("in-image")
        expect(exportNode.ports.inputs[1].type).toBe("image")
        expect(exportNode.ports.inputs[1].id).toBe("in-alpha")
        expect(exportNode.ports.inputs[2].type).toBe("material")
        expect(exportNode.ports.inputs[2].id).toBe("in-material")
    })
})

// #213 - addNodes is a single undoable unit (file-drop bundling)

describe("addNodes - file-drop partial-cancel undo bundling (#213)", () => {
    const droppedNodes = [
        createGraphNode({ type: "image", x: 100, y: 100, id: "dropped-1" }),
        createGraphNode({ type: "image", x: 200, y: 100, id: "dropped-2" }),
        createGraphNode({ type: "image", x: 300, y: 100, id: "dropped-3" }),
    ]

    test("emitting addNodes creates ONE undo entry, not N", () => {
        mountTestHarness(
            <ActionTestHarness
                initialGraph={createBaseGraph()}
                actions={[
                    { id: "drop-3", action: { type: "addNodes", nodes: droppedNodes, label: "Import 3 files" } },
                ]}
            />
        )
        advanceFrames(2)

        expect(getText("node-count")).toBe("2")
        expect(getText("undo-count")).toBe("0")

        click("drop-3")
        advanceFrames(2)

        // All 3 nodes added in one snapshot, ONE undo entry not 3.
        expect(getText("node-count")).toBe("5")
        expect(getText("undo-count")).toBe("1")
    })

    test("one Cmd+Z reverts the entire drop", () => {
        mountTestHarness(
            <ActionTestHarness
                initialGraph={createBaseGraph()}
                actions={[
                    { id: "drop-3", action: { type: "addNodes", nodes: droppedNodes, label: "Import 3 files" } },
                ]}
            />
        )
        advanceFrames(2)

        click("drop-3")
        advanceFrames(2)
        expect(getText("node-count")).toBe("5")

        click("undo-btn")
        advanceFrames(2)

        // Whole drop gone in one step.
        expect(getText("node-count")).toBe("2")
        expect(getText("undo-count")).toBe("0")
        expect(getText("redo-count")).toBe("1")
    })

    test("partial-cancel result (N <= total) still bundles into one entry", () => {
        // The cancel-after-20 scenario from #213: runChunked returns
        // a partial list; the handler emits one addNodes with whatever did
        // process. The undo should still be a single step.
        const partial = droppedNodes.slice(0, 2)

        mountTestHarness(
            <ActionTestHarness
                initialGraph={createBaseGraph()}
                actions={[
                    { id: "drop-partial", action: { type: "addNodes", nodes: partial, label: "Import 2 files" } },
                ]}
            />
        )
        advanceFrames(2)

        click("drop-partial")
        advanceFrames(2)

        expect(getText("node-count")).toBe("4")
        expect(getText("undo-count")).toBe("1")

        click("undo-btn")
        advanceFrames(2)

        expect(getText("node-count")).toBe("2")
        expect(getText("undo-count")).toBe("0")
    })

    test("redo restores the bundled drop", () => {
        mountTestHarness(
            <ActionTestHarness
                initialGraph={createBaseGraph()}
                actions={[
                    { id: "drop-3", action: { type: "addNodes", nodes: droppedNodes, label: "Import 3 files" } },
                ]}
            />
        )
        advanceFrames(2)

        click("drop-3")
        advanceFrames(2)

        click("undo-btn")
        advanceFrames(2)
        expect(getText("node-count")).toBe("2")

        click("redo-btn")
        advanceFrames(2)

        expect(getText("node-count")).toBe("5")
        expect(getText("undo-count")).toBe("1")
        expect(getText("redo-count")).toBe("0")
    })

    test("empty nodes array is a no-op", () => {
        mountTestHarness(
            <ActionTestHarness
                initialGraph={createBaseGraph()}
                actions={[
                    { id: "drop-empty", action: { type: "addNodes", nodes: [], label: "Import 0 files" } },
                ]}
            />
        )
        advanceFrames(2)

        click("drop-empty")
        advanceFrames(2)

        // No nodes added, no undo entry pushed.
        expect(getText("node-count")).toBe("2")
        expect(getText("undo-count")).toBe("0")
    })

    test("grouped connections land with the nodes and revert in ONE undo (#294)", () => {
        // The MAL brush-drop shape: brush + shape/grain image nodes plus
        // the wires between them, all one gesture. Pre-fix this was 5
        // history entries and the first Cmd+Z silently unplugged the
        // grain wire.
        const brushDrop = [
            createGraphNode({ type: "brush", x: 100, y: 100, id: "mal-brush" }),
            createGraphNode({ type: "image", x: 300, y: 100, id: "mal-shape" }),
            createGraphNode({ type: "image", x: 300, y: 200, id: "mal-grain" }),
        ]
        const wires = [
            { id: "w-shape", fromNodeId: "mal-shape", fromPortId: "mal-shape-out-image", toNodeId: "mal-brush", toPortId: "mal-brush-in-shape" },
            { id: "w-grain", fromNodeId: "mal-grain", fromPortId: "mal-grain-out-image", toNodeId: "mal-brush", toPortId: "mal-brush-in-grain" },
        ]
        mountTestHarness(
            <ActionTestHarness
                initialGraph={createBaseGraph()}
                actions={[
                    { id: "drop-brush", action: { type: "addNodes", nodes: brushDrop, connections: wires, label: "Add brush" } },
                ]}
            />
        )
        advanceFrames(2)
        expect(getText("connection-count")).toBe("0")

        click("drop-brush")
        advanceFrames(2)

        expect(getText("node-count")).toBe("5")
        expect(getText("connection-count")).toBe("2")
        expect(getText("undo-count")).toBe("1")     // ONE entry

        click("undo-btn")
        advanceFrames(2)

        // Nodes AND wires gone together; no half-undone grain wire.
        expect(getText("node-count")).toBe("2")
        expect(getText("connection-count")).toBe("0")

        click("redo-btn")
        advanceFrames(2)
        expect(getText("node-count")).toBe("5")
        expect(getText("connection-count")).toBe("2")
    })
})
