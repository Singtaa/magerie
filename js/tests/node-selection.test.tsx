import React from "react"
import { describe, test, expect, beforeEach, mountTestHarness, advanceFrames, getText } from "./framework"
import { View, Text } from "magerie-react"
import {
    type Graph,
    type SelectModifiers,
} from "../src/node-graph/types"
import { NodeGraph, useNodeSelection, createSelectionCommand } from "../src/node-graph"

// Test graph with multiple nodes
const createTestGraph = (): Graph => ({
    nodes: [
        {
            id: "node-a",
            type: "generator",
            x: 50,
            y: 50,
            label: "Node A",
            inputs: [],
            outputs: [{ id: "out", name: "Output", type: "image" }],
        },
        {
            id: "node-b",
            type: "filter",
            x: 250,
            y: 50,
            label: "Node B",
            inputs: [{ id: "in", name: "Input", type: "image" }],
            outputs: [{ id: "out", name: "Output", type: "image" }],
        },
        {
            id: "node-c",
            type: "export",
            x: 450,
            y: 50,
            label: "Node C",
            inputs: [{ id: "in", name: "Input", type: "image" }],
            outputs: [],
        },
    ],
    connections: [],
})

// Test component to verify selection hook behavior
function SelectionTestHarness({ onSelectionChange }: { onSelectionChange?: (ids: Set<string>) => void }) {
    const {
        selectedNodeIds,
        handleNodeSelect,
        clearSelection,
        selectNodes,
        isSelected,
    } = useNodeSelection({ onSelectionChange })

    return (
        <View style={{ flex: 1, flexDirection: "column", padding: 10 }}>
            <View
                testID="select-a"
                style={{ height: 30, backgroundColor: isSelected("a") ? "#e94560" : "#333" }}
                onPress={() => handleNodeSelect("a", { metaKey: false, ctrlKey: false, shiftKey: false })}
            />
            <View
                testID="select-a-meta"
                style={{ height: 30, backgroundColor: "#444" }}
                onPress={() => handleNodeSelect("a", { metaKey: true, ctrlKey: false, shiftKey: false })}   // bare Meta: the handler's Meta flag, beside its Ctrl case
            />
            <View
                testID="select-b"
                style={{ height: 30, backgroundColor: isSelected("b") ? "#e94560" : "#333" }}
                onPress={() => handleNodeSelect("b", { metaKey: false, ctrlKey: false, shiftKey: false })}
            />
            <View
                testID="select-b-meta"
                style={{ height: 30, backgroundColor: "#444" }}
                onPress={() => handleNodeSelect("b", { metaKey: true, ctrlKey: false, shiftKey: false })}   // bare Meta: the handler's Meta flag, beside its Ctrl case
            />
            <View
                testID="select-b-ctrl"
                style={{ height: 30, backgroundColor: "#444" }}
                onPress={() => handleNodeSelect("b", { metaKey: false, ctrlKey: true, shiftKey: false })}
            />
            <View
                testID="clear"
                style={{ height: 30, backgroundColor: "#555" }}
                onPress={() => clearSelection()}
            />
            <View
                testID="select-multiple"
                style={{ height: 30, backgroundColor: "#555" }}
                onPress={() => selectNodes(["a", "b", "c"])}
            />
            <Text testID="selection-count">{selectedNodeIds.size.toString()}</Text>
            <Text testID="has-a">{isSelected("a") ? "yes" : "no"}</Text>
            <Text testID="has-b">{isSelected("b") ? "yes" : "no"}</Text>
        </View>
    )
}

// useNodeSelection Hook Tests

