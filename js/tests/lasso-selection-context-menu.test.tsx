// Lasso selection context menu — the dedicated right-click menu on the
// active selection (Content-Aware Fill / Invert / Delete Pixels / Deselect).
//
// Covers:
//   - Pure builders: selectionMenuItems (composition, gating, dispatch)
//     and selectionFillTargetNodeIds (image-only, hidden/instance skips,
//     AABB overlap)
//   - e2e board route: with the lasso tool active, button-2 passes through
//     the input layer to the root handler; a click inside the ants opens
//     the selection menu, outside falls back to the background menu
//   - e2e node route: with the pointer tool, the node shell intercepts
//     button-2 and handleNodeContextMenu re-routes clicks inside the ants
//     to the selection menu instead of the node menu
//
// Content-Aware Fill presence depends on the inpaint model actually being
// installed on this machine (isInpaintAvailable()); index assertions
// branch on it so the suite is green with or without the model.

import React, { useCallback, useState } from "react"
import { View, Pressable } from "magerie-react"
import { ContextMenuProvider, useContextMenu } from "../src/components"
import type { DesignTool } from "../src/components"
import {
    NodeGraph,
    createGraphNode,
    selectionMenuItems,
    selectionFillTargetNodeIds,
} from "../src/node-graph"
import type { Graph, ToolMode, NodeGraphAction, ContextMenuItem } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import { isInpaintAvailable } from "../src/nodes"
import type { Selection } from "../src/lasso"
import type { GraphNode } from "../src/graph-model"
import {
    skip,
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    flushAll,
    advanceFrames,
    click,
    rightClickAt,
    elementExists,
    expectElement,
    auditLayout,
    missing,
    pointerSequence,
} from "./framework"
import type { MenuItemOrSeparator } from "../src/components/types"

// Pure builders

function makeNode(props: Partial<GraphNode> & { id: string; x: number; y: number }): GraphNode {
    return {
        id: props.id,
        type: props.type ?? "image",
        x: props.x,
        y: props.y,
        label: props.label ?? "Image",
        inputs: [],
        outputs: [],
        width: props.width ?? 280,
        height: props.height ?? 280,
        params: props.params ?? { canvasWidth: 1024, canvasHeight: 1024 },
        hidden: props.hidden,
        instanceOf: props.instanceOf,
    }
}

function rectSelection(x0: number, y0: number, x1: number, y1: number): Selection {
    return {
        version: 1,
        ops: [{
            type: "replace",
            polygon: [
                { x: x0, y: y0 },
                { x: x1, y: y0 },
                { x: x1, y: y1 },
                { x: x0, y: y1 },
            ],
        }],
    }
}

function itemIds(items: ContextMenuItem[]): string[] {
    return items.map(i => ("separator" in i ? "|" : i.id))
}

/** Narrow to the plain (selectable) menu-item variant. */
function asItem(i: ContextMenuItem): Extract<ContextMenuItem, { onSelect: () => void }> {
    if ("separator" in i || "stepper" in i || "submenu" in i) throw new Error("expected a plain menu item")
    return i
}

describe("Lasso selection menu - selectionFillTargetNodeIds", () => {
    const dims = () => ({ w: 1024, h: 1024 })

    test("includes an overlapping image node, excludes a distant one", () => {
        const near = makeNode({ id: "near", x: 100, y: 100 })
        const far = makeNode({ id: "far", x: 2000, y: 2000 })
        const sel = rectSelection(150, 150, 250, 250)
        expect(selectionFillTargetNodeIds(sel, [near, far], dims)).toEqual(["near"])
    })

    test("image-only: flipbook and other node types are excluded", () => {
        const img = makeNode({ id: "img", x: 100, y: 100 })
        const fb = makeNode({ id: "fb", x: 100, y: 100, type: "flipbook" })
        const brush = makeNode({ id: "br", x: 100, y: 100, type: "brush" })
        const sel = rectSelection(150, 150, 250, 250)
        expect(selectionFillTargetNodeIds(sel, [img, fb, brush], dims)).toEqual(["img"])
    })

    test("hidden nodes and instances are excluded", () => {
        const hidden = makeNode({ id: "h", x: 100, y: 100, hidden: true })
        const inst = makeNode({ id: "i", x: 100, y: 100, instanceOf: "src" })
        const sel = rectSelection(150, 150, 250, 250)
        expect(selectionFillTargetNodeIds(sel, [hidden, inst], dims)).toEqual([])
    })

    test("selection over empty board yields no targets", () => {
        const img = makeNode({ id: "img", x: 100, y: 100 })
        const sel = rectSelection(1000, 1000, 1100, 1100)
        expect(selectionFillTargetNodeIds(sel, [img], dims)).toEqual([])
    })
})

