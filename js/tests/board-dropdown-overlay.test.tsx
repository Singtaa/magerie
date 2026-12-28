// The board's dropdown list (a node's select, the Layers blend mode) at any
// zoom and near the board's edge.
//
// Hero e2e run, 17 Oct: zoomed out, the Video Exporter's open preset list
// kept the node's zoomed width while its text stayed full size, so both
// YouTube presets read "YouTub...". The Layers popover drew its own blend
// list inside the popover: near the window's bottom it ran off screen, and
// Escape did not close it. Now the Layers list opens through the same board
// overlay as a node's select, the list is at least as wide as its longest
// label, moves up or left to stay inside the board, and Escape closes it.

import React from "react"
import { describe, test, expect, expectElement, mountTestHarness, flushAll, click, getRect, getText, pressKey, auditLayout, wallSleep, settle } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"

const hasRect = (id: string) => { try { return getRect(id).width > 0 } catch { return false } }

const PRESETS = ["", "youtube-2160", "youtube-1080", "social-1080", "draft-720"]
const TOGGLE = "select-control-vx-preset-toggle"

async function mountExporter(view: { x: number; y: number; scale: number }): Promise<void> {
    magerie.setWindowSize(1280, 800)
    const vx = createGraphNode({ type: "videoExporter", id: "vx", x: 100, y: 100 })
    mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [vx], connections: [] }} initialViewport={view} />)
    await settle("hasRect(TOGGLE)", () => hasRect(TOGGLE))
}

async function openPresets(): Promise<void> {
    click(TOGGLE)
    await settle("hasRect('node-dropdown')", () => hasRect("node-dropdown"))
}

/** The view that puts `testId`'s top `fromBottom` px above the board's bottom,
 *  from where it sits under `view`. */
function viewWithBottomGap(testId: string, view: { x: number; y: number; scale: number }, fromBottom: number) {
    const board = getRect("node-graph")
    return { ...view, y: view.y + (board.y + board.height - fromBottom) - getRect(testId).y }
}

function expectInsideBoard(testId: string): void {
    const board = getRect("node-graph")
    const r = getRect(testId)
    expect(r.x).toBeGreaterThanOrEqual(board.x)
    expect(r.y).toBeGreaterThanOrEqual(board.y)
    expect(r.x + r.width).toBeLessThanOrEqual(board.x + board.width)
    expect(r.y + r.height).toBeLessThanOrEqual(board.y + board.height)
}

describe("a node's dropdown list on the board", () => {
    test("zoomed out, the list shows every label whole", async () => {
        await mountExporter({ x: 0, y: 0, scale: 0.4 })
        await openPresets()
        // The case that cut labels: the list is wider than the zoomed trigger.
        expect(getRect("node-dropdown").width).toBeGreaterThan(getRect(TOGGLE).width)
        for (const value of PRESETS) {
            expectElement(`node-dropdown-option-${value}-label`).toBeVisible()
            expectElement(`node-dropdown-option-${value}-label`).toNotBeTruncated()
        }
        expectElement("node-dropdown").toMeetWCAG("AA")
        expect(auditLayout("node-dropdown").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("near the board's bottom, the list moves up to stay inside it", async () => {
        const view = { x: 0, y: 0, scale: 1 }
        await mountExporter(view)
        const low = viewWithBottomGap(TOGGLE, view, 60)
        await mountExporter(low)
        const toggle = getRect(TOGGLE)
        await openPresets()
        // Under its trigger, the list would end past the board's bottom.
        const board = getRect("node-graph")
        expect(toggle.y + toggle.height + getRect("node-dropdown").height).toBeGreaterThan(board.y + board.height)
        expectInsideBoard("node-dropdown")
        expectElement("node-dropdown-option-youtube-1080").toBeVisible()
    })

    test("Escape closes the list and keeps the value", async () => {
        await mountExporter({ x: 0, y: 0, scale: 1 })
        const before = getText(`${TOGGLE.replace("-toggle", "")}-value`)
        await openPresets()
        pressKey("Escape", "Escape")
        await settle("!hasRect('node-dropdown')", () => !hasRect("node-dropdown"))
        expect(getText(`${TOGGLE.replace("-toggle", "")}-value`)).toBe(before)
    })
})

describe("the Layers popover's blend mode list", () => {
    async function mountImage(view: { x: number; y: number; scale: number }, onAction?: (a: NodeGraphAction) => void): Promise<void> {
        magerie.setWindowSize(1280, 800)
        const img = createGraphNode({ type: "image", id: "img1", x: 200, y: 60 })
        img.width = 240
        img.height = 240
        mountTestHarness(
            <NodeGraphTestWrapper initialGraph={{ nodes: [img], connections: [] }} activeDesignTool="pointer" initialViewport={view} onAction={onAction} />,
        )
        flushAll()
        click("node-img1")
        await settle("hasRect('node-layers-badge-img1')", () => hasRect("node-layers-badge-img1"))
        click("node-layers-badge-img1")
        await settle("hasRect('layers-blend-mode')", () => hasRect("layers-blend-mode"))
    }

    test("opens on the board's overlay and sets the active layer's mode", async () => {
        const modes: string[] = []
        await mountImage({ x: 0, y: 0, scale: 1 }, (a) => {
            if (a.type !== "layerOp" || a.nodeId !== "img1") return
            const active = a.layers.find(l => l.id === a.activeLayerId)
            if (active) modes.push(active.blendMode ?? "normal")
        })
        click("layers-blend-mode")
        await settle("hasRect('node-dropdown')", () => hasRect("node-dropdown"))
        expectElement("node-dropdown-option-normal-label").toNotBeTruncated()
        click("node-dropdown-option-multiply")
        await settle("modes.includes('multiply')", () => modes.includes("multiply"))
        await settle("!hasRect('node-dropdown')", () => !hasRect("node-dropdown"))
        await settle("getText('layers-blend-mode-label') === 'Multiply'", () => getText("layers-blend-mode-label") === "Multiply")
    })

    test("near the board's bottom it stays inside the board, and Escape closes it", async () => {
        const view = { x: 0, y: 0, scale: 1 }
        await mountImage(view)
        const low = viewWithBottomGap("layers-blend-mode", view, 120)
        await mountImage(low)
        const trigger = getRect("layers-blend-mode")
        click("layers-blend-mode")
        await settle("hasRect('node-dropdown')", () => hasRect("node-dropdown"))
        // Under its trigger, the list would end past the board's bottom.
        const board = getRect("node-graph")
        expect(trigger.y + trigger.height + getRect("node-dropdown").height).toBeGreaterThan(board.y + board.height)
        expectInsideBoard("node-dropdown")

        pressKey("Escape", "Escape")
        await settle("!hasRect('node-dropdown')", () => !hasRect("node-dropdown"))
        // The popover stays open: Escape only took the list.
        expect(hasRect("layers-blend-mode")).toBe(true)
    })
})