describe("useNodeSelection Hook", () => {
    test("initial state is empty selection", () => {
        mountTestHarness(<SelectionTestHarness />)
        magerie.flushLayout()

        expect(getText("selection-count")).toBe("0")
        expect(getText("has-a")).toBe("no")
        expect(getText("has-b")).toBe("no")
    })

    test("clicking node selects it", () => {
        mountTestHarness(<SelectionTestHarness />)
        magerie.flushLayout()

        magerie.injectClickOnElement("select-a")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("selection-count")).toBe("1")
        expect(getText("has-a")).toBe("yes")
        expect(getText("has-b")).toBe("no")
    })

    test("clicking different node deselects previous", () => {
        mountTestHarness(<SelectionTestHarness />)
        magerie.flushLayout()

        // Select node A
        magerie.injectClickOnElement("select-a")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("has-a")).toBe("yes")

        // Select node B (should deselect A)
        magerie.injectClickOnElement("select-b")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("selection-count")).toBe("1")
        expect(getText("has-a")).toBe("no")
        expect(getText("has-b")).toBe("yes")
    })

    test("Cmd+click adds to selection", () => {
        mountTestHarness(<SelectionTestHarness />)
        magerie.flushLayout()

        // Select node A
        magerie.injectClickOnElement("select-a")
        magerie.flushLayout()
        advanceFrames(1)

        // Cmd+click to add B
        magerie.injectClickOnElement("select-b-meta")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("selection-count")).toBe("2")
        expect(getText("has-a")).toBe("yes")
        expect(getText("has-b")).toBe("yes")
    })

    test("Ctrl+click adds to selection (same as Cmd)", () => {
        mountTestHarness(<SelectionTestHarness />)
        magerie.flushLayout()

        // Select node A
        magerie.injectClickOnElement("select-a")
        magerie.flushLayout()
        advanceFrames(1)

        // Ctrl+click to add B
        magerie.injectClickOnElement("select-b-ctrl")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("selection-count")).toBe("2")
        expect(getText("has-a")).toBe("yes")
        expect(getText("has-b")).toBe("yes")
    })

    test("Cmd+click on selected node removes it", () => {
        mountTestHarness(<SelectionTestHarness />)
        magerie.flushLayout()

        magerie.injectClickOnElement("select-a")
        magerie.flushLayout()
        advanceFrames(1)
        magerie.injectClickOnElement("select-b-meta")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("selection-count")).toBe("2")

        // Cmd+click on A to remove it
        magerie.injectClickOnElement("select-a-meta")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("selection-count")).toBe("1")
        expect(getText("has-a")).toBe("no")
        expect(getText("has-b")).toBe("yes")
    })

    test("clearSelection removes all", () => {
        mountTestHarness(<SelectionTestHarness />)
        magerie.flushLayout()

        // Select multiple
        magerie.injectClickOnElement("select-a")
        magerie.flushLayout()
        advanceFrames(1)
        magerie.injectClickOnElement("select-b-meta")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("selection-count")).toBe("2")

        magerie.injectClickOnElement("clear")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("selection-count")).toBe("0")
    })

    test("selectNodes sets specific selection", () => {
        mountTestHarness(<SelectionTestHarness />)
        magerie.flushLayout()

        magerie.injectClickOnElement("select-multiple")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("selection-count")).toBe("3")
    })

    test("onSelectionChange callback is called", () => {
        let lastSelection: Set<string> | null = null
        mountTestHarness(
            <SelectionTestHarness onSelectionChange={(ids) => { lastSelection = ids }} />
        )
        magerie.flushLayout()

        magerie.injectClickOnElement("select-a")
        magerie.flushLayout()
        advanceFrames(1)

        expect(lastSelection).not.toBeNull()
        expect(lastSelection!.has("a")).toBe(true)
        expect(lastSelection!.size).toBe(1)
    })
})

// SelectionCommand Tests