describe("Lasso selection menu - selectionMenuItems", () => {
    const noop = () => {}
    const baseDeps = {
        canInvert: true,
        pixelTargetNodeIds: ["img1"],
        canPastePixels: true,
        runContentAwareFill: noop as (ids: ReadonlyArray<string>) => void,
        invertSelection: noop,
        deletePixels: noop,
        deselect: noop,
        copyPixels: noop,
        cutPixels: noop,
        pastePixels: noop,
    }
    const CLIPBOARD = ["copy-pixels", "cut-pixels", "paste-pixels", "|"]

    test("inpaint available: fill leads, then clipboard, then the selection ops", () => {
        const items = selectionMenuItems({
            ...baseDeps,
            inpaintAvailable: true,
            fillTargetNodeIds: ["img1"],
        })
        expect(itemIds(items)).toEqual([
            "content-aware-fill", "|", ...CLIPBOARD,
            "invert-selection", "delete-pixels", "|", "deselect",
        ])
        expect(asItem(items[0]).disabled).toBe(false)
    })

    test("inpaint unavailable: fill item is absent entirely (#372)", () => {
        const items = selectionMenuItems({
            ...baseDeps,
            inpaintAvailable: false,
            fillTargetNodeIds: ["img1"],
        })
        expect(itemIds(items)).toEqual([
            ...CLIPBOARD, "invert-selection", "delete-pixels", "|", "deselect",
        ])
    })

    test("no fill targets: fill item renders disabled", () => {
        const items = selectionMenuItems({
            ...baseDeps,
            inpaintAvailable: true,
            fillTargetNodeIds: [],
        })
        const fill = asItem(items[0])
        expect(fill.id).toBe("content-aware-fill")
        expect(fill.disabled).toBe(true)
    })

    test("canInvert=false disables the invert item only", () => {
        const items = selectionMenuItems({
            ...baseDeps,
            inpaintAvailable: false,
            fillTargetNodeIds: [],
            canInvert: false,
        })
        const byId = new Map(items.flatMap(i => ("separator" in i || "stepper" in i) ? [] : [[i.id, i] as const]))
        expect(byId.get("invert-selection")?.disabled).toBe(true)
        expect(byId.get("delete-pixels")?.disabled).toBe(undefined)
    })

    test("no pixel targets: copy + cut disabled, paste unaffected", () => {
        const items = selectionMenuItems({
            ...baseDeps,
            inpaintAvailable: false,
            fillTargetNodeIds: [],
            pixelTargetNodeIds: [],
        })
        const byId = new Map(items.flatMap(i => ("separator" in i || "stepper" in i) ? [] : [[i.id, i] as const]))
        expect(byId.get("copy-pixels")?.disabled).toBe(true)
        expect(byId.get("cut-pixels")?.disabled).toBe(true)
        expect(byId.get("paste-pixels")?.disabled).toBe(false)
    })

    test("empty pixel clipboard disables paste only", () => {
        const items = selectionMenuItems({
            ...baseDeps,
            inpaintAvailable: false,
            fillTargetNodeIds: [],
            canPastePixels: false,
        })
        const byId = new Map(items.flatMap(i => ("separator" in i || "stepper" in i) ? [] : [[i.id, i] as const]))
        expect(byId.get("paste-pixels")?.disabled).toBe(true)
        expect(byId.get("copy-pixels")?.disabled).toBe(false)
    })

    test("fill dispatches with the target node ids; ops dispatch their handlers", () => {
        const calls: string[][] = []
        let inverted = 0
        let deleted = 0
        let deselected = 0
        let copied = 0
        let cut = 0
        let pasted = 0
        const items = selectionMenuItems({
            inpaintAvailable: true,
            fillTargetNodeIds: ["a", "b"],
            pixelTargetNodeIds: ["a", "b"],
            canPastePixels: true,
            canInvert: true,
            runContentAwareFill: ids => calls.push([...ids]),
            invertSelection: () => { inverted++ },
            deletePixels: () => { deleted++ },
            deselect: () => { deselected++ },
            copyPixels: () => { copied++ },
            cutPixels: () => { cut++ },
            pastePixels: () => { pasted++ },
        })
        for (const item of items) {
            if ("onSelect" in item) item.onSelect()
        }
        expect(calls).toEqual([["a", "b"]])
        expect(inverted).toBe(1)
        expect(deleted).toBe(1)
        expect(deselected).toBe(1)
        expect(copied).toBe(1)
        expect(cut).toBe(1)
        expect(pasted).toBe(1)
    })
})

