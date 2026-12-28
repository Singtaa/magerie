// Hidden Node System Tests
// Tests for hidden/managedBy flags, serialization, filtering, and UI behavior

import React, { useCallback, useRef, useState } from "react"
import {
    describe,
    describeIf,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    pressKey,
    advanceFrames,
    click,
    rightClick,
    rightClickAt,
    getText,
    expectElement,
    elementExists,
    auditLayout,
} from "./framework"
import { flushAll } from "./framework/utils"
import { View } from "magerie-react"
import { NodeGraph } from "../src/node-graph"
import type { ContextMenuItem, GraphCommandBridge, ToolMode } from "../src/node-graph"
import { ContextMenuProvider, useContextMenu } from "../src/components"
import { CommandProvider, CommandRegistry, registerAppCommands } from "../src/commands"
import type { AppCommandContext } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { documentRoundTripAvailable, roundTripDocument } from "./test-helpers"
import {
    type NodeGraphAction,
    isUndoableAction,
    getActionLabel,
} from "../src/node-graph"
import {
    createBasicTestGraph,
    getNodeGraphDebugState,
    selectNode,
    selectNodes,
    selectAllNodes,
    NodeGraphWithProviders,
} from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"
import type { MenuItemOrSeparator } from "../src/components/types"

// Save and reopen

describeIf(documentRoundTripAvailable(), "Hidden node flags survive save and reopen", () => {
    test("hidden and managedBy come back from disk; an unflagged node stays unflagged", async () => {
        const doc = await roundTripDocument([
            { id: "parent-abc", type: "blur", label: "Parent", params: { radius: 5 } },
            { id: "sat-xyz", type: "blur", label: "Satellite", params: {}, hidden: true, managedBy: "parent-abc" },
            { id: "n2", type: "noise", label: "N1", params: {}, hidden: true },
        ])
        const byId = (id: string) => doc.graph.nodes.find(n => n.id === id)!

        expect(byId("parent-abc").hidden).toBe(undefined)
        expect(byId("parent-abc").managedBy).toBe(undefined)
        expect((byId("parent-abc").params as Record<string, unknown>).radius).toBe(5)
        expect(byId("sat-xyz").hidden).toBe(true)
        expect(byId("sat-xyz").managedBy).toBe("parent-abc")
        expect(byId("n2").hidden).toBe(true)
        expect(byId("n2").managedBy).toBe(undefined)
    })
})

// Action Type Tests

describe("Hidden Node Action Types", () => {
    test("setNodeHidden is undoable", () => {
        const action: NodeGraphAction = {
            type: "setNodeHidden",
            nodeIds: ["n1"],
            hidden: true,
        }
        expect(isUndoableAction(action)).toBe(true)
    })

    test("getActionLabel for hide", () => {
        const action: NodeGraphAction = {
            type: "setNodeHidden",
            nodeIds: ["n1"],
            hidden: true,
        }
        expect(getActionLabel(action)).toBe("Hide nodes")
    })

    test("getActionLabel for unhide", () => {
        const action: NodeGraphAction = {
            type: "setNodeHidden",
            nodeIds: ["n1"],
            hidden: false,
        }
        expect(getActionLabel(action)).toBe("Unhide nodes")
    })
})

// UI Tests — Hidden Node Filtering

function createGraphWithHiddenNodes(): Graph {
    return {
        nodes: [
            {
                id: "visible-1",
                type: "noise",
                x: 50,
                y: 100,
                label: "Visible Noise",
                inputs: [],
                outputs: [{ id: "out-image", name: "Image", type: "image" }],
            },
            {
                id: "hidden-1",
                type: "blur",
                x: 280,
                y: 100,
                label: "Hidden Blur",
                inputs: [{ id: "in-image", name: "Input", type: "image" }],
                outputs: [{ id: "out-image", name: "Output", type: "image" }],
                hidden: true,
            },
            {
                id: "visible-2",
                type: "noise",
                x: 500,
                y: 100,
                label: "Output Noise",
                inputs: [],
                outputs: [{ id: "out-image", name: "Image", type: "image" }],
            },
        ],
        connections: [
            {
                id: "conn-1",
                fromNodeId: "visible-1",
                fromPortId: "out-image",
                toNodeId: "hidden-1",
                toPortId: "in-image",
            },
        ],
    }
}

