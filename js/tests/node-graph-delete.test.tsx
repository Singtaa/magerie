// Diagnostic test for NodeGraph delete functionality

import React from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, getText, pointerSequence } from "./framework"
import { View, Text } from "magerie-react"
import { NodeGraph, type Graph, createGraphNode, Node } from "../src/node-graph"
import { KeybindingsProvider } from "../src/keybindings"
import { scopesForTests } from "../src/keybindings/testing"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { defaultTheme } from "../src/theme"

// Minimal command registry for low-level diagnostic tests that only test pointer events
// (these don't need real app commands, just the provider context)
const testRegistry = new CommandRegistry<{}>()

function createTestGraph(): Graph {
    const node1 = createGraphNode({ type: "noise", x: 50, y: 100, id: "node1" })
    const node2 = createGraphNode({ type: "blur", x: 280, y: 80, id: "node2" })
    return {
        nodes: [node1, node2],
        connections: [],
    }
}

function TestGraphApp({ onAction }: { onAction?: (action: import("../src/node-graph").NodeGraphAction) => void }) {
    return (
        <NodeGraphTestWrapper
            initialGraph={createTestGraph()}
            onAction={onAction}
            renderAround={(nodeGraph) => (
                <View testID="root" style={{ width: 800, height: 600 }}>
                    {nodeGraph}
                </View>
            )}
        />
    )
}

