// NodeGraph Test Utilities
//
// High-level test helpers for NodeGraph interactions.
// Use these instead of low-level pointer events for reliable, readable tests.
//
// Usage:
//   import { connectPorts, selectNode, clickConnection } from "./node-graph-utils"
//
//   mountTestHarness(<NodeGraph initialGraph={graph} />)
//   connectPorts("source", "out-image", "filter", "in-image")
//   selectNode("filter")
//   clickConnection("conn-1")

import React from "react"
import { flushAll, advanceFrames, moveTo, hoverAt, getElement, getRect, elementExists, findText, gesture, FRAME_MS, getPathBounds as frameworkGetPathBounds, primaryModifier, primaryKeyFlag, click, pressReceipt, pointerSequence } from "./framework"
import { NodeGraph } from "../src/node-graph"
import type { Graph, ToolMode, NodeGraphAction } from "../src/node-graph/types"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { defaultTheme } from "../src/theme"
import { NODE_FAMILIES } from "../src/nodes"

// Shared Test Scaffolding

/**
 * Wrapper that provides keybindings + command context for NodeGraph keyboard shortcuts.
 * Use this when your test needs Delete, Cmd+A, or other keyboard-driven features.
 *
 * Uses real app commands so that keyboard shortcuts (Delete, Tab, Escape, etc.)
 * dispatch through the command system to the NodeGraph bridge.
 */
export function NodeGraphWithProviders({ initialGraph, onAction, toolMode, activeDesignTool, initialActionBar, onRecallColor, onRecallBrush, onRecallBrushAsset, resolveBrushThumbnail, activeBrushPresetId, toolSlots, onActivatePointerTool, onActivateLassoTool, playbackStore, viewStateScope, getNodeInstanceState, actionLog, initialViewport, gridSnapEnabled, animateTransitions, onBridgeReady, nodeErrors, userKeybindings, onOpenContextMenu }: {
    initialGraph: Graph
    viewStateScope?: number
    onAction?: (action: any) => void
    playbackStore?: import("../src/pipeline").PlaybackStore
    toolMode?: ToolMode
    activeDesignTool?: import("../src/components").DesignTool | null
    initialActionBar?: import("../src/action-bar").ActionBarData
    onRecallColor?: (color: { r: number; g: number; b: number }) => void
    onRecallBrush?: (presetId: string) => void
    onRecallBrushAsset?: (assetRef: import("../src/assets").AssetRef, snapshot?: import("../src/action-bar").BrushSlotSnapshot) => void
    resolveBrushThumbnail?: (presetId: string, assetRef?: import("../src/assets").AssetRef) => string | undefined
    activeBrushPresetId?: string
    toolSlots?: import("../src/action-bar").ToolSlotHost
    onActivatePointerTool?: () => void
    onActivateLassoTool?: () => void
    getNodeInstanceState?: <T = unknown>(nodeId: string, key: string) => T | undefined
    /** The undo log NodeGraph records into (default: its own private one). */
    actionLog?: import("../src/actions").ActionLog
    /** Board pan and zoom at mount. The platform-neutral way to start zoomed:
     *  a wheel scroll pans on Mac but zooms on Windows. */
    initialViewport?: { x: number; y: number; scale: number }
    gridSnapEnabled?: boolean
    animateTransitions?: boolean
    onBridgeReady?: (bridge: import("../src/node-graph/types").GraphCommandBridge | null) => void
    /** usePipeline().nodeErrors, as GraphContentArea passes it. */
    nodeErrors?: ReadonlyMap<string, string>
    /** The user's keybinding overrides, as Settings > Keyboard stores them. */
    userKeybindings?: import("../src/keybindings").UserKeybinding[]
    /** NodeGraph's menus, as the app shell receives them (the board and
     *  node menus open only through this). */
    onOpenContextMenu?: (items: import("../src/node-graph/types").ContextMenuItem[], position: { x: number; y: number }) => void
}) {
    // A TooltipProvider inside the keybindings, where the app has it
    // (App.tsx): without one useTooltip finds no controller and every hover
    // handler is a silent no-op, so any tooltip assertion mounted through this
    // harness passes VACUOUSLY - an absence assertion in particular would ship
    // green and blind (#581); outside the keybindings no key chip resolves.
    return React.createElement(NodeGraphTestWrapper, { initialGraph, onAction, toolMode, activeDesignTool, initialActionBar, onRecallColor, onRecallBrush, onRecallBrushAsset, resolveBrushThumbnail, activeBrushPresetId, toolSlots, onActivatePointerTool, onActivateLassoTool, playbackStore, viewStateScope, getNodeInstanceState, actionLog, initialViewport, gridSnapEnabled, animateTransitions, onBridgeReady, nodeErrors, userKeybindings, onOpenContextMenu, withTooltips: true })
}