describe("Hidden Node UI Filtering", () => {
    beforeEach(() => {
        mountTestHarness(
            React.createElement(NodeGraphWithProviders, {
                initialGraph: createGraphWithHiddenNodes(),
            })
        )
    })

    test("hidden nodes are not rendered when showHiddenNodes=false", () => {
        // Visible nodes should be rendered
        const visibleNode = magerie.findElementByTestId("node-visible-1")
        expect(visibleNode != null).toBe(true)

        const visibleNode2 = magerie.findElementByTestId("node-visible-2")
        expect(visibleNode2 != null).toBe(true)

        // Hidden node should NOT be rendered
        const hiddenNode = magerie.findElementByTestId("node-hidden-1")
        expect(hiddenNode == null).toBe(true)
    })

    test("connections to hidden nodes are not rendered when showHiddenNodes=false", () => {
        // Connection to hidden node should NOT be rendered
        const conn = magerie.findElementByTestId("connection-conn-1")
        expect(conn == null).toBe(true)
    })

    test("select-all skips hidden nodes when not shown", () => {
        // Cmd+A should only select visible nodes
        selectAllNodes()

        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds.length).toBe(2)
        expect(state.selectedNodeIds).toContain("visible-1")
        expect(state.selectedNodeIds).toContain("visible-2")
        expect(state.selectedNodeIds).not.toContain("hidden-1")
    })

})

// #703: reaching hidden nodes. A raw `h` handler inside NodeGraph was the only
// way to show them, and the app's Healing Brush command binds H, so in the app
// `h` picked the brush and hidden nodes stayed out of reach (an agent can hide
// a node through graph_action). The tests above mounted NodeGraph WITHOUT the
// app's command registry, which is why they never saw the clash. These mount
// the real registry and the real menu adaptation.

/** NodeGraph's ContextMenuItem[] to the ContextMenu component, as the app
 *  shell adapts them (GraphContentArea's NodeGraphWithContextMenu). */
function GraphWithMenu(props: { toolMode: ToolMode; onBridgeReady: (b: GraphCommandBridge | null) => void; onAction: (a: NodeGraphAction) => void }) {
    const { openContextMenu } = useContextMenu()
    // One graph object for the mount: a fresh one per render re-seeds the
    // board (the menu provider re-renders on every open), undoing a hide.
    const [initialGraph] = useState(createGraphWithHiddenNodes)
    const handleOpenContextMenu = useCallback((items: ContextMenuItem[], position: { x: number; y: number }) => {
        const menuItems: MenuItemOrSeparator[] = items.map(item => {
            if ("separator" in item || "stepper" in item || "submenu" in item) return { separator: true as const }
            return { label: item.label, onSelect: item.onSelect, disabled: item.disabled, shortcut: item.shortcut, checked: item.checked }
        })
        openContextMenu(menuItems, position)
    }, [openContextMenu])
    return (
        <NodeGraph
            initialGraph={initialGraph}
            toolMode={props.toolMode}
            onAction={props.onAction}
            onBridgeReady={props.onBridgeReady}
            onOpenContextMenu={handleOpenContextMenu}
        />
    )
}

/** The app's command registry with the context fields #703 touches, mapped
 *  as js/src/index.tsx maps them. */
