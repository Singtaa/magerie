// A pixel paste hands back the tool you had when it commits or cancels.
//
// A paste switches to the lasso for its transform. Enter and Esc only ended
// the transform, so the lasso stayed on, and its board-wide input layer took
// every press meant for the Layers popover: + did nothing until V, and a drag
// on the opacity slider drew a selection (Gaps.md, 5 Oct; Magerie Hero D5/D6).
//
// The App's own useLassoTransformMode drives a real NodeGraph, derived the way
// GraphContentArea derives toolMode and activeDesignTool. The paste goes
// through the node menu's Paste, the same pastePixels Cmd+V reaches.

import React, { useCallback, useRef, useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import { ContextMenuProvider, useContextMenu } from "../src/components"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction, ContextMenuItem, GraphCommandBridge } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import { getPaintSession } from "../src/canvas"
import { setPixelClipboard, clearPixelClipboard } from "../src/lasso"
import { useLassoTransformMode, selectedDesignToolFor, effectiveDesignToolFor } from "../src/app"
import { isBrushToolMode } from "../src/document"
import type { ActiveTool } from "../src/document"
import { paintStroke, selectNode } from "./node-graph-utils"
import {
    skip,
    describe, test, expect, beforeEach, mountTestHarness, flushAll,
    advanceFrames, click, rightClickAt, elementExists, getText, pressKey,
    missing,
} from "./framework"
import type { MenuItemOrSeparator } from "../src/components/types"

const NODE_ID = "img1"
const emptyRegistry = new CommandRegistry<{}>()

/** The open menu's row ids, by row index (separators included, as ContextMenu numbers them). */
let menuIds: (string | null)[] = []
let layerCounts: number[] = []
let bridge: GraphCommandBridge | null = null

function Board({ actionLog }: { actionLog: ActionLog }) {
    const [activeTool, setActiveTool] = useState<ActiveTool>("pointer")
    const activeToolRef = useRef(activeTool)
    activeToolRef.current = activeTool
    const lasso = useLassoTransformMode({ activeTool, activeToolRef, setActiveTool })
    const toolMode = isBrushToolMode(activeTool) ? activeTool : "select"
    const designTool = effectiveDesignToolFor(toolMode, selectedDesignToolFor(activeTool))

    const graphRef = useRef<Graph>({
        nodes: [createGraphNode({ type: "image", id: NODE_ID, x: 300, y: 120 })],
        connections: [],
    })
    const { openContextMenu } = useContextMenu()
    const handleOpenContextMenu = useCallback((items: ContextMenuItem[], position: { x: number; y: number }) => {
        menuIds = items.map(item => ("separator" in item ? null : item.id))
        const rows: MenuItemOrSeparator[] = items.map(item => {
            if ("separator" in item || "stepper" in item || "submenu" in item) return { separator: true as const }
            return { label: item.label, onSelect: item.onSelect, disabled: item.disabled, shortcut: item.shortcut }
        })
        openContextMenu(rows, position)
    }, [openContextMenu])
    const handleAction = useCallback((a: NodeGraphAction) => {
        if (a.type === "layerOp" && a.nodeId === NODE_ID) layerCounts.push(a.layers.length)
    }, [])
    const button = (testID: string, tool: ActiveTool) => (
        <Pressable testID={testID} onPress={() => setActiveTool(tool)}>
            <View style={{ width: 1, height: 1 }} />
        </Pressable>
    )
    return (
        <View testID="harness-root" style={{ width: 1200, height: 800 }}>
            {button("tool-pointer", "pointer")}
            {button("tool-brush", "brush")}
            {button("tool-lasso", "lasso")}
            <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                <Text testID="probe-tool">{activeTool}</Text>
            </View>
            <View style={{ flex: 1 }}>
                <NodeGraph
                    initialGraph={graphRef.current}
                    actionLog={actionLog}
                    toolMode={toolMode}
                    activeDesignTool={designTool}
                    lassoTransformActive={lasso.lassoTransformActive}
                    onLassoTransformCancel={lasso.handleLassoTransformCancel}
                    onLassoTransformCommit={lasso.handleLassoTransformCommit}
                    getLassoTransformExitIntent={lasso.getLassoTransformExitIntent}
                    onRequestFloatingPaste={lasso.handleRequestFloatingPaste}
                    onLassoSelectionExistsChange={lasso.setLassoSelectionExists}
                    onAction={handleAction}
                    onOpenContextMenu={handleOpenContextMenu}
                    onBridgeReady={b => { bridge = b }}
                />
            </View>
        </View>
    )
}

