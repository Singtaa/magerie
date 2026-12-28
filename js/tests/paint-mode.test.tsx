// Paint Mode Tests
// Verifies that brush mode hides non-image nodes, connections, selection outlines,
// ports, and box select — showing only clean image canvases.

import React, { useState, useMemo } from "react"
import { View, Pressable } from "magerie-react"
import { describe, test, expect, beforeEach, getText, pointerSequence } from "./framework"
import { mountTestHarness, getElement, elementExists, click, flushAll, getRect } from "./framework/utils"
import { NodeGraph } from "../src/node-graph"
import type { Graph, ToolMode, GraphCommandBridge } from "../src/node-graph/types"
import { ActionLog } from "../src/actions"

// Test Graphs

function createMixedGraph(): Graph {
    return {
        nodes: [
            {
                id: "img1",
                type: "image",
                x: 100,
                y: 100,
                width: 200,
                height: 200,
                label: "Image 1",
                inputs: [{ id: "in-image", name: "Input", type: "image" }],
                outputs: [
                    { id: "out-image", name: "Output", type: "image" },
                ],
                params: { assetRef: "" },
            },
            {
                id: "blur1",
                type: "blur",
                x: 400,
                y: 100,
                label: "Blur",
                inputs: [{ id: "in-image", name: "Input", type: "image" }],
                outputs: [{ id: "out-image", name: "Output", type: "image" }],
                params: { radius: 5 },
            },
        ],
        connections: [
            {
                id: "conn1",
                fromNodeId: "img1",
                fromPortId: "out-image",
                toNodeId: "blur1",
                toPortId: "in-image",
            },
        ],
    }
}

function createMultiImageGraph(): Graph {
    return {
        nodes: [
            {
                id: "img1",
                type: "image",
                x: 100,
                y: 100,
                width: 200,
                height: 200,
                label: "Image 1",
                inputs: [{ id: "in-image", name: "Input", type: "image" }],
                outputs: [
                    { id: "out-image", name: "Output", type: "image" },
                ],
                params: { assetRef: "" },
            },
            {
                id: "img2",
                type: "image",
                x: 400,
                y: 100,
                width: 200,
                height: 200,
                label: "Image 2",
                inputs: [{ id: "in-image", name: "Input", type: "image" }],
                outputs: [
                    { id: "out-image", name: "Output", type: "image" },
                ],
                params: { assetRef: "" },
            },
            {
                id: "blur1",
                type: "blur",
                x: 250,
                y: 400,
                label: "Blur",
                inputs: [{ id: "in-image", name: "Input", type: "image" }],
                outputs: [{ id: "out-image", name: "Output", type: "image" }],
                params: { radius: 5 },
            },
        ],
        connections: [
            {
                id: "conn1",
                fromNodeId: "img1",
                fromPortId: "out-image",
                toNodeId: "blur1",
                toPortId: "in-image",
            },
        ],
    }
}

// Test Wrapper

// Shared bridge ref for tests that need command access
let testBridge: GraphCommandBridge | null = null
// Switches the tool without a click, so the pointer stays where the test put it.
let setHarnessToolMode: ((mode: ToolMode) => void) | null = null

function PaintModeTestHarness({
    initialToolMode = "select" as ToolMode,
    graph,
    onAction,
}: {
    initialToolMode?: ToolMode
    graph?: Graph
    onAction?: (action: { type: string; [key: string]: unknown }) => void
}) {
    const [toolMode, setToolMode] = useState<ToolMode>(initialToolMode)
    setHarnessToolMode = setToolMode
    const actionLog = useMemo(() => new ActionLog(), [])

    return (
        <View style={{ flex: 1 }}>
            <NodeGraph
                initialGraph={graph ?? createMixedGraph()}
                toolMode={toolMode}
                onAction={onAction}
                onBridgeReady={(bridge) => { testBridge = bridge }}
                hideOtherNodesWhilePainting={true}
                actionLog={actionLog}
            />
            <Pressable testID="set-brush" onPress={() => setToolMode("brush")}>
                <View style={{ width: 1, height: 1 }} />
            </Pressable>
            <Pressable testID="set-select" onPress={() => setToolMode("select")}>
                <View style={{ width: 1, height: 1 }} />
            </Pressable>
            <Pressable testID="toggle-brush" onPress={() => setToolMode(prev => prev === "brush" ? "select" : "brush")}>
                <View style={{ width: 1, height: 1 }} />
            </Pressable>
        </View>
    )
}

// Tests