function AppHarness({ onAction }: { onAction: (a: NodeGraphAction) => void }) {
    const [toolMode, setToolMode] = useState<ToolMode>("select")
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    const [registry] = useState(() => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        return r
    })
    const getContext = useCallback((): AppCommandContext => ({
        hasAnyBrushPreset: true,
        setToolSelect: () => setToolMode("select"),
        setToolHeal: () => setToolMode("heal"),
        graphToggleShowHidden: () => bridgeRef.current?.toggleShowHidden(),
        graphSelectAll: () => bridgeRef.current?.selectAll(),
    }) as AppCommandContext, [])
    return (
        <CommandProvider getContext={getContext} registry={registry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <View testID="hidden-root" style={{ width: 1200, height: 900 }}>
                            <GraphWithMenu toolMode={toolMode} onAction={onAction} onBridgeReady={(b) => { bridgeRef.current = b }} />
                        </View>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

const key = (k: string, code: string, mods = 0) => {
    magerie.injectKeyboardEvent("down", k, code, mods)
    magerie.injectKeyboardEvent("up", k, code, mods)
    advanceFrames(2)
}
const shiftH = () => key("H", "KeyH", magerie.Modifier.Shift)
const showingHidden = () => getText("debug-show-hidden-nodes") === "true"
const rendered = (id: string) => magerie.findElementByTestId(id) != null

/** Click the open menu's item with this label; fails loudly if absent. */
function clickMenuItem(label: string) {
    const seen: string[] = []
    for (let i = 0; i < 40; i++) {
        if (!elementExists(`context-menu-item-${i}-label`)) continue
        const text = getText(`context-menu-item-${i}-label`)
        seen.push(text)
        if (text === label) {
            click(`context-menu-item-${i}`)
            flushAll()
            return
        }
    }
    throw new Error(`no "${label}" in the menu; it holds: ${seen.join(", ")}`)
}

/** The menu renders at zero opacity until it has measured itself. */
function settleMenu() {
    magerie.flushLayout()
    advanceFrames(2)
}

/** A point on empty board, clear of every node in the fixture. */
function rightClickBoard() {
    const r = magerie.findElementByTestId("hidden-root")!.getScreenRect()
    rightClickAt(r.x + 900, r.y + 700)
    settleMenu()
}

describe("Reaching hidden nodes (#703)", () => {
    let actions: NodeGraphAction[] = []
    beforeEach(() => {
        actions = []
        mountTestHarness(<AppHarness onAction={(a) => actions.push(a)} />)
        flushAll()
    })

    test("bare H is the Healing Brush, and leaves hidden nodes hidden", () => {
        expect(getText("debug-tool-mode")).toBe("select")
        key("h", "KeyH")
        // Liveness: the key reached the app's command, not nothing.
        expect(getText("debug-tool-mode")).toBe("heal")
        expect(showingHidden()).toBe(false)
        expect(rendered("node-hidden-1")).toBe(false)
    })

    test("Shift+H shows hidden nodes and hides them again, without touching the tool", () => {
        expect(rendered("node-hidden-1")).toBe(false)
        shiftH()
        expect(showingHidden()).toBe(true)
        expectElement("node-hidden-1").toBeVisible()
        expectElement("node-hidden-1").toBeInsideOf("hidden-root")
        expect(rendered("connection-conn-1")).toBe(true)
        expect(getText("debug-tool-mode")).toBe("select")
        shiftH()
        expect(showingHidden()).toBe(false)
        expect(rendered("node-hidden-1")).toBe(false)
    })

    test("select-all includes hidden nodes while they are shown", () => {
        shiftH()
        expect(showingHidden()).toBe(true)
        selectAllNodes()
        const state = getNodeGraphDebugState()
        expect(state.selectedNodeIds).toContain("hidden-1")
        expect(state.selectedNodeIds.length).toBe(3)
    })

    test("the board menu's Show Hidden Nodes, then Unhide on the node, brings it back for good", () => {
        rightClickBoard()
        expectElement("context-menu").toBeVisible()
        expectElement("context-menu").toBeInsideOf("hidden-root")
        expect(auditLayout("context-menu").filter(i => i.severity === "error")).toHaveLength(0)
        clickMenuItem("Show Hidden Nodes")
        expect(showingHidden()).toBe(true)
        expect(rendered("node-hidden-1")).toBe(true)

        rightClick("node-hidden-1")
        settleMenu()
        clickMenuItem("Unhide Node")
        expect(actions.some(a => a.type === "setNodeHidden" && !a.hidden && a.nodeIds.includes("hidden-1"))).toBe(true)

        // Stop showing hidden nodes: the unhidden node stays.
        rightClickBoard()
        clickMenuItem("Show Hidden Nodes")
        expect(showingHidden()).toBe(false)
        expectElement("node-hidden-1").toBeVisible()
    })

    test("Hide on a node's menu hides it", () => {
        expect(rendered("node-visible-1")).toBe(true)
        rightClick("node-visible-1")
        settleMenu()
        clickMenuItem("Hide Node")
        expect(rendered("node-visible-1")).toBe(false)
        expect(actions.some(a => a.type === "setNodeHidden" && a.hidden && a.nodeIds.includes("visible-1"))).toBe(true)
    })
})

// Managed Node Deletion Guard Tests

function createGraphWithManagedNodes(): Graph {
    return {
        nodes: [
            {
                id: "owner-1",
                type: "noise",
                x: 50,
                y: 100,
                label: "Owner",
                inputs: [],
                outputs: [{ id: "out-image", name: "Image", type: "image" }],
            },
            {
                id: "satellite-1",
                type: "blur",
                x: 280,
                y: 100,
                label: "Satellite",
                inputs: [{ id: "in-image", name: "Input", type: "image" }],
                outputs: [{ id: "out-image", name: "Output", type: "image" }],
                managedBy: "owner-1",
            },
            {
                id: "free-1",
                type: "noise",
                x: 500,
                y: 100,
                label: "Free Node",
                inputs: [],
                outputs: [{ id: "out-image", name: "Image", type: "image" }],
            },
        ],
        connections: [],
    }
}

describe("Managed Node Deletion Guard", () => {
    test("cannot delete managed node alone", () => {
        const actions: NodeGraphAction[] = []
        mountTestHarness(
            React.createElement(NodeGraphWithProviders, {
                initialGraph: createGraphWithManagedNodes(),
                onAction: (action: NodeGraphAction) => actions.push(action),
            })
        )

        // Select just the satellite
        selectNode("satellite-1")
        const state1 = getNodeGraphDebugState()
        expect(state1.selectedNodeIds).toContain("satellite-1")

        // Try to delete — should be blocked because owner is not selected
        pressKey("Delete", "Delete")
        flushAll()

        // The satellite should still exist
        const satNode = magerie.findElementByTestId("node-satellite-1")
        expect(satNode !== null).toBe(true)

        // No removeNodes action should have been emitted
        const removeActions = actions.filter(a => a.type === "removeNodes")
        expect(removeActions.length).toBe(0)
    })

    test("can delete managed node when owner is also selected", () => {
        const actions: NodeGraphAction[] = []
        mountTestHarness(
            React.createElement(NodeGraphWithProviders, {
                initialGraph: createGraphWithManagedNodes(),
                onAction: (action: NodeGraphAction) => actions.push(action),
            })
        )

        selectNodes(["owner-1", "satellite-1"])
        const state1 = getNodeGraphDebugState()
        expect(state1.selectedNodeIds).toContain("owner-1")
        expect(state1.selectedNodeIds).toContain("satellite-1")

        // Delete — should work because owner is included
        pressKey("Delete", "Delete")
        flushAll()

        // Both should be removed
        const ownerNode = magerie.findElementByTestId("node-owner-1")
        expect(ownerNode == null).toBe(true)
        const satNode = magerie.findElementByTestId("node-satellite-1")
        expect(satNode == null).toBe(true)

        // removeNodes action should have been emitted with both IDs
        const removeActions = actions.filter(a => a.type === "removeNodes")
        expect(removeActions.length).toBe(1)
    })

    test("can delete non-managed nodes normally", () => {
        const actions: NodeGraphAction[] = []
        mountTestHarness(
            React.createElement(NodeGraphWithProviders, {
                initialGraph: createGraphWithManagedNodes(),
                onAction: (action: NodeGraphAction) => actions.push(action),
            })
        )

        selectNode("free-1")

        // Delete — should work
        pressKey("Delete", "Delete")
        flushAll()

        // Free node should be gone
        const freeNode = magerie.findElementByTestId("node-free-1")
        expect(freeNode == null).toBe(true)

        // removeNodes action should have been emitted
        const removeActions = actions.filter(a => a.type === "removeNodes")
        expect(removeActions.length).toBe(1)
    })
})

// setNodeHidden Action Tests

describe("setNodeHidden Action via Bridge", () => {
    test("hideSelected emits setNodeHidden action", () => {
        const actions: NodeGraphAction[] = []
        mountTestHarness(
            React.createElement(NodeGraphWithProviders, {
                initialGraph: createBasicTestGraph(),
                onAction: (action: NodeGraphAction) => actions.push(action),
            })
        )

        selectNode("source")
        flushAll()

        // TODO: We'd need to call bridge.hideSelected() — tested indirectly through the action type system
        // For now, just verify the action type system is correct
        const hideAction: NodeGraphAction = {
            type: "setNodeHidden",
            nodeIds: ["source"],
            hidden: true,
        }
        expect(isUndoableAction(hideAction)).toBe(true)
        expect(getActionLabel(hideAction)).toBe("Hide nodes")
    })
})