describe("NodeGraph delete diagnostics", () => {
    test("pointer event hits absolutely positioned child", () => {
        // Minimal test: container with absolute child
        let pointerDownFired = false

        function TestComponent() {
            return (
                <View testID="container" style={{ width: 400, height: 300, backgroundColor: "#1a1a2e" }}>
                    <View
                        testID="abs-child"
                        style={{
                            position: "absolute",
                            left: 100,
                            top: 50,
                            width: 100,
                            height: 80,
                            backgroundColor: "#2a2a3e",
                        }}
                        onPointerDown={() => { pointerDownFired = true }}
                    />
                </View>
            )
        }

        mountTestHarness(<TestComponent />)
        magerie.flushLayout()
        advanceFrames(1)

        // Get child rect and click center
        const childEl = magerie.findElementByTestId("abs-child")
        if (!childEl) throw new Error("abs-child not found")
        const rect = childEl.getScreenRect()
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)

        if (!pointerDownFired) {
            throw new Error(
                `Pointer down not fired on abs child. Rect: (${rect.x}, ${rect.y}, ${rect.width}x${rect.height}), ` +
                `Click at: (${x}, ${y})`
            )
        }
    })

    test("pointer event with nested wrapper like Node component", () => {
        // Test structure similar to Node: outer positioned View, inner View with handler
        let pointerDownFired = false

        function NodeLike() {
            return (
                <View style={{
                    position: "absolute",
                    left: 280,
                    top: 80,
                    width: 160,
                    height: 100,
                }}>
                    <View
                        testID="inner-node"
                        style={{
                            flex: 1,
                            backgroundColor: "#2a2a3e",
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: "#3a3a4e",
                        }}
                        onPointerDown={(e) => {
                            pointerDownFired = true
                            e.stopPropagation()
                        }}
                    />
                </View>
            )
        }

        function TestComponent() {
            return (
                <View testID="container" style={{ flex: 1, backgroundColor: "#1a1a2e", overflow: "hidden" }}>
                    <NodeLike />
                </View>
            )
        }

        mountTestHarness(<TestComponent />)
        magerie.flushLayout()
        advanceFrames(1)

        const innerEl = magerie.findElementByTestId("inner-node")
        if (!innerEl) throw new Error("inner-node not found")
        const rect = innerEl.getScreenRect()
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)

        if (!pointerDownFired) {
            throw new Error(
                `Pointer down not fired on nested node. Rect: (${rect.x}, ${rect.y}, ${rect.width}x${rect.height}), ` +
                `Click at: (${x}, ${y})`
            )
        }
    })

    test("actual Node component receives pointer event", () => {
        // Use the actual Node component to verify it receives events
        let selectCalled = false
        let selectedId = ""
        const testNode = createGraphNode({ type: "noise", x: 100, y: 50, id: "test-node" })

        function TestComponent() {
            return (
                <View testID="container" style={{ width: 600, height: 400, backgroundColor: "#1a1a2e" }}>
                    <Node
                        node={testNode}
                        isSelected={false}
                        chrome={{
                            onSelect: (nodeId) => {
                                selectCalled = true
                                selectedId = nodeId
                            },
                            onMove: () => {},
                        }}
                    />
                </View>
            )
        }

        mountTestHarness(<TestComponent />)
        magerie.flushLayout()
        advanceFrames(1)

        const nodeEl = magerie.findElementByTestId("node-test-node")
        if (!nodeEl) throw new Error("node-test-node not found")
        const rect = nodeEl.getScreenRect()
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)

        if (!selectCalled) {
            throw new Error(
                `onSelect not called on Node. Rect: (${rect.x}, ${rect.y}, ${rect.width}x${rect.height}), ` +
                `Click at: (${x}, ${y})`
            )
        }
        if (selectedId !== "test-node") {
            throw new Error(`Wrong node selected: ${selectedId}, expected test-node`)
        }
    })

    test("Node component with parent onPointerDown handler", () => {
        // Simulate NodeGraph's parent handler setup
        let selectCalled = false
        let parentCalled = false
        const testNode = createGraphNode({ type: "noise", x: 100, y: 50, id: "test-node2" })

        function TestComponent() {
            return (
                <View
                    testID="parent"
                    style={{ width: 600, height: 400, backgroundColor: "#1a1a2e", overflow: "hidden" }}
                    onPointerDown={() => { parentCalled = true }}
                >
                    <Node
                        node={testNode}
                        isSelected={false}
                        chrome={{ onSelect: () => { selectCalled = true }, onMove: () => {} }}
                    />
                </View>
            )
        }

        mountTestHarness(<TestComponent />)
        magerie.flushLayout()
        advanceFrames(1)

        const nodeEl = magerie.findElementByTestId("node-test-node2")
        if (!nodeEl) throw new Error("node-test-node2 not found")
        const rect = nodeEl.getScreenRect()
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)

        if (!selectCalled) {
            throw new Error(
                `onSelect not called. Rect: (${rect.x}, ${rect.y}, ${rect.width}x${rect.height}), ` +
                `Click at: (${x}, ${y}), Parent was called: ${parentCalled}`
            )
        }
        if (parentCalled) {
            throw new Error(`Parent handler was called even though Node should stopPropagation`)
        }
    })

    test("Node with KeybindingsProvider wrapper", () => {
        // Test Node inside the same context providers as TestGraphApp
        let selectCalled = false
        const testNode = createGraphNode({ type: "blur", x: 280, y: 80, id: "node-kb-test" })

        function TestComponent() {
            return (
                <CommandProvider getContext={() => ({})} registry={testRegistry}>
                    <KeybindingsProvider>
                        <View testID="root" style={{ width: 800, height: 600 }}>
                            <Text>Header</Text>
                            <View
                                testID="graph-area"
                                style={{ flex: 1, backgroundColor: "#1a1a2e", overflow: "hidden" }}
                                onPointerDown={() => {}}
                            >
                                <Node
                                    node={testNode}
                                    isSelected={false}
                                    chrome={{ onSelect: () => { selectCalled = true }, onMove: () => {} }}
                                />
                            </View>
                        </View>
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }

        mountTestHarness(<TestComponent />)
        magerie.flushLayout()
        advanceFrames(3)

        const nodeEl = magerie.findElementByTestId("node-node-kb-test")
        if (!nodeEl) throw new Error("node-node-kb-test not found")
        const rect = nodeEl.getScreenRect()
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)

        if (!selectCalled) {
            throw new Error(
                `onSelect not called with KeybindingsProvider. ` +
                `Rect: (${rect.x}, ${rect.y}, ${rect.width}x${rect.height}), ` +
                `Click at: (${x}, ${y})`
            )
        }
    })

    test("NodeGraph component - direct click test", () => {
        // Test using actual NodeGraph component
        function SimpleTestApp() {
            return (
                <CommandProvider getContext={() => ({})} registry={testRegistry}>
                    <KeybindingsProvider>
                        <View testID="root" style={{ width: 800, height: 600 }}>
                            <NodeGraph
                                initialGraph={createTestGraph()}
                            />
                        </View>
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }

        mountTestHarness(<SimpleTestApp />)
        magerie.flushLayout()
        advanceFrames(3)

        // Find node and check initial state
        const nodeEl = magerie.findElementByTestId("node-node2")
        if (!nodeEl) throw new Error("node-node2 not found in direct NodeGraph")
        const initialBorder = nodeEl.getStyle("borderColor")

        // Click on node header area (avoid sliders which stop propagation)
        const rect = nodeEl.getScreenRect()
        const graphEl = magerie.findElementByTestId("node-graph")
        const graphRect = graphEl?.getScreenRect()
        const x = rect.x + rect.width / 2
        const y = rect.y + 15  // Click in header area, not center where sliders are

        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        pointerSequence([{ type: "up", x, y }], { flush: "layout" })
        advanceFrames(1)

        const afterBorder = nodeEl.getStyle("borderColor")
        if (afterBorder === initialBorder) {
            throw new Error(
                `Direct NodeGraph test: Border didn't change. ` +
                `Initial: ${initialBorder}, After: ${afterBorder}. ` +
                `Node rect: (${rect.x}, ${rect.y}, ${rect.width}x${rect.height}), ` +
                `Click at: (${x}, ${y}), ` +
                `Graph rect: ${graphRect ? `(${graphRect.x}, ${graphRect.y}, ${graphRect.width}x${graphRect.height})` : "N/A"}`
            )
        }
    })

    test("NodeGraph - click off-center to avoid ports", () => {
        // Click at top-left of node to avoid ports (which are centered vertically)
        function SimpleTestApp() {
            return (
                <CommandProvider getContext={() => ({})} registry={testRegistry}>
                    <KeybindingsProvider>
                        <View testID="root" style={{ width: 800, height: 600 }}>
                            <NodeGraph initialGraph={createTestGraph()} />
                        </View>
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }

        mountTestHarness(<SimpleTestApp />)
        magerie.flushLayout()
        advanceFrames(3)

        const nodeEl = magerie.findElementByTestId("node-node2")
        if (!nodeEl) throw new Error("node-node2 not found")
        const initialBorder = nodeEl.getStyle("borderColor")

        const rect = nodeEl.getScreenRect()
        // Click at top-left area of node (where there's no port)
        const x = rect.x + 40  // 40px from left edge
        const y = rect.y + 20  // 20px from top (in header area)

        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        pointerSequence([{ type: "up", x, y }], { flush: "layout" })
        advanceFrames(1)

        const afterBorder = nodeEl.getStyle("borderColor")
        if (afterBorder === initialBorder) {
            throw new Error(
                `Off-center click failed. Initial: ${initialBorder}, After: ${afterBorder}. ` +
                `Node rect: (${rect.x}, ${rect.y}, ${rect.width}x${rect.height}), ` +
                `Click at: (${x}, ${y})`
            )
        }
    })

    test("pointer event with parent handler and stopPropagation", () => {
        // Test that child handler runs and parent doesn't when stopPropagation called
        let nodeHandlerFired = false
        let parentHandlerFired = false

        function NodeLike() {
            return (
                <View style={{
                    position: "absolute",
                    left: 280,
                    top: 80,
                    width: 160,
                    height: 100,
                }}>
                    <View
                        testID="inner-node2"
                        style={{
                            flex: 1,
                            backgroundColor: "#2a2a3e",
                        }}
                        onPointerDown={(e) => {
                            nodeHandlerFired = true
                            e.stopPropagation()
                        }}
                    />
                </View>
            )
        }

        function TestComponent() {
            return (
                <View
                    testID="container2"
                    style={{ flex: 1, backgroundColor: "#1a1a2e", overflow: "hidden" }}
                    onPointerDown={() => { parentHandlerFired = true }}
                >
                    <NodeLike />
                </View>
            )
        }

        mountTestHarness(<TestComponent />)
        magerie.flushLayout()
        advanceFrames(1)

        const innerEl = magerie.findElementByTestId("inner-node2")
        if (!innerEl) throw new Error("inner-node2 not found")
        const rect = innerEl.getScreenRect()
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)

        if (!nodeHandlerFired) {
            throw new Error(
                `Node handler not fired. Rect: (${rect.x}, ${rect.y}, ${rect.width}x${rect.height}), ` +
                `Click at: (${x}, ${y}), Parent handler fired: ${parentHandlerFired}`
            )
        }
        if (parentHandlerFired) {
            throw new Error(`Parent handler fired even though stopPropagation was called`)
        }
    })

    test("the board scope is pushed", () => {
        mountTestHarness(<TestGraphApp />)
        magerie.flushLayout()
        advanceFrames(3)

        expect(scopesForTests()).toContain("board")
    })

    test("clicking node changes its border color (selection)", () => {
        mountTestHarness(<TestGraphApp />)
        magerie.flushLayout()
        advanceFrames(3)

        // Get initial border color
        const nodeEl = magerie.findElementByTestId("node-node2")
        if (!nodeEl) {
            throw new Error("node-node2 not found")
        }
        const initialBorder = nodeEl.getStyle("borderColor")

        // Get NodeGraph container rect for reference
        const graphEl = magerie.findElementByTestId("node-graph")
        if (!graphEl) {
            throw new Error("node-graph not found")
        }
        const graphRect = graphEl.getScreenRect()

        // Click the node header using pointer events (not injectClickOnElement which is for onPress)
        // Click in header area to avoid sliders which stop propagation
        const rect = nodeEl.getScreenRect()
        const x = rect.x + rect.width / 2
        const y = rect.y + 15  // Header area
        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        pointerSequence([{ type: "up", x, y }], { flush: "layout" })
        advanceFrames(1)

        // Check border color changed
        const selectedBorder = nodeEl.getStyle("borderColor")
        if (selectedBorder === initialBorder) {
            throw new Error(
                `Border didn't change. Initial: ${initialBorder}, After click: ${selectedBorder}. ` +
                `Node rect: (${rect.x}, ${rect.y}, ${rect.width}x${rect.height}), ` +
                `Click at: (${x}, ${y}), ` +
                `Graph rect: (${graphRect.x}, ${graphRect.y}, ${graphRect.width}x${graphRect.height})`
            )
        }
        if (selectedBorder !== defaultTheme.colors.nodeSelected) {
            throw new Error(`Unexpected selected border color: ${selectedBorder}, expected ${defaultTheme.colors.nodeSelected}`)
        }
    })

    test("Delete key triggers removeNodes action", () => {
        let removeNodesActionFired = false
        let removedNodeIds: string[] = []

        mountTestHarness(<TestGraphApp onAction={(action) => {
            if (action.type === "removeNodes") {
                removeNodesActionFired = true
                removedNodeIds = action.nodeIds
            }
        }} />)
        magerie.flushLayout()
        advanceFrames(3)

        // Click to select node2 using pointer events (click header to avoid sliders)
        const nodeEl = magerie.findElementByTestId("node-node2")
        if (!nodeEl) {
            throw new Error("node-node2 not found for selection")
        }
        const rect = nodeEl.getScreenRect()
        const x = rect.x + rect.width / 2
        const y = rect.y + 15  // Header area
        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        pointerSequence([{ type: "up", x, y }], { flush: "layout" })
        advanceFrames(1)

        // Verify node is selected
        const borderColor = nodeEl.getStyle("borderColor")
        if (borderColor !== defaultTheme.colors.nodeSelected) {
            throw new Error(`Node not selected. Border: ${borderColor}`)
        }

        // Focus for keyboard
        magerie.setFocusByTestId("node-graph")

        // Press Delete
        magerie.injectKey("Delete", "Delete", {})
        magerie.flushLayout()
        advanceFrames(2)

        // Check if removeNodes action was emitted
        if (!removeNodesActionFired) {
            throw new Error("removeNodes action was not emitted after Delete key")
        }

        if (!removedNodeIds.includes("node2")) {
            throw new Error(`Expected node2 in removed IDs, got: ${removedNodeIds.join(", ")}`)
        }
    })
})