// End-to-end through NodeGraph

const emptyRegistry = new CommandRegistry<{}>()

/** Bridges NodeGraph's ContextMenuItem[] to the ContextMenu component —
 *  the same adaptation the app shell does (NodeGraphWithContextMenu). */
function GraphWithMenu({
    initialGraph, actionLog, tool, designTool,
}: {
    initialGraph: Graph
    actionLog: ActionLog
    tool: ToolMode
    designTool: DesignTool | null
}) {
    const { openContextMenu } = useContextMenu()
    const handleAction = useCallback((_a: NodeGraphAction) => {}, [])
    const handleOpenContextMenu = useCallback((items: ContextMenuItem[], position: { x: number; y: number }) => {
        const menuItems: MenuItemOrSeparator[] = items.map(item => {
            if ("separator" in item) return { separator: true as const }
            if ("stepper" in item || "submenu" in item) return { separator: true as const } // not exercised here
            return {
                label: item.label,
                onSelect: item.onSelect,
                disabled: item.disabled,
                shortcut: item.shortcut,
            }
        })
        openContextMenu(menuItems, position)
    }, [openContextMenu])
    return (
        <NodeGraph
            initialGraph={initialGraph}
            actionLog={actionLog}
            toolMode={tool}
            activeDesignTool={designTool}
            onAction={handleAction}
            onOpenContextMenu={handleOpenContextMenu}
        />
    )
}

