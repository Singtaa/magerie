// Test useGraphHistory hook behavior directly
// This tests the hook in isolation without NodeGraph complexity

import React, { useMemo } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, getText } from "./framework"
import { View, Text } from "magerie-react"
import {
    useGraphHistory,
    useUndoState,
    type Graph,
} from "../src/node-graph"

function createTestGraph(): Graph {
    return {
        nodes: [
            { id: "node1", type: "noise", x: 50, y: 100, label: "Node 1", inputs: [], outputs: [] },
            { id: "node2", type: "blur", x: 280, y: 80, label: "Node 2", inputs: [], outputs: [] },
        ],
        connections: [],
    }
}

function TestComponent() {
    const {
        graph,
        updateGraph,
        undo,
        redo,
        actionLog,
    } = useGraphHistory(useMemo(() => createTestGraph(), []))
    const { canUndo, canRedo, undoCount, redoCount } = useUndoState(actionLog)

    const deleteNode = () => {
        const newGraph = {
            nodes: graph.nodes.filter(n => n.id !== "node2"),
            connections: graph.connections,
        }
        updateGraph(newGraph, "Delete node")
    }

    const addNode = () => {
        const newGraph = {
            nodes: [
                ...graph.nodes,
                { id: `node-${Date.now()}`, type: "export", x: 400, y: 100, label: "New", inputs: [], outputs: [] },
            ],
            connections: graph.connections,
        }
        updateGraph(newGraph, "Add node")
    }

    return (
        <View testID="root" style={{ width: 400, height: 300 }}>
            <Text testID="undo-count">{undoCount}</Text>
            <Text testID="redo-count">{redoCount}</Text>
            <Text testID="node-count">{graph.nodes.length}</Text>
            <Text testID="can-undo">{canUndo ? "yes" : "no"}</Text>
            <Text testID="can-redo">{canRedo ? "yes" : "no"}</Text>

            <View testID="delete-btn" onPress={deleteNode} style={{ height: 30, backgroundColor: "#333" }}>
                <Text>Delete</Text>
            </View>
            <View testID="add-btn" onPress={addNode} style={{ height: 30, backgroundColor: "#333" }}>
                <Text>Add</Text>
            </View>
            <View testID="undo-btn" onPress={undo} style={{ height: 30, backgroundColor: "#333" }}>
                <Text>Undo</Text>
            </View>
            <View testID="redo-btn" onPress={redo} style={{ height: 30, backgroundColor: "#333" }}>
                <Text>Redo</Text>
            </View>
        </View>
    )
}

describe("useGraphHistory hook", () => {
    test("starts with correct initial state", () => {
        mountTestHarness(<TestComponent />)
        magerie.flushLayout()

        expect(getText("undo-count")).toBe("0")
        expect(getText("redo-count")).toBe("0")
        expect(getText("node-count")).toBe("2")
        expect(getText("can-undo")).toBe("no")
        expect(getText("can-redo")).toBe("no")
    })

    test("updateGraph adds exactly one entry to undo stack", () => {
        mountTestHarness(<TestComponent />)
        magerie.flushLayout()

        // Click delete button
        magerie.injectClickOnElement("delete-btn")
        magerie.flushLayout()
        advanceFrames(1)

        // Should have exactly 1 undo entry
        expect(getText("undo-count")).toBe("1")
        expect(getText("node-count")).toBe("1")
        expect(getText("can-undo")).toBe("yes")
    })

    test("undo restores previous state", () => {
        mountTestHarness(<TestComponent />)
        magerie.flushLayout()

        // Delete a node
        magerie.injectClickOnElement("delete-btn")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("node-count")).toBe("1")
        expect(getText("undo-count")).toBe("1")

        magerie.injectClickOnElement("undo-btn")
        magerie.flushLayout()
        advanceFrames(1)

        // Should restore the node
        expect(getText("node-count")).toBe("2")
        expect(getText("undo-count")).toBe("0")
        expect(getText("redo-count")).toBe("1")
    })

    test("redo restores undone state", () => {
        mountTestHarness(<TestComponent />)
        magerie.flushLayout()

        // Delete, then undo
        magerie.injectClickOnElement("delete-btn")
        magerie.flushLayout()
        advanceFrames(1)

        magerie.injectClickOnElement("undo-btn")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("node-count")).toBe("2")

        magerie.injectClickOnElement("redo-btn")
        magerie.flushLayout()
        advanceFrames(1)

        // Should re-delete the node
        expect(getText("node-count")).toBe("1")
        expect(getText("undo-count")).toBe("1")
        expect(getText("redo-count")).toBe("0")
    })

    test("multiple operations create multiple undo entries", () => {
        mountTestHarness(<TestComponent />)
        magerie.flushLayout()

        // Add a node
        magerie.injectClickOnElement("add-btn")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("undo-count")).toBe("1")
        expect(getText("node-count")).toBe("3")

        // Delete a node
        magerie.injectClickOnElement("delete-btn")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("undo-count")).toBe("2")
        expect(getText("node-count")).toBe("2")

        // Undo both
        magerie.injectClickOnElement("undo-btn")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("undo-count")).toBe("1")
        expect(getText("node-count")).toBe("3")

        magerie.injectClickOnElement("undo-btn")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("undo-count")).toBe("0")
        expect(getText("node-count")).toBe("2")
    })
})