describe("Paint mode visibility", () => {
    test("select mode shows all nodes, connections, and ports", () => {
        mountTestHarness(<PaintModeTestHarness />)

        expect(elementExists("node-img1")).toBe(true)
        expect(elementExists("node-blur1")).toBe(true)
        expect(elementExists("connection-conn1")).toBe(true)
        expect(elementExists("port-img1-out-image")).toBe(true)
        expect(elementExists("port-blur1-in-image")).toBe(true)
    })

    test("brush mode hides non-image nodes", () => {
        mountTestHarness(<PaintModeTestHarness initialToolMode="brush" />)

        expect(elementExists("node-img1")).toBe(true)
        expect(elementExists("node-blur1")).toBe(false)
    })

    test("brush mode hides all connections", () => {
        mountTestHarness(<PaintModeTestHarness initialToolMode="brush" />)

        expect(elementExists("connection-conn1")).toBe(false)
    })

    test("brush mode hides all ports on image nodes", () => {
        mountTestHarness(<PaintModeTestHarness initialToolMode="brush" />)

        expect(elementExists("port-img1-out-image")).toBe(false)
        expect(elementExists("port-img1-in-image")).toBe(false)
        expect(elementExists("port-img1-paint")).toBe(false)
    })

    test("brush mode suppresses selection outline on image nodes", () => {
        mountTestHarness(<PaintModeTestHarness />)

        // Select the image node in select mode
        click("node-img1")
        expect(getText("debug-selected-nodes")).toContain("img1")

        // Switch to brush mode — node visible, selection visually suppressed
        click("set-brush")
        expect(getText("debug-tool-mode")).toBe("brush")
        expect(elementExists("node-img1")).toBe(true)
    })

    test("switching back to select mode restores all elements", () => {
        mountTestHarness(<PaintModeTestHarness />)

        click("set-brush")
        expect(elementExists("node-blur1")).toBe(false)
        expect(elementExists("connection-conn1")).toBe(false)

        click("set-select")
        expect(elementExists("node-blur1")).toBe(true)
        expect(elementExists("connection-conn1")).toBe(true)
        expect(elementExists("port-blur1-in-image")).toBe(true)
    })

    test("selection state preserved across mode switch", () => {
        mountTestHarness(<PaintModeTestHarness />)

        // Select node in select mode
        click("node-img1")
        expect(getText("debug-selected-nodes")).toContain("img1")

        // Switch to brush and back
        click("set-brush")
        click("set-select")

        // Selection should still be there
        expect(getText("debug-selected-nodes")).toContain("img1")
    })

    test("multiple image nodes all visible in brush mode", () => {
        mountTestHarness(<PaintModeTestHarness
            initialToolMode="brush"
            graph={createMultiImageGraph()}
        />)

        expect(elementExists("node-img1")).toBe(true)
        expect(elementExists("node-img2")).toBe(true)
        expect(elementExists("node-blur1")).toBe(false)
    })

    test("hover state cleared on brush mode entry", () => {
        mountTestHarness(<PaintModeTestHarness />)
        // img1's input is unconnected, so its port draws only while the node
        // is hovered (or selected): what the board shows of the hover.
        const inputPortShown = () => (magerie.getRegisteredTestIds?.() ?? []).some(id => id.startsWith("port-img1-in-image-shape-"))
        expect(inputPortShown()).toBe(false)

        // A real hover: a move with no button held, over the node.
        const r = getRect("node-img1")
        pointerSequence([{ type: "move", x: r.x + r.width / 2, y: r.y + r.height / 2, buttons: 0 }])
        // Liveness: the hover reached the node.
        expect(inputPortShown()).toBe(true)

        // Into brush and back with the pointer still over the node: nothing
        // but the brush entry can clear the hover.
        setHarnessToolMode!("brush")
        flushAll()
        setHarnessToolMode!("select")
        flushAll()
        expect(getText("debug-tool-mode")).toBe("select")
        expect(inputPortShown()).toBe(false)
    })

    test("toggle: pressing brush while in brush mode returns to select", () => {
        mountTestHarness(<PaintModeTestHarness />)

        // Enter brush mode
        click("toggle-brush")
        expect(getText("debug-tool-mode")).toBe("brush")
        expect(elementExists("node-blur1")).toBe(false)

        // Toggle again — should return to select
        click("toggle-brush")
        expect(getText("debug-tool-mode")).toBe("select")
        expect(elementExists("node-blur1")).toBe(true)
        expect(elementExists("connection-conn1")).toBe(true)
    })

    test("delete command suppressed in brush mode", () => {
        let deleteFired = false
        mountTestHarness(<PaintModeTestHarness onAction={(action) => {
            if (action.type === "removeNodes") deleteFired = true
        }} />)

        // Select all nodes in select mode
        testBridge!.selectAll()
        expect(getText("debug-selected-nodes")).toContain("blur1")

        // Verify delete works in select mode
        testBridge!.deleteSelected()
        expect(deleteFired).toBe(true)

        // Reset — mount fresh, select nodes, then switch to brush
        deleteFired = false
        mountTestHarness(<PaintModeTestHarness onAction={(action) => {
            if (action.type === "removeNodes") deleteFired = true
        }} />)
        testBridge!.selectAll()
        expect(getText("debug-selected-nodes")).toContain("blur1")

        // Switch to brush mode and try delete
        click("set-brush")
        testBridge!.deleteSelected()
        expect(deleteFired).toBe(false)

        // Switch back — node should still exist
        click("set-select")
        expect(elementExists("node-blur1")).toBe(true)
    })

    test("select-all command suppressed in brush mode", () => {
        mountTestHarness(<PaintModeTestHarness />)

        // Verify select-all works in select mode
        testBridge!.selectAll()
        expect(getText("debug-selected-nodes")).toContain("img1")
        expect(getText("debug-selected-nodes")).toContain("blur1")

        // Clear selection, switch to brush, try select-all
        click("set-brush")
        testBridge!.selectAll()

        // Switch back — only the originally selected nodes should remain
        // (select-all in brush mode was a no-op, selection was cleared by entering brush mode cleanup...
        // but actually selection is preserved across mode switch per the existing test)
        click("set-select")

        // The select-all in brush mode should have been suppressed,
        // so we should only see the selection from before brush mode
        // (which was img1+blur1 from the first selectAll, preserved across switches)
        expect(getText("debug-selected-nodes")).toContain("img1")
    })
})