describe("SelectionCommand", () => {
    test("creates command with correct type", () => {
        const prev = new Set<string>()
        const next = new Set(["node-1"])
        const cmd = createSelectionCommand(prev, next)

        expect(cmd.type).toBe("selection.change")
    })

    test("label reflects selection state", () => {
        // Empty to single
        const cmd1 = createSelectionCommand(new Set(), new Set(["a"]))
        expect(cmd1.label).toBe("Select node")

        // Clear selection
        const cmd2 = createSelectionCommand(new Set(["a"]), new Set())
        expect(cmd2.label).toBe("Clear selection")

        // Multiple selection
        const cmd3 = createSelectionCommand(new Set(), new Set(["a", "b", "c"]))
        expect(cmd3.label).toBe("Select 3 nodes")
    })

    test("execute updates selection", () => {
        let currentSelection = new Set<string>()
        const context = {
            timestamp: Date.now(),
            setSelectedNodeIds: (ids: Set<string>) => { currentSelection = ids },
        }

        const cmd = createSelectionCommand(new Set(), new Set(["a", "b"]))
        const result = cmd.execute(context)

        expect(result.success).toBe(true)
        expect(currentSelection.has("a")).toBe(true)
        expect(currentSelection.has("b")).toBe(true)
        expect(currentSelection.size).toBe(2)
    })

    test("undo restores previous selection", () => {
        let currentSelection = new Set(["a", "b"])
        const context = {
            timestamp: Date.now(),
            setSelectedNodeIds: (ids: Set<string>) => { currentSelection = ids },
        }

        const cmd = createSelectionCommand(new Set(["old"]), new Set(["a", "b"]))
        cmd.execute(context)

        // Now undo
        const undoResult = cmd.undo(context)
        expect(undoResult.success).toBe(true)
        expect(currentSelection.has("old")).toBe(true)
        expect(currentSelection.size).toBe(1)
    })

    test("canMerge returns true for same type", () => {
        const cmd1 = createSelectionCommand(new Set(), new Set(["a"]))
        const cmd2 = createSelectionCommand(new Set(["a"]), new Set(["a", "b"]))

        expect(cmd1.canMerge?.(cmd2)).toBe(true)
    })

    test("merge preserves original previous state", () => {
        const cmd1 = createSelectionCommand(new Set(), new Set(["a"]))
        const cmd2 = createSelectionCommand(new Set(["a"]), new Set(["a", "b"]))

        const merged = cmd1.merge?.(cmd2)
        expect(merged).toBeDefined()

        let currentSelection = new Set<string>()
        const context = {
            timestamp: Date.now(),
            setSelectedNodeIds: (ids: Set<string>) => { currentSelection = ids },
        }

        // Execute merged command
        merged!.execute(context)
        expect(currentSelection.has("a")).toBe(true)
        expect(currentSelection.has("b")).toBe(true)

        // Undo should restore original empty state (from cmd1's previous)
        merged!.undo(context)
        expect(currentSelection.size).toBe(0)
    })
})

// NodeGraph Selection Integration Tests

describe("NodeGraph Selection Integration", () => {
    test("NodeGraph renders with no selection initially", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // All nodes should render - verify ports exist
        const portA = magerie.findElementByTestId("port-node-a-out")
        const portB = magerie.findElementByTestId("port-node-b-in")
        expect(portA).toBeTruthy()
        expect(portB).toBeTruthy()
    })

    test("NodeGraph is focusable for keyboard shortcuts", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        magerie.flushLayout()

        // NodeGraph should have testID "node-graph"
        const nodeGraph = magerie.findElementByTestId("node-graph")
        expect(nodeGraph).toBeTruthy()

        // Should be able to set focus
        const focused = magerie.setFocusByTestId("node-graph")
        expect(focused).toBe(true)
    })
})

// Edge Cases

describe("Selection Edge Cases", () => {
    test("selecting already-selected node (without modifier) keeps it selected", () => {
        mountTestHarness(<SelectionTestHarness />)
        magerie.flushLayout()

        magerie.injectClickOnElement("select-a")
        magerie.flushLayout()
        advanceFrames(1)

        // Click A again
        magerie.injectClickOnElement("select-a")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("selection-count")).toBe("1")
        expect(getText("has-a")).toBe("yes")
    })

    test("Cmd+click on only selected node results in empty selection", () => {
        mountTestHarness(<SelectionTestHarness />)
        magerie.flushLayout()

        magerie.injectClickOnElement("select-a")
        magerie.flushLayout()
        advanceFrames(1)

        // Cmd+click A to deselect
        magerie.injectClickOnElement("select-a-meta")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("selection-count")).toBe("0")
    })

    test("clicking selected node in multi-selection preserves all selections (for multi-drag)", () => {
        mountTestHarness(<SelectionTestHarness />)
        magerie.flushLayout()

        magerie.injectClickOnElement("select-a")
        magerie.flushLayout()
        advanceFrames(1)

        // Cmd+click to add B
        magerie.injectClickOnElement("select-b-meta")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("selection-count")).toBe("2")
        expect(getText("has-a")).toBe("yes")
        expect(getText("has-b")).toBe("yes")

        // Click on A again (without modifier) - should keep both selected
        magerie.injectClickOnElement("select-a")
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("selection-count")).toBe("2")
        expect(getText("has-a")).toBe("yes")
        expect(getText("has-b")).toBe("yes")
    })
})