function Harness({ actionLog }: { actionLog: ActionLog }) {
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <Board actionLog={actionLog} />
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function nodeCentre(): { x: number; y: number } {
    const r = magerie.findElementByTestId(`node-${NODE_ID}`)!.getScreenRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

/** Inked texels in the node's active layer. */
function inkCount(): number {
    const s = getPaintSession(NODE_ID)
    const tex = s ? s.layerTextureId(s.activeLayerId) : null
    const rb = tex ? magerie.gpu!.readbackTexture(tex) : undefined
    if (!rb) throw new Error("no layer texture to read")
    let n = 0
    for (let i = 3; i < rb.data.length; i += 4) if (rb.data[i] > 0) n++
    return n
}

/** A short stroke gives the node its paint session, then the given tool. */
function mountWithTool(tool: "tool-pointer" | "tool-lasso"): { x: number; y: number } {
    mountTestHarness(<Harness actionLog={new ActionLog()} />)
    advanceFrames(3)
    const c = nodeCentre()
    click("tool-brush")
    paintStroke(c.x - 60, c.y - 60, c.x - 50, c.y - 60, { steps: 2 })
    advanceFrames(3)
    click(tool)
    flushAll()
    return c
}

/** A 24 px red square on the clipboard, copied from inside the node. */
function copyRedSquare(at: { x: number; y: number }): void {
    const tex = magerie.gpu!.createBlankTexture(24, 24, 1, 0, 0, 1)
    const square = [{ x: 0, y: 0 }, { x: 24, y: 0 }, { x: 24, y: 24 }, { x: 0, y: 24 }]
    setPixelClipboard({ textureId: tex, width: 24, height: 24, scale: 1, worldX: at.x, worldY: at.y, ops: [{ type: "replace", polygon: square }] })
}

/** Right-click the node, Paste: the piece floats in a lasso transform. */
function pasteFromNodeMenu(at: { x: number; y: number }): void {
    rightClickAt(at.x + 40, at.y + 40)
    advanceFrames(2)
    const idx = menuIds.indexOf("paste-pixels")
    expect(idx).toBeGreaterThan(-1)
    click(`context-menu-item-${idx}`)
    advanceFrames(3)
    expect(elementExists("lasso-transform-overlay")).toBe(true)
    expect(getText("probe-tool")).toBe("lasso")
}

/** Cmd+V's route (the graph command bridge): pastes into the one selected node. */
function pasteByCommand(): void {
    if (!bridge) throw new Error("no graph command bridge")
    bridge.paste()
    flushAll()
    advanceFrames(3)
    expect(elementExists("lasso-transform-overlay")).toBe(true)
    expect(getText("probe-tool")).toBe("lasso")
}

function worldOfNode(): { x: number; y: number } {
    return { x: 300 + 40, y: 120 + 40 }
}

describe("a paste hands back the tool you had", () => {
    beforeEach(() => {
        saveSettings(getDefaultSettings())
        clearPixelClipboard()
        menuIds = []
        layerCounts = []
        bridge = null
    })

    test("Enter commits the paste and hands back V; the Layers popover's + then adds a layer", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.lasso) return skip(missing("gpu", "lasso"))
        const c = mountWithTool("tool-pointer")
        const inkBefore = inkCount()
        copyRedSquare(worldOfNode())
        pasteFromNodeMenu(c)

        pressKey("Enter", "Enter")
        advanceFrames(3)
        expect(elementExists("lasso-transform-overlay")).toBe(false)
        // Committed, not cancelled: the hand-back ran after the commit read
        // its intent.
        expect(inkCount()).toBeGreaterThan(inkBefore + 100)
        expect(getText("probe-tool")).toBe("pointer")

        expect(selectNode(NODE_ID)).toBe(true)
        advanceFrames(2)
        click(`node-layers-badge-${NODE_ID}`)
        advanceFrames(2)
        expect(elementExists(`layers-popover-${NODE_ID}`)).toBe(true)
        click("layers-add")
        advanceFrames(2)
        expect(layerCounts[layerCounts.length - 1]).toBe(2)
    })

    test("Esc cancels the paste and hands back V", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.lasso) return skip(missing("gpu", "lasso"))
        const c = mountWithTool("tool-pointer")
        const inkBefore = inkCount()
        copyRedSquare(worldOfNode())
        pasteFromNodeMenu(c)

        pressKey("Escape", "Escape")
        advanceFrames(3)
        expect(elementExists("lasso-transform-overlay")).toBe(false)
        expect(inkCount()).toBe(inkBefore)
        expect(getText("probe-tool")).toBe("pointer")
    })

    test("a paste made on the lasso stays on the lasso", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.lasso) return skip(missing("gpu", "lasso"))
        // On the lasso a right-click reaches the lasso, not the node menu,
        // so the paste goes the way Cmd+V does, into the selected node.
        mountWithTool("tool-pointer")
        expect(selectNode(NODE_ID)).toBe(true)
        click("tool-lasso")
        flushAll()
        expect(getText("probe-tool")).toBe("lasso")
        copyRedSquare(worldOfNode())
        pasteByCommand()
        pressKey("Enter", "Enter")
        advanceFrames(3)
        expect(elementExists("lasso-transform-overlay")).toBe(false)
        expect(getText("probe-tool")).toBe("lasso")
    })

    test("a tool picked while the paste floats stays picked", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.lasso) return skip(missing("gpu", "lasso"))
        const c = mountWithTool("tool-pointer")
        copyRedSquare(worldOfNode())
        pasteFromNodeMenu(c)
        click("tool-brush")
        advanceFrames(3)
        expect(elementExists("lasso-transform-overlay")).toBe(false)
        expect(getText("probe-tool")).toBe("brush")
    })
})