/**
 * Basic 3-node test graph (source → filter → output), no connections.
 * Nodes have image ports for connection testing.
 */
export function createBasicTestGraph(): Graph {
    return {
        nodes: [
            {
                id: "source",
                type: "noise",
                x: 50,
                y: 100,
                width: 200,
                height: 100,
                label: "Noise",
                inputs: [],
                outputs: [
                    { id: "out-image", name: "Image", type: "image" },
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
        connections: [],
    }
}

/**
 * 3-node graph with a connection from source → filter.
 */
export function createConnectedTestGraph(): Graph {
    return {
        ...createBasicTestGraph(),
        connections: [
            {
                id: "conn1",
                fromNodeId: "source",
                fromPortId: "out-image",
                toNodeId: "filter",
                toPortId: "in-image",
            },
        ],
    }
}

// Constants (mirrored from graph-model/constants.ts)

export const NODE_WIDTH = 200
export const NODE_HEIGHT = 100
export const PORT_SIZE = 14
export const HEADER_HEIGHT = 28
export const PORT_GAP = 8
export const DRAG_THRESHOLD = 5

// State Inspection

/**
 * Get the current NodeGraph selection state by reading testID-based state elements.
 * NodeGraph exposes state via `debug-*` testIDs (hidden elements with state as text).
 */
export function getNodeGraphDebugState(): {
    selectedNodeIds: string[]
    selectedConnectionIds: string[]
    selectedStrokeIds: string[]
    isDragging: boolean
    dragType: "idle" | "connection" | "box-select" | "nodes"
    hoveredPort: { nodeId: string; portId: string } | null
    validDropTargets: Array<{ nodeId: string; portId: string }>
    viewport: { x: number; y: number; scale: number }
} {

    // Parse hovered port (format: "nodeId:portId" or empty)
    let hoveredPort: { nodeId: string; portId: string } | null = null
    const hoveredPortText = findText("debug-hovered-port") || ""
    if (hoveredPortText) {
        const [nodeId, portId] = hoveredPortText.split(":")
        if (nodeId && portId) {
            hoveredPort = { nodeId, portId }
        }
    }

    // Parse valid drop targets (array of "nodeId:portId" strings)
    let validDropTargets: Array<{ nodeId: string; portId: string }> = []
    try {
        const targetsText = findText("debug-valid-drop-targets") || "[]"
        const targets = JSON.parse(targetsText) as string[]
        validDropTargets = targets.map(t => {
            const [nodeId, portId] = t.split(":")
            return { nodeId, portId }
        })
    } catch {
        // Ignore parse errors
    }

    // Parse viewport
    let viewport = { x: 0, y: 0, scale: 1 }
    try {
        const viewportText = findText("debug-viewport") || "{}"
        viewport = JSON.parse(viewportText)
    } catch {
        // Ignore parse errors
    }

    const dragType = (findText("debug-drag-state") || "idle") as "idle" | "connection" | "box-select" | "nodes"

    return {
        selectedNodeIds: JSON.parse(findText("debug-selected-nodes") || "[]"),
        selectedConnectionIds: JSON.parse(findText("debug-selected-connections") || "[]"),
        selectedStrokeIds: JSON.parse(findText("debug-selected-strokes") || "[]"),
        isDragging: dragType !== "idle",
        dragType,
        hoveredPort,
        validDropTargets,
        viewport,
    }
}

/**
 * Check if debug state elements are available.
 * If not, tests using state inspection won't work.
 */
export function hasDebugState(): boolean {
    return !!magerie.findElementByTestId("debug-selected-nodes")
}

/** Raise the Action Bar as a person does: the pointer in its reveal zone at
 *  the window's bottom, just left of it (no slot hovered), past the dwell and
 *  the slide. Down, the bar is below the window and takes no clicks. */
export function raiseActionBar(): void {
    const bar = getElement("action-bar")!.getScreenRect()
    const box = getElement("action-bar-container")!.getScreenRect()
    hoverAt(bar.x - 20, box.y + box.height - 8)
    flushAll()
    advanceFrames(Math.ceil(500 / FRAME_MS))
}

/**
 * Read the current Action Bar state (10 sparse slots of mixed kinds:
 * nodeGroup / color / lasso / brush, or null). Mirrors the JSON written into
 * the `debug-action-bar` testID element by NodeGraph.
 */
export function getActionBarState(): {
    slots: Array<({ kind: string } & Record<string, unknown>) | null>
} {
    const text = findText("debug-action-bar")
    if (text === null) return { slots: [] }
    try {
        const parsed = JSON.parse(text || '{"slots":[]}')
        return parsed && Array.isArray(parsed.slots) ? parsed : { slots: [] }
    } catch {
        return { slots: [] }
    }
}

/**
 * Back-compat DIGIT-indexed node-group view of the Action Bar: index `d` holds
 * the `nodeGroup` recalled by pressing key "d" (null otherwise). The Action Bar
 * stores slots in WoW order (index 0 = key "1", index 9 = key "0"); this view
 * remaps back to digit order so legacy node-group
 * behavior tests can keep addressing groups by the digit they press.
 */
export function getSelectionGroupsState(): Array<
    { nodeIds: string[]; connectionIds: string[]; strokeIds: string[] } | null
> {
    const slots = getActionBarState().slots
    const out: Array<{ nodeIds: string[]; connectionIds: string[]; strokeIds: string[] } | null> = []
    for (let d = 0; d < 10; d++) {
        const idx = d === 0 ? 9 : d - 1
        const s = slots[idx]
        out[d] = s && s.kind === "nodeGroup"
            ? {
                nodeIds: (s.nodeIds as string[]) ?? [],
                connectionIds: (s.connectionIds as string[]) ?? [],
                strokeIds: (s.strokeIds as string[]) ?? [],
            }
            : null
    }
    return out
}

// Port Position Calculation

export interface PortInfo {
    nodeId: string
    portId: string
    isOutput: boolean
}

/**
 * Calculate port screen position.
 * This mirrors the getPortScreenPosition logic from NodeGraph.tsx.
 *
 * @param nodeId - Node ID
 * @param portId - Port ID
 * @param isOutput - Whether this is an output port
 * @param viewport - Optional viewport transform (defaults to no transform)
 */
export function getPortScreenPosition(
    nodeId: string,
    portId: string,
    isOutput: boolean,
    viewport: { x: number; y: number; scale: number } = { x: 0, y: 0, scale: 1 }
): { x: number; y: number } | null {
    // Get node element to find its position
    const nodeEl = magerie.findElementByTestId(`node-${nodeId}`)
    if (!nodeEl) return null

    const nodeRect = nodeEl.getScreenRect()

    // Find the port element to determine its index
    const portEl = magerie.findElementByTestId(`port-${nodeId}-${portId}`)
    if (!portEl) return null

    const portRect = portEl.getScreenRect()

    // Return center of port
    return {
        x: portRect.x + portRect.width / 2,
        y: portRect.y + portRect.height / 2,
    }
}

/**
 * Get port center position by testID.
 * Simpler than getPortScreenPosition - just reads the element rect.
 */
export function getPortCenter(nodeId: string, portId: string): { x: number; y: number } | null {
    const portEl = magerie.findElementByTestId(`port-${nodeId}-${portId}`)
    if (!portEl) return null

    const rect = portEl.getScreenRect()
    return {
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
    }
}

// Connection Utilities

/**
 * Calculate the midpoint of a cubic bezier curve.
 * Used to find a clickable point on a connection.
 *
 * For cubic bezier: M x1,y1 C cp1x,y1 cp2x,y2 x2,y2
 * Where:
 *   cp1x = x1 + (x2-x1) * curvature
 *   cp2x = x2 - (x2-x1) * curvature
 *   y1 stays at y1 for cp1, y2 stays at y2 for cp2
 */
export function getBezierMidpoint(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    t: number = 0.5,
    curvature: number = 0.5
): { x: number; y: number } {
    const dx = x2 - x1
    const cp1x = x1 + dx * curvature
    const cp1y = y1
    const cp2x = x2 - dx * curvature
    const cp2y = y2

    // Cubic bezier formula: B(t) = (1-t)^3*P0 + 3*(1-t)^2*t*P1 + 3*(1-t)*t^2*P2 + t^3*P3
    const oneMinusT = 1 - t
    const oneMinusT2 = oneMinusT * oneMinusT
    const oneMinusT3 = oneMinusT2 * oneMinusT
    const t2 = t * t
    const t3 = t2 * t

    const x = oneMinusT3 * x1 + 3 * oneMinusT2 * t * cp1x + 3 * oneMinusT * t2 * cp2x + t3 * x2
    const y = oneMinusT3 * y1 + 3 * oneMinusT2 * t * cp1y + 3 * oneMinusT * t2 * cp2y + t3 * y2

    return { x, y }
}

/**
 * Re-exported from `./framework` so node-graph helpers and other tests share
 * a single implementation.
 */
export const getPathBounds = frameworkGetPathBounds

/**
 * Get the clickable midpoint of a connection.
 * First tries to use the path bounds, then falls back to calculating from port positions.
 *
 * @param connectionId - The connection ID (with or without "connection-" prefix)
 * @returns The screen coordinates of the connection midpoint, or null if not found
 */
export function getConnectionMidpoint(connectionId: string): { x: number; y: number } | null {
    // Normalize connectionId
    const testId = connectionId.startsWith("connection-") ? connectionId : `connection-${connectionId}`

    // Try to get path bounds from the native API
    const bounds = getPathBounds(testId)
    if (bounds) {
        // Return center of path bounds
        return {
            x: bounds.x + bounds.width / 2,
            y: bounds.y + bounds.height / 2,
        }
    }

    // Fallback: can't find the connection element
    // Use getConnectionMidpointFromPorts if you have the port information
    return null
}

/**
 * Get connection midpoint given the port information.
 *
 * @param fromNodeId - Source node ID
 * @param fromPortId - Source port ID
 * @param toNodeId - Target node ID
 * @param toPortId - Target port ID
 */
export function getConnectionMidpointFromPorts(
    fromNodeId: string,
    fromPortId: string,
    toNodeId: string,
    toPortId: string
): { x: number; y: number } | null {
    const fromPos = getPortCenter(fromNodeId, fromPortId)
    const toPos = getPortCenter(toNodeId, toPortId)

    if (!fromPos || !toPos) return null

    return getBezierMidpoint(fromPos.x, fromPos.y, toPos.x, toPos.y)
}

// High-Level Interactions

/**
 * Connect two ports by simulating a drag gesture.
 *
 * @param fromNodeId - Source node ID
 * @param fromPortId - Source port ID
 * @param toNodeId - Target node ID
 * @param toPortId - Target port ID
 * @param steps - Number of intermediate drag steps (default: 5)
 * @returns true if the drag completed successfully
 */
export function connectPorts(
    fromNodeId: string,
    fromPortId: string,
    toNodeId: string,
    toPortId: string,
    steps: number = 5
): boolean {
    const fromPos = getPortCenter(fromNodeId, fromPortId)
    const toPos = getPortCenter(toNodeId, toPortId)

    if (!fromPos || !toPos) {
        return false
    }

    // Start drag from source port center
    magerie.injectPointerEvent("down", fromPos.x, fromPos.y)
    flushAll()

    // Move past drag threshold
    const thresholdX = fromPos.x + DRAG_THRESHOLD + 2
    const thresholdY = fromPos.y
    magerie.injectPointerEvent("move", thresholdX, thresholdY)
    flushAll()

    // Interpolate to target in steps
    for (let i = 1; i <= steps; i++) {
        const t = i / steps
        const x = thresholdX + (toPos.x - thresholdX) * t
        const y = thresholdY + (toPos.y - thresholdY) * t
        magerie.injectPointerEvent("move", x, y)
    }
    flushAll()

    // Release at target
    magerie.injectPointerEvent("up", toPos.x, toPos.y)
    flushAll()

    return true
}

/**
 * Drag a port without dropping (for testing drag state).
 *
 * @param nodeId - Node ID
 * @param portId - Port ID
 * @param toX - Target X coordinate
 * @param toY - Target Y coordinate
 */
export function dragPortTo(
    nodeId: string,
    portId: string,
    toX: number,
    toY: number
): boolean {
    const fromPos = getPortCenter(nodeId, portId)
    if (!fromPos) return false

    magerie.injectPointerEvent("down", fromPos.x, fromPos.y)
    flushAll()

    // Move past threshold
    magerie.injectPointerEvent("move", fromPos.x + DRAG_THRESHOLD + 2, fromPos.y)
    flushAll()

    // Move to target
    magerie.injectPointerEvent("move", toX, toY)
    flushAll()

    return true
}

/**
 * Complete a drag that was started with dragPortTo.
 */
export function releaseDrag(x: number, y: number): void {
    magerie.injectPointerEvent("up", x, y)
    flushAll()
}

/**
 * Cancel a drag by pressing Escape.
 * Note: This requires the node-graph to be focused and inside a KeybindingsProvider.
 * As a fallback, releases the pointer at an invalid position.
 */
export function cancelDrag(): void {
    // Try Escape key first (requires KeybindingsProvider)
    magerie.setFocusByTestId("node-graph")
    magerie.injectKey("Escape", "Escape")
    flushAll()

    // If still dragging, release at an invalid position as fallback
    // (releasing in empty space without a valid target cancels the connection)
    magerie.injectPointerEvent("up", -100, -100)
    flushAll()
}

/**
 * Select a node by clicking on it.
 *
 * @param nodeId - Node ID (without "node-" prefix)
 * @param modifiers - Optional modifiers (metaKey for Cmd, ctrlKey for Ctrl)
 */
export function selectNode(
    nodeId: string,
    modifiers: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean } = {}
): boolean {
    const result = magerie.injectClickOnElement(`node-${nodeId}`, modifiers)
    flushAll()
    return result
}

/**
 * Show a Frame's Contents, left of it: its tab, only while it is hidden (open
 * on another Frame counts as hidden here).
 *
 * @param frameId - The Frame's node ID
 */
export function showFrameContents(frameId = "vf1"): void {
    if (elementExists(`frame-contents-viewport-${frameId}`)) return
    click(`vector-frame-tab-hierarchy-${frameId}`)
    flushAll()
}

/**
 * Hide a Frame's Contents with its tab, when it shows. For suites about the
 * Frame's art, whose Frame sits so near the board's left edge that Contents,
 * stopped at the edge, would cover the Frame.
 *
 * @param frameId - The Frame's node ID
 */
export function hideFrameContents(frameId = "vf1"): void {
    const tab = `vector-frame-tab-hierarchy-${frameId}`
    // No Frame, its pill off screen, or a draw tool's layer over it: a
    // person could not press the tab either, so nothing changes.
    if (!elementExists(tab)) return
    const r = getRect(tab)
    if (!magerie.hitTestPath(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)).includes(tab)) return
    if (!elementExists(`frame-contents-viewport-${frameId}`)) return
    click(tab)
    flushAll()
}

/** Stamps for doubleClickRowName, 10 s apart per call so no two calls pair. */
let rowPressStamp = 1000

/**
 * A double-click on a Contents row's name as a person makes one: two presses
 * at its centre, stamped `gapSec` apart on the PointerEvent.timestamp clock.
 * The list judges a double press by those stamps (pressTime, #733), so a
 * busy render between the presses cannot split it. Injected presses carry no
 * stamp unless given one, and fall back to the wall clock. `between` runs
 * between the two presses (a stall, in a test of one).
 */
export function doubleClickRowName(testId: string, opts: { gapSec?: number; between?: () => void } = {}): void {
    const receipt = pressReceipt(testId)
    if (!receipt.reachedTarget) throw new Error(`doubleClickRowName("${testId}") lands on "${receipt.landedOn}"`)
    const t = (rowPressStamp += 10)
    const press = (at: number) => pointerSequence([
        { type: "down", x: receipt.x, y: receipt.y, timestamp: at },
        { type: "up", x: receipt.x, y: receipt.y, timestamp: at },
    ])
    press(t)
    opts.between?.()
    press(t + (opts.gapSec ?? 0.1))
}

/**
 * Select multiple nodes.
 *
 * @param nodeIds - Array of node IDs
 */
export function selectNodes(nodeIds: string[]): boolean {
    if (nodeIds.length === 0) return true

    // Select first node
    if (!selectNode(nodeIds[0])) return false

    // Cmd+click the rest
    for (let i = 1; i < nodeIds.length; i++) {
        if (!selectNode(nodeIds[i], primaryKeyFlag())) return false
    }

    return true
}

/**
 * Clear selection by clicking on empty canvas area.
 */
export function clearSelection(): void {
    // Click on the node-graph container at a position unlikely to hit any nodes
    const graphEl = magerie.findElementByTestId("node-graph")
    if (graphEl) {
        const rect = graphEl.getScreenRect()
        // Click near the top-left corner (usually empty)
        magerie.injectClick(rect.x + 10, rect.y + 10)
        flushAll()
    }
}

/**
 * Click on a connection by calculating its midpoint.
 * IMPORTANT: This requires knowing the connection's endpoint ports.
 *
 * @param fromNodeId - Source node ID
 * @param fromPortId - Source port ID
 * @param toNodeId - Target node ID
 * @param toPortId - Target port ID
 * @param modifiers - Click modifiers
 */
export function clickConnectionByPorts(
    fromNodeId: string,
    fromPortId: string,
    toNodeId: string,
    toPortId: string,
    modifiers: { metaKey?: boolean; ctrlKey?: boolean } = {}
): boolean {
    const midpoint = getConnectionMidpointFromPorts(fromNodeId, fromPortId, toNodeId, toPortId)
    if (!midpoint) return false

    magerie.injectClick(midpoint.x, midpoint.y, modifiers)
    flushAll()
    return true
}

/**
 * Click on a connection by its testID (uses native getPathBounds API).
 *
 * @param connectionTestId - The connection testID (e.g., "connection-conn1")
 * @param modifiers - Click modifiers
 * @returns true if the click succeeded, false if connection not found
 */
export function clickConnection(
    connectionTestId: string,
    modifiers: { metaKey?: boolean; ctrlKey?: boolean } = {}
): boolean {
    const midpoint = getConnectionMidpoint(connectionTestId)
    if (!midpoint) return false

    magerie.injectClick(midpoint.x, midpoint.y, modifiers)
    flushAll()
    return true
}

/**
 * Perform box selection by dragging on empty canvas.
 * Box selection is the default behavior when dragging on empty canvas (no shift key needed).
 *
 * @param startX - Start X coordinate (screen space)
 * @param startY - Start Y coordinate (screen space)
 * @param endX - End X coordinate (screen space)
 * @param endY - End Y coordinate (screen space)
 */
export function boxSelect(
    startX: number,
    startY: number,
    endX: number,
    endY: number
): void {
    // Box selection is default drag behavior on empty canvas
    magerie.injectPointerEvent("down", startX, startY)
    flushAll()

    // Move to create selection box
    magerie.injectPointerEvent("move", endX, endY)
    flushAll()

    // Release
    magerie.injectPointerEvent("up", endX, endY)
    flushAll()
}

/**
 * Drag selected nodes by a delta.
 *
 * @param deltaX - Horizontal movement
 * @param deltaY - Vertical movement
 * @param nodeIdToDrag - Node ID to drag (should be selected; if multiple selected, all move)
 */
export function dragSelectedNodes(
    deltaX: number,
    deltaY: number,
    nodeIdToDrag: string
): boolean {
    const result = magerie.injectDragOnElement(`node-${nodeIdToDrag}`, deltaX, deltaY)
    flushAll()
    return result
}

/** Drag a Frame by its name label. */
export function dragFrameByLabel(frameId: string, deltaX: number, deltaY: number): boolean {
    const result = magerie.injectDragOnElement(`node-title-${frameId}`, deltaX, deltaY)
    flushAll()
    return result
}

/**
 * Delete selected items (nodes and/or connections).
 */
export function deleteSelected(): void {
    // Focus the graph for keyboard events
    magerie.setFocusByTestId("node-graph")
    magerie.injectKey("Delete", "Delete")
    flushAll()
}

/**
 * Select all nodes (Cmd+A).
 */
export function selectAllNodes(): void {
    magerie.setFocusByTestId("node-graph")
    magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
    flushAll()
}

/**
 * Open the omni menu at a specific position.
 *
 * @param x - X coordinate (screen space)
 * @param y - Y coordinate (screen space)
 */
export function openOmni(x: number, y: number): void {
    // Double-click to open omni menu
    magerie.injectClick(x, y)
    magerie.injectClick(x, y)
    flushAll()
}

/**
 * Open omni menu via Cmd+P shortcut.
 */
export function openOmniViaShortcut(): void {
    magerie.setFocusByTestId("node-graph")
    magerie.injectKey("p", "KeyP", { modifiers: primaryModifier() })
    flushAll()
}

/**
 * Open omni menu with Tab, the way the first-run hint tells users to.
 */
export function openOmniViaTab(): void {
    magerie.setFocusByTestId("node-graph")
    magerie.injectKey("Tab", "Tab")
    flushAll()
}

/**
 * Open every folded family in an open Omni menu (empty search), so each
 * menu node has its own row. Scrolls each family row into the list first:
 * a click off the list's window misses.
 */
export function openOmniFamilies(): void {
    const list = magerie.findElementByTestId("omni-list")
    if (!list) throw new Error("openOmniFamilies: the Omni menu is not open")
    for (const id of NODE_FAMILIES.map(f => `omni-family-${f.id}`)) {
        if (!elementExists(id)) continue
        list.setScrollOffset(0, 0)
        flushAll()
        const l = getRect("omni-list")
        const r = getRect(id)
        list.setScrollOffset(0, Math.max(0, r.y - l.y - 8))
        flushAll()
        click(id)
    }
}

// Verification Helpers

/**
 * Check if a node is selected by examining its visual state.
 */
export function isNodeSelected(nodeId: string): boolean {
    const node = magerie.findElementByTestId(`node-${nodeId}`)
    if (!node) return false

    // Selected nodes have a specific border color (see Node.tsx)
    const borderColor = node.getStyle("borderColor")
    return borderColor === defaultTheme.colors.nodeSelected
}

/**
 * Check if a connection exists.
 */
export function connectionExists(connectionId: string): boolean {
    return !!magerie.findElementByTestId(`connection-${connectionId}`)
}

/**
 * Check if a connection is selected by examining its stroke color.
 */
// Paint Stroke Simulation (Item 2)

export interface PaintStrokeOptions {
    /** Number of intermediate move events (default: 10) */
    steps?: number
    /** Pressure at each point, 0-1 (default: 1.0) */
    pressure?: number
    /** Pen tilt, normalized [-1, 1]. Passing any tilt marks the injected
     *  events as PEN pointers (see injectPointerEvent), which skips the
     *  synthetic mouse taper + its width-catch-up floor — instant injected
     *  strokes never age past that floor, so mouse-classified test strokes
     *  paint thinner than nominal. Use a sub-threshold value (0.0001) to get
     *  pen classification with no tilt dynamics. */
    tiltX?: number
    tiltY?: number
    /** Time between samples (gesture()'s frameMs): one frame by default (#922 M15c);
     *  0 flushes after each with no time, null is a burst. */
    frameMs?: number | null
}

/**
 * Simulate a brush stroke by injecting pointer events.
 * Requires the NodeGraph to be in paint/brush mode.
 *
 * @param fromX - Start X (screen coordinates)
 * @param fromY - Start Y (screen coordinates)
 * @param toX - End X (screen coordinates)
 * @param toY - End Y (screen coordinates)
 * @param options - Stroke options
 */
export function paintStroke(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    options?: PaintStrokeOptions
): void {
    const steps = options?.steps ?? 10
    const pressure = options?.pressure ?? 1.0
    const tilt = options?.tiltX !== undefined || options?.tiltY !== undefined
        ? { tiltX: options?.tiltX ?? 0, tiltY: options?.tiltY ?? 0 }
        : null

    gesture({ frameMs: options?.frameMs === undefined ? FRAME_MS : options.frameMs }).down(fromX, fromY, { pressure, ...tilt }).moveTo(toX, toY, { steps }).up().run()
}

/**
 * Simulate a brush stroke across an image node's center.
 * Looks up the node element's screen rect and strokes across it.
 *
 * @param nodeId - Image node ID (without "node-" prefix)
 * @param deltaX - Horizontal stroke distance relative to node center
 * @param deltaY - Vertical stroke distance relative to node center
 * @param options - Stroke options
 */
export function paintStrokeOnNode(
    nodeId: string,
    deltaX: number,
    deltaY: number,
    options?: PaintStrokeOptions
): void {
    const nodeEl = magerie.findElementByTestId(`node-${nodeId}`)
    if (!nodeEl) {
        throw new Error(`Node element "node-${nodeId}" not found for paint stroke`)
    }
    const rect = nodeEl.getScreenRect()
    const cx = rect.x + rect.width / 2
    const cy = rect.y + rect.height / 2
    paintStroke(cx - deltaX / 2, cy - deltaY / 2, cx + deltaX / 2, cy + deltaY / 2, options)
}

// Exports

export default {
    // Test scaffolding
    NodeGraphWithProviders,
    createBasicTestGraph,
    createConnectedTestGraph,

    // State inspection
    getNodeGraphDebugState,
    hasDebugState,

    // Position helpers
    getPortScreenPosition,
    getPortCenter,
    getBezierMidpoint,
    getConnectionMidpoint,
    getConnectionMidpointFromPorts,

    // High-level interactions
    connectPorts,
    dragPortTo,
    releaseDrag,
    cancelDrag,
    selectNode,
    selectNodes,
    clearSelection,
    clickConnection,
    clickConnectionByPorts,
    boxSelect,
    dragSelectedNodes,
    deleteSelected,
    selectAllNodes,
    openOmni,
    openOmniViaShortcut,
    openOmniViaTab,

    // Verification
    isNodeSelected,
    connectionExists,

    // Paint stroke simulation
    paintStroke,
    paintStrokeOnNode,
}

/**
 * A committed vector path's bounds INCLUDING the live playback / scrub
 * transform. During play the overlay moves members through a native wrapper
 * View transform (`vector-path-xf-<id>`), which `getPathBounds` ignores
 * (it reads the path geometry). Translate only - enough to detect motion.
 */
export function getLivePathBounds(pathId: string): { x: number; y: number; width: number; height: number } | null {
    const b = frameworkGetPathBounds(`vector-path-${pathId}`)
    if (!b) return null
    const xfId = `vector-path-xf-${pathId}`
    if (!elementExists(xfId)) return b
    const el = getElement(xfId)
    if (!el) return b
    const tx = Number(el.getStyle("translateX")) || 0
    const ty = Number(el.getStyle("translateY")) || 0
    return { ...b, x: b.x + tx, y: b.y + ty }
}

/** The fit chords (Alt+F / Shift+Alt+F) commit every fitted node in ONE
 *  resizeNodes action (#757). The resize of `nodeId` (default: the first) in
 *  the first such action, or undefined when no fit was committed. */
export function fitResize(actions: NodeGraphAction[], nodeId?: string): { nodeId: string; width: number; height: number; x?: number; y?: number } | undefined {
    for (const a of actions) {
        if (a.type !== "resizeNodes") continue
        return nodeId ? a.resizes.find(r => r.nodeId === nodeId) : a.resizes[0]
    }
    return undefined
}

/** A Frame's Shift+Alt+F scale rides in the same resizeNodes action
 *  (`scales`). The scale of `nodeId` (default: the first) in the first such
 *  action, or undefined when no Frame was scaled. */
export function fitScale(actions: NodeGraphAction[], nodeId?: string): { nodeId: string; scale: number; anchor?: "topLeft" | "center" } | undefined {
    for (const a of actions) {
        if (a.type !== "resizeNodes" || !a.scales) continue
        return nodeId ? a.scales.find(s => s.nodeId === nodeId) : a.scales[0]
    }
    return undefined
}