function Harness({ initialGraph, actionLog }: { initialGraph: Graph; actionLog: ActionLog }) {
    const [tool] = useState<ToolMode>("select")
    const [designTool, setDesignTool] = useState<DesignTool | null>(null)
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                            <Pressable testID="set-design-lasso" onPress={() => setDesignTool("lasso")}>
                                <View style={{ width: 1, height: 1 }} />
                            </Pressable>
                            <Pressable testID="set-design-none" onPress={() => setDesignTool(null)}>
                                <View style={{ width: 1, height: 1 }} />
                            </Pressable>
                            <View style={{ flex: 1 }}>
                                <GraphWithMenu
                                    initialGraph={initialGraph}
                                    actionLog={actionLog}
                                    tool={tool}
                                    designTool={designTool}
                                />
                            </View>
                        </View>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function makeGraph(): Graph {
    const node = createGraphNode({ type: "image", id: "img1", x: 300, y: 150 })
    return { nodes: [node], connections: [] }
}

function nodeRect(): { x: number; y: number; width: number; height: number } {
    const el = magerie.findElementByTestId("node-img1")
    if (!el) throw new Error("node-img1 not found")
    return el.getScreenRect()
}

function dragLasso(points: ReadonlyArray<[number, number]>): void {
    pointerSequence([{ type: "down", x: points[0][0], y: points[0][1] }])
    for (let i = 1; i < points.length; ++i) {
        pointerSequence([{ type: "move", x: points[i][0], y: points[i][1] }])
    }
    const last = points[points.length - 1]
    pointerSequence([{ type: "up", x: last[0], y: last[1] }])
    advanceFrames(2)
}

/** Draw a rect lasso around the node's centre. Returns the selection
 *  centre (inside) and a point on empty board (outside). */
function lassoAroundNodeCenter(): { inside: [number, number]; outside: [number, number] } {
    click("set-design-lasso")
    flushAll()
    const r = nodeRect()
    const x0 = r.x + r.width * 0.25
    const y0 = r.y + r.height * 0.3
    const x1 = r.x + r.width * 0.75
    const y1 = r.y + r.height * 0.7
    dragLasso([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])
    return {
        inside: [(x0 + x1) / 2, (y0 + y1) / 2],
        outside: [Math.max(10, r.x - 120), Math.max(10, r.y - 60)],
    }
}

/** Array index of the Deselect item in the selection menu. Separators share
 *  the index space (context-menu-item-<i> / context-menu-separator-<i>), and
 *  the fill item's presence depends on whether the inpaint model is
 *  installed on this machine.
 *
 *  Derived from the production builder rather than hardcoded: the menu has
 *  gained rows twice now (Content-Aware Fill, then the clipboard block), and
 *  a magic number silently turns "Deselect" into "click whatever moved into
 *  slot 3". Only the gates that change item PRESENCE matter here. */
function deselectIndex(): number {
    const noop = () => {}
    const items = selectionMenuItems({
        inpaintAvailable: isInpaintAvailable(),
        fillTargetNodeIds: ["img1"],
        pixelTargetNodeIds: ["img1"],
        canPastePixels: false,
        canInvert: true,
        runContentAwareFill: noop,
        invertSelection: noop,
        deletePixels: noop,
        deselect: noop,
        copyPixels: noop,
        cutPixels: noop,
        pastePixels: noop,
    })
    const idx = items.findIndex(i => !("separator" in i) && !("stepper" in i) && i.id === "deselect")
    if (idx < 0) throw new Error("selection menu has no deselect item")
    return idx
}

describe("Lasso selection menu e2e", () => {
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        actionLog = new ActionLog()
    })

    test("board route: right-click inside the ants opens the selection menu; Deselect clears it", () => {
        if (typeof magerie === "undefined" || !magerie.lasso) return skip(missing("lasso"))
        mountTestHarness(<Harness initialGraph={makeGraph()} actionLog={actionLog} />)
        advanceFrames(3)

        const { inside } = lassoAroundNodeCenter()
        expect(elementExists("lasso-ants-dashed")).toBe(true)

        // Lasso tool still active: button-2 passes through the input layer
        // to the root handler.
        rightClickAt(inside[0], inside[1])
        advanceFrames(2)
        expectElement("context-menu").toBeVisible()
        expect(auditLayout("context-menu").filter(i => i.severity === "error")).toHaveLength(0)
        if (isInpaintAvailable()) {
            // Fill item occupies slot 0 when the model is installed.
            expect(elementExists("context-menu-item-0")).toBe(true)
        }

        click(`context-menu-item-${deselectIndex()}`)
        advanceFrames(2)
        expect(elementExists("context-menu")).toBe(false)
        expect(elementExists("lasso-ants-dashed")).toBe(false)
    })

    test("board route: right-click outside the ants falls back to the background menu", () => {
        if (typeof magerie === "undefined" || !magerie.lasso) return skip(missing("lasso"))
        mountTestHarness(<Harness initialGraph={makeGraph()} actionLog={actionLog} />)
        advanceFrames(3)

        const { outside } = lassoAroundNodeCenter()
        expect(elementExists("lasso-ants-dashed")).toBe(true)

        rightClickAt(outside[0], outside[1])
        advanceFrames(2)
        expectElement("context-menu").toBeVisible()
        // Background menu is 4 entries (Reset Zoom / Frame All / sep /
        // Paste), so slot 0..3. The selection menu's Deselect always sits
        // well past that, whether or not the inpaint model is installed —
        // its presence here would mean the selection menu mis-routed.
        expect(deselectIndex()).toBeGreaterThan(3)
        expect(elementExists(`context-menu-item-${deselectIndex()}`)).toBe(false)
        expect(elementExists("lasso-ants-dashed")).toBe(true)
    })

    test("node route: pointer tool right-click inside the ants over the node opens the selection menu, not the node menu", () => {
        if (typeof magerie === "undefined" || !magerie.lasso) return skip(missing("lasso"))
        mountTestHarness(<Harness initialGraph={makeGraph()} actionLog={actionLog} />)
        advanceFrames(3)

        const { inside } = lassoAroundNodeCenter()
        click("set-design-none")
        flushAll()
        expect(elementExists("lasso-ants-dashed")).toBe(true)

        // The node shell intercepts button-2 → handleNodeContextMenu →
        // selection-menu re-route (click is inside the ants).
        rightClickAt(inside[0], inside[1])
        advanceFrames(2)
        expectElement("context-menu").toBeVisible()

        click(`context-menu-item-${deselectIndex()}`)
        advanceFrames(2)
        // Deselect ran (selection menu), and the node menu's Cut/Copy
        // definitely didn't: the node survives untouched.
        expect(elementExists("lasso-ants-dashed")).toBe(false)
        expect(elementExists("node-img1")).toBe(true)
    })
})
