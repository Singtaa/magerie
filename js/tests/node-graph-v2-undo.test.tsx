// Test undo/redo behavior in node-graph-v2 example
// Reproduces bug: deleting a node creates multiple undo entries

import React, { useCallback, useMemo } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, flushAll, getText, findText, primaryModifier, pointerSequence } from "./framework"
import { View, Text } from "magerie-react"
import {
    createGraphNode,
    useGraphActions,
    useUndoState,
    type Graph,
    type NodeGraphAction,
} from "../src/node-graph"
import { useShortcut, KeybindingsProvider } from "../src/keybindings"
import { defaultTheme } from "../src/theme"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"

// Empty registry for low-level tests that only need useShortcut (not graph commands)
const testRegistry = new CommandRegistry<{}>()

function createTestGraph(): Graph {
    const node1 = createGraphNode({ type: "noise", x: 50, y: 100, id: "node1" })
    const node2 = createGraphNode({ type: "blur", x: 280, y: 80, id: "node2" })
    return {
        nodes: [node1, node2],
        connections: [],
    }
}

// Graph with connections for testing connection removal
function createGraphWithConnections(): Graph {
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

// Counter for diagnostic
let undoCalledCount = 0
let shortcutFiredCount = 0

// Reset counters for each test
function resetCounters() {
    undoCalledCount = 0
    shortcutFiredCount = 0
}

// Inner component that uses useGraphActions and wires undo/redo through the command system
function TestInner({ onUpdateGraphCalled }: { onUpdateGraphCalled?: () => void }) {
    const {
        graph,
        handleAction: historyHandleAction,
        undo,
        actionLog,
    } = useGraphActions(useMemo(() => createTestGraph(), []), {
        onActionApplied: onUpdateGraphCalled ? () => onUpdateGraphCalled() : undefined,
    })
    const { canUndo, undoCount, redoCount } = useUndoState(actionLog)

    // Handle actions from NodeGraph — record in history
    const handleAction = useCallback((action: NodeGraphAction) => {
        historyHandleAction(action)
    }, [historyHandleAction])

    // Undo/redo callbacks for the command system
    const handleUndo = useCallback(() => {
        shortcutFiredCount++
        if (canUndo) {
            undoCalledCount++
            undo()
        }
    }, [canUndo, undo])

    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            onAction={handleAction}
            graphUndo={handleUndo}
            actionLog={actionLog}
            renderAround={(nodeGraph) => (
                <View testID="root" style={{ width: 800, height: 600 }}>
                    <View testID="status" style={{ flexDirection: "row", padding: 8 }}>
                        <Text testID="undo-count">{undoCount}</Text>
                        <Text testID="redo-count">{redoCount}</Text>
                        <Text testID="node-count">{graph.nodes.length}</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                        {nodeGraph}
                    </View>
                </View>
            )}
        />
    )
}

function TestApp({ onUpdateGraphCalled }: { onUpdateGraphCalled?: () => void }) {
    return <TestInner onUpdateGraphCalled={onUpdateGraphCalled} />
}

describe("node-graph-v2 undo/redo", () => {
    test("Cmd+Z shortcut fires", () => {
        let cmdZFired = false

        function ShortcutTestApp() {
            useShortcut("Cmd+Z", useCallback(() => {
                cmdZFired = true
            }, []), { scope: "app" })

            return (
                <View testID="shortcut-test" style={{ width: 400, height: 300 }}>
                    <Text>Test</Text>
                </View>
            )
        }

        function WrappedApp() {
            return (
                <CommandProvider getContext={() => ({})} registry={testRegistry}>
                    <KeybindingsProvider>
                        <ShortcutTestApp />
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }

        mountTestHarness(<WrappedApp />)
        advanceFrames(1)

        // Focus element
        magerie.setFocusByTestId("shortcut-test")

        // Press Cmd+Z
        magerie.injectKey("z", "KeyZ", { modifiers: primaryModifier() })
        flushAll()

        if (!cmdZFired) {
            throw new Error("Cmd+Z shortcut did not fire")
        }
    })

    test("deleting a node should create exactly 1 undo entry", () => {
        let updateGraphCount = 0
        mountTestHarness(<TestApp onUpdateGraphCalled={() => updateGraphCount++} />)
        advanceFrames(1)

        // Click on node2 header to select it (avoid sliders which stop propagation)
        const nodeEl = magerie.findElementByTestId("node-node2")
        if (!nodeEl) {
            throw new Error("node-node2 not found")
        }
        const rect = nodeEl.getScreenRect()
        const x = rect.x + rect.width / 2
        const y = rect.y + 15  // Header area
        pointerSequence([
            { type: "down", x, y },
            { type: "up", x, y },
        ])

        // Focus graph for keyboard events
        magerie.setFocusByTestId("node-graph")

        // Press Delete
        magerie.injectKey("Delete", "Delete", {})
        flushAll()

        const nodeCount = getText("node-count")
        const undoCount = getText("undo-count")

        // Verify node was deleted
        if (nodeCount !== "1") {
            throw new Error(`Node deletion failed: expected 1 node, got ${nodeCount}`)
        }

        // Verify undo count
        if (undoCount !== "1") {
            throw new Error(`Undo count wrong: expected "1", got "${undoCount}". updateGraph was called ${updateGraphCount} times.`)
        }
    })

    test("single Cmd+Z should restore deleted node", () => {
        resetCounters()  // Reset diagnostic counters
        mountTestHarness(<TestApp />)
        advanceFrames(1)

        // Select node using pointer events (injectClickOnElement only triggers onPress, not onPointerDown)
        const nodeEl = magerie.findElementByTestId("node-node2")
        if (!nodeEl) {
            throw new Error("node-node2 not found for selection")
        }
        const rect = nodeEl.getScreenRect()
        // Click in header area (top) to avoid sliders
        const x = rect.x + 40
        const y = rect.y + 15
        pointerSequence([
            { type: "down", x, y },
            { type: "up", x, y },
        ])

        // Verify selection
        const borderColor = nodeEl.getStyle("borderColor")
        if (borderColor !== defaultTheme.colors.nodeSelected) {
            throw new Error(`Node not selected before delete. Border: ${borderColor}`)
        }

        // Focus graph for keyboard events
        magerie.setFocusByTestId("node-graph")

        magerie.injectKey("Delete", "Delete", {})
        flushAll()

        const nodeCountAfterDelete = getText("node-count")
        if (nodeCountAfterDelete !== "1") {
            throw new Error(`After delete: expected 1 node, got ${nodeCountAfterDelete}`)
        }

        // Check undo count before undo
        const undoCountBeforeUndo = getText("undo-count")

        // Undo
        magerie.injectKey("z", "KeyZ", { modifiers: primaryModifier() })
        flushAll()

        const nodeCountAfterUndo = getText("node-count")
        const undoCountAfterUndo = getText("undo-count")
        const redoCountAfterUndo = getText("redo-count")

        if (nodeCountAfterUndo !== "2") {
            throw new Error(
                `After undo: expected 2 nodes, got ${nodeCountAfterUndo}. ` +
                `Undo count before: ${undoCountBeforeUndo}, after: ${undoCountAfterUndo}, redo: ${redoCountAfterUndo}. ` +
                `Shortcut fired: ${shortcutFiredCount}, handleUndo called: ${undoCalledCount}`
            )
        }
        if (undoCountAfterUndo !== "0") {
            throw new Error(
                `After undo: expected undo count 0, got ${undoCountAfterUndo}. ` +
                `Shortcut fired: ${shortcutFiredCount}, handleUndo called: ${undoCalledCount}`
            )
        }
        if (redoCountAfterUndo !== "1") {
            throw new Error(`After undo: expected redo count 1, got ${redoCountAfterUndo}`)
        }
    })

    test("deleting connected node should create only 1 undo entry", () => {
        let updateGraphCount = 0

        // Use a custom TestInner that uses the graph with connections
        function TestInnerWithConnections({ onUpdateGraphCalled }: { onUpdateGraphCalled?: () => void }) {
            const {
                graph,
                handleAction: historyHandleAction,
                undo,
                actionLog,
            } = useGraphActions(useMemo(() => createGraphWithConnections(), []), {
                onActionApplied: onUpdateGraphCalled ? () => onUpdateGraphCalled() : undefined,
            })
            const { canUndo, undoCount, redoCount } = useUndoState(actionLog)

            const handleAction = useCallback((action: NodeGraphAction) => {
                historyHandleAction(action)
            }, [historyHandleAction])

            const handleUndo = useCallback(() => {
                if (canUndo) undo()
            }, [canUndo, undo])

            return (
                <NodeGraphTestWrapper
                    initialGraph={graph}
                    onAction={handleAction}
                    graphUndo={handleUndo}
                    renderAround={(nodeGraph) => (
                        <View testID="root" style={{ width: 800, height: 600 }}>
                            <View testID="status" style={{ flexDirection: "row", padding: 8 }}>
                                <Text testID="undo-count">{undoCount}</Text>
                                <Text testID="redo-count">{redoCount}</Text>
                                <Text testID="node-count">{graph.nodes.length}</Text>
                                <Text testID="connection-count">{graph.connections.length}</Text>
                            </View>
                            <View style={{ flex: 1 }}>
                                {nodeGraph}
                            </View>
                        </View>
                    )}
                />
            )
        }

        mountTestHarness(<TestInnerWithConnections onUpdateGraphCalled={() => updateGraphCount++} />)
        advanceFrames(1)

        // Verify initial state has connection
        const connCountBefore = getText("connection-count")
        if (connCountBefore !== "1") {
            throw new Error(`Initial connection count should be 1, got ${connCountBefore}`)
        }

        // Select node2 (the target of the connection)
        const nodeEl = magerie.findElementByTestId("node-node2")
        if (!nodeEl) {
            throw new Error("node-node2 not found")
        }
        const rect = nodeEl.getScreenRect()
        pointerSequence([
            { type: "down", x: rect.x + 40, y: rect.y + 15 },
            { type: "up", x: rect.x + 40, y: rect.y + 15 },
        ])

        // Focus graph for keyboard events
        magerie.setFocusByTestId("node-graph")

        // Delete the connected node
        magerie.injectKey("Delete", "Delete", {})
        flushAll()

        const nodeCount = getText("node-count")
        const connCount = getText("connection-count")
        const undoCount = getText("undo-count")

        // Verify node and connection were deleted
        if (nodeCount !== "1") {
            throw new Error(`Node deletion failed: expected 1 node, got ${nodeCount}`)
        }
        if (connCount !== "0") {
            throw new Error(`Connection removal failed: expected 0 connections, got ${connCount}`)
        }

        // CRITICAL: Even though both node AND connection were removed,
        // there should only be 1 undo entry (single atomic operation)
        if (undoCount !== "1") {
            throw new Error(
                `After deleting connected node: expected undo count 1, got ${undoCount}. ` +
                `updateGraph was called ${updateGraphCount} times.`
            )
        }
    })

    test("node drag moves the node on screen", () => {
        mountTestHarness(<TestApp />)
        advanceFrames(1)

        // Get initial position
        const nodeEl = magerie.findElementByTestId("node-node2")
        if (!nodeEl) throw new Error("node-node2 not found")
        const initialRect = nodeEl.getScreenRect()

        // IMPORTANT: Keep drag in header area (horizontal only) to avoid sliders
        const startX = initialRect.x + initialRect.width / 2
        const startY = initialRect.y + 12  // Middle of header (24px)
        const deltaX = 50
        const deltaY = 0

        // Drag using raw pointer events
        pointerSequence([{ type: "down", x: startX, y: startY }], { flush: "none" })
        for (let i = 1; i <= 5; i++) {
            const t = i / 5
            pointerSequence([{ type: "move", x: startX + deltaX * t, y: startY + deltaY * t }], { flush: "none" })
        }
        pointerSequence([{ type: "up", x: startX + deltaX, y: startY + deltaY }])

        // Refetch the element and verify it moved
        const nodeElAfter = magerie.findElementByTestId("node-node2")
        const movedRect = nodeElAfter?.getScreenRect() || { x: -1, y: -1 }
        const screenDx = movedRect.x - initialRect.x
        const screenDy = movedRect.y - initialRect.y

        // Verify the node moved on screen
        if (Math.abs(screenDx - deltaX) > 5 || Math.abs(screenDy - deltaY) > 5) {
            throw new Error(
                `Node didn't move correctly: expected delta (${deltaX},${deltaY}), ` +
                `got (${screenDx},${screenDy}). ` +
                `Initial: (${initialRect.x},${initialRect.y}), ` +
                `Moved: (${movedRect.x},${movedRect.y})`
            )
        }

        // Also verify selection happened
        const selected = findText("debug-selected-nodes") || "[]"
        if (!selected.includes("node2")) {
            throw new Error(`Node not selected after drag. Selected: ${selected}`)
        }
    })

    test("moving node creates 1 undo entry", () => {
        let updateGraphCount = 0
        mountTestHarness(<TestApp onUpdateGraphCalled={() => updateGraphCount++} />)
        advanceFrames(1)

        // Get node position and drag from header area (avoid sliders)
        const nodeEl = magerie.findElementByTestId("node-node2")
        if (!nodeEl) throw new Error("node-node2 not found")
        const rect = nodeEl.getScreenRect()

        // IMPORTANT: Keep drag in header area (horizontal only) to avoid sliders
        const startX = rect.x + rect.width / 2
        const startY = rect.y + 12  // Middle of header (24px)
        const deltaX = 50
        const deltaY = 0   // Horizontal only to stay in header

        // Drag using raw pointer events
        pointerSequence([{ type: "down", x: startX, y: startY }], { flush: "none" })
        for (let i = 1; i <= 5; i++) {
            const t = i / 5
            pointerSequence([{ type: "move", x: startX + deltaX * t, y: startY + deltaY * t }], { flush: "none" })
        }
        pointerSequence([{ type: "up", x: startX + deltaX, y: startY + deltaY }])

        // Check undo count after drag - should be 1 (position change recorded)
        const undoCountAfterDrag = getText("undo-count")
        if (undoCountAfterDrag !== "1") {
            throw new Error(`After drag: expected undo count 1, got ${undoCountAfterDrag}. updateGraph called ${updateGraphCount} times.`)
        }
    })

    test("clicking node without drag does not fire onActionApplied", () => {
        // Regression: clicking (selecting) a node used to emit a no-op moveNodes
        // action with dx=0,dy=0, which dirtied the document. Selection is ephemeral
        // UI state and must not flow through the action/history pipeline.
        let updateGraphCount = 0
        mountTestHarness(<TestApp onUpdateGraphCalled={() => updateGraphCount++} />)
        advanceFrames(1)

        const nodeEl = magerie.findElementByTestId("node-node2")
        if (!nodeEl) throw new Error("node-node2 not found")
        const rect = nodeEl.getScreenRect()

        // Click in header area (down + up at same position — no movement)
        const x = rect.x + rect.width / 2
        const y = rect.y + 12
        pointerSequence([
            { type: "down", x, y },
            { type: "up", x, y },
        ])

        // Verify selection actually happened (sanity check the click registered)
        const selected = findText("debug-selected-nodes") || "[]"
        if (!selected.includes("node2")) {
            throw new Error(`Node not selected after click. Selected: ${selected}`)
        }

        // No action should have been applied — selection is not a graph action
        if (updateGraphCount !== 0) {
            throw new Error(
                `Click without drag fired onActionApplied ${updateGraphCount} times. ` +
                `Expected 0 — selection must not dirty the document.`
            )
        }

        // And no undo entry should have been created
        const undoCountAfterClick = getText("undo-count")
        if (undoCountAfterClick !== "0") {
            throw new Error(`After click: expected undo count 0, got ${undoCountAfterClick}`)
        }
    })

    test("moving node then deleting creates 2 undo entries", () => {
        let updateGraphCount = 0
        mountTestHarness(<TestApp onUpdateGraphCalled={() => updateGraphCount++} />)
        advanceFrames(1)

        // Get node position and drag from header area
        const nodeEl = magerie.findElementByTestId("node-node2")
        if (!nodeEl) throw new Error("node-node2 not found")
        const rect = nodeEl.getScreenRect()

        // IMPORTANT: Keep drag in header area (horizontal only) to avoid sliders
        const startX = rect.x + rect.width / 2
        const startY = rect.y + 12  // Middle of header (24px)
        const deltaX = 50
        const deltaY = 0   // Horizontal only to stay in header

        // Drag using raw pointer events
        pointerSequence([{ type: "down", x: startX, y: startY }], { flush: "none" })
        for (let i = 1; i <= 5; i++) {
            const t = i / 5
            pointerSequence([{ type: "move", x: startX + deltaX * t, y: startY + deltaY * t }], { flush: "none" })
        }
        pointerSequence([{ type: "up", x: startX + deltaX, y: startY + deltaY }])

        // Focus graph for keyboard events
        magerie.setFocusByTestId("node-graph")

        // Delete the node (it should still be selected after drag)
        magerie.injectKey("Delete", "Delete", {})
        flushAll()

        const nodeCount = getText("node-count")
        const undoCountAfterDelete = getText("undo-count")

        // Verify node was deleted
        if (nodeCount !== "1") {
            throw new Error(`Node deletion failed: expected 1 node, got ${nodeCount}`)
        }

        // Verify 2 undo entries: 1 for move + 1 for delete
        if (undoCountAfterDelete !== "2") {
            throw new Error(
                `After move+delete: expected undo count 2, got ${undoCountAfterDelete}. ` +
                `updateGraph was called ${updateGraphCount} times.`
            )
        }
    })

    test("undo restores node position after move", () => {
        resetCounters()
        mountTestHarness(<TestApp />)
        advanceFrames(1)

        // Find node2 and record initial position
        const nodeEl = magerie.findElementByTestId("node-node2")
        if (!nodeEl) {
            throw new Error("node-node2 not found")
        }
        const initialRect = nodeEl.getScreenRect()

        // IMPORTANT: Keep drag in header area (horizontal only) to avoid sliders
        const startX = initialRect.x + initialRect.width / 2
        const startY = initialRect.y + 12  // Middle of header (24px)
        const deltaX = 100  // Significant horizontal movement
        const deltaY = 0    // No vertical movement to stay in header

        // Drag using raw pointer events
        pointerSequence([{ type: "down", x: startX, y: startY }], { flush: "none" })
        for (let i = 1; i <= 5; i++) {
            const t = i / 5
            pointerSequence([{ type: "move", x: startX + deltaX * t, y: startY + deltaY * t }], { flush: "none" })
        }
        pointerSequence([{ type: "up", x: startX + deltaX, y: startY + deltaY }])

        // Refetch element and verify node moved
        const nodeElAfterMove = magerie.findElementByTestId("node-node2")
        const movedRect = nodeElAfterMove?.getScreenRect() || { x: -1, y: -1, width: 0, height: 0 }
        if (Math.abs(movedRect.x - initialRect.x) < 50) {
            throw new Error(`Node didn't move enough: initial x=${initialRect.x}, moved x=${movedRect.x}`)
        }

        // Undo the move
        magerie.injectKey("z", "KeyZ", { modifiers: primaryModifier() })
        flushAll()

        // Refetch element and verify node is back to original position
        const nodeElAfterUndo = magerie.findElementByTestId("node-node2")
        const restoredRect = nodeElAfterUndo?.getScreenRect() || { x: -1, y: -1, width: 0, height: 0 }
        if (Math.abs(restoredRect.x - initialRect.x) > 5) {
            throw new Error(
                `Node position not restored: initial x=${initialRect.x}, restored x=${restoredRect.x}`
            )
        }
    })
})
