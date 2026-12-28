// Every panel a node opens under its pill or toolbar (a Frame's panels, an
// Image node's Layers and History, a Flipbook's settings) opens south of it,
// never above, and is at most a fixed height, scrolling past it. Neither the
// side nor the height follows the window: it stays south with a maximum
// height, as other popovers do. This reverses #973 and #1003, which flipped a
// panel above its pill and capped it to the window. Each case near the
// window's bottom proves the premise (no room below) before the claim. The
// Frame's own cases are frame-panel-below-pill.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, getRect, settle } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { placeSouthPanel } from "../src/node-graph/NodePanelLayer"
import { createGraphNode } from "../src/node-graph"

const hasRect = (id: string) => { try { return getRect(id).width > 0 } catch { return false } }
const pressPath = (x: number, y: number) => magerie.hitTestPath(Math.round(x), Math.round(y))

// historyNodeY: the History bar is short (38), so its node sits lower, the
// pill still on the board.
const views = [
    { name: "at 100%", view: { x: 0, y: 0, scale: 1 }, historyNodeY: 380 },
    { name: "zoomed out and panned", view: { x: 140, y: 120, scale: 0.8 }, historyNodeY: 400 },
]

/** One Image node, 512 x 384; at y 310 its bottom edge is at 694 of an 800 pt board. */
function mountImage(view: { x: number; y: number; scale: number }, nodeY = 310, size = { w: 512, h: 384 }): void {
    magerie.setWindowSize(1280, 800)
    const img = createGraphNode({ type: "image", id: "img1", x: 520, y: nodeY })
    img.width = size.w
    img.height = size.h
    mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [img], connections: [] }} activeDesignTool="pointer" initialViewport={view} />)
    flushAll()
}

async function openPanel(badge: string, panel: string): Promise<void> {
    click("node-img1")
    await settle(`hasRect('${badge}')`, () => hasRect(badge))
    click(badge)
    await settle(`hasRect('${panel}')`, () => hasRect(panel))
    flushAll()
}

/** Three layers, as in #973's report. */
function addTwoLayers(): void {
    click("layers-add")
    flushAll()
    click("layers-add")
    flushAll()
}

/** The panel's height when it opens high on the board, with room for all of it. */
async function fullHeight(badge: string, panel: string, fill = () => {}): Promise<number> {
    mountImage({ x: 0, y: 0, scale: 1 }, 40, { w: 240, h: 180 })
    await openPanel(badge, panel)
    fill()
    return getRect(panel).height
}

/** Below the pill the board has less room than `height`; the panel is under
 *  the pill and that tall, not cut to the window. */
function expectSouthAndWhole(panel: string, height: number): void {
    const pill = getRect("node-title-pill-img1")
    const board = getRect("node-graph")
    expect(board.y + board.height - (pill.y + pill.height)).toBeLessThan(height)
    const pop = getRect(panel)
    expect(pop.y).toBeGreaterThanOrEqual(pill.y + pill.height)
    expect(Math.round(pop.height)).toBe(Math.round(height))
}

describe("an Image node's Layers popover on a large node low in the window", () => {
    for (const v of views) test(`${v.name}, it opens south of the pill at its full height`, async () => {
        const full = await fullHeight("node-layers-badge-img1", "layers-popover-img1", addTwoLayers) * v.view.scale
        mountImage(v.view)
        await openPanel("node-layers-badge-img1", "layers-popover-img1")
        addTwoLayers()
        expectSouthAndWhole("layers-popover-img1", full)
    })

    test("held out: with room below, it opens below the pill", async () => {
        mountImage({ x: 0, y: 0, scale: 1 }, 80, { w: 240, h: 180 })
        await openPanel("node-layers-badge-img1", "layers-popover-img1")
        const pill = getRect("node-title-pill-img1")
        expect(getRect("layers-popover-img1").y).toBeGreaterThanOrEqual(pill.y + pill.height)
    })
})

describe("an Image node's History popover on a large node low in the window", () => {
    for (const v of views) test(`${v.name}, it opens south of the pill at its full height`, async () => {
        const full = await fullHeight("node-timelapse-badge-img1", "history-popover-img1") * v.view.scale
        // Low enough that even its short bar has no room under the pill.
        mountImage(v.view, v.historyNodeY)
        await openPanel("node-timelapse-badge-img1", "history-popover-img1")
        expectSouthAndWhole("history-popover-img1", full)
    })
})

describe("a Flipbook's settings panel on a node low in the window", () => {
    test("it opens south of the transport row at its full height", () => {
        const mount = (y: number) => {
            magerie.setWindowSize(1280, 800)
            const fb = createGraphNode({ type: "flipbook", id: "fb1", x: 400, y })
            mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [fb], connections: [] }} activeDesignTool="pointer" initialViewport={{ x: 0, y: -400, scale: 1 }} />)
            flushAll()
            click("flipbook-gear-fb1")
            flushAll()
            flushAll()
        }
        mount(400)
        const full = getRect("flipbook-settings-fb1").height
        mount(820)
        const board = getRect("node-graph")
        const row = getRect("flipbook-transport-fb1")
        const pop = getRect("flipbook-settings-fb1")
        expect(board.y + board.height - (row.y + row.height)).toBeLessThan(full)
        expect(pop.y).toBeGreaterThanOrEqual(row.y + row.height)
        expect(pop.height).toBe(full)
    })
})

describe("placeSouthPanel: the one rule", () => {
    const board = { x: 0, y: 0, width: 1280, height: 800 }
    const anchor = { x: 400, y: 380, width: 80, height: 22 }

    test("taller than its max height: capped there, wherever the anchor is", () => {
        for (const y of [20, 380, 760]) {
            const p = placeSouthPanel({ width: 260, height: 500 }, 440, { anchor: { ...anchor, y }, board, scale: 1, align: "center" })
            expect(p.maxHeight).toBe(440)
        }
    })

    test("held out: shorter than its max height, uncapped, even with no room below", () => {
        const p = placeSouthPanel({ width: 260, height: 300 }, 440, { anchor: { ...anchor, y: 760 }, board, scale: 1, align: "center" })
        expect(p).toEqual({ dx: 0, maxHeight: null })
    })

    test("across: shifted onto the board; with no anchor on screen, not shifted", () => {
        const edge = placeSouthPanel({ width: 260, height: 300 }, 440, { anchor: { ...anchor, x: -20 }, board, scale: 1, align: "center" })
        // Centred on the anchor its left is -20 + 40 - 130 = -110; the board's margin is 8.
        expect(edge.dx).toBe(118)
        expect(placeSouthPanel({ width: 260, height: 300 }, 440, null).dx).toBe(0)
    })
})

describe("near the board's left edge", () => {
    test("a Frame's panel shifts right onto the board", () => {
        magerie.setWindowSize(1280, 800)
        const frame = {
            id: "vf1", type: "vectorFrame", x: -120, y: 40, label: "vf1",
            inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
            width: 300, height: 300, params: { width: 300, height: 300 },
        }
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [frame], connections: [] } as never} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        click("vector-frame-tab-options-vf1")
        flushAll()
        flushAll()
        const pill = getRect("node-title-pill-vf1")
        const pop = getRect("vector-frame-popover-vf1")
        // Liveness: centred on the pill it would start left of the board.
        expect(pill.x + pill.width / 2 - pop.width / 2).toBeLessThan(0)
        expect(pop.x).toBeGreaterThanOrEqual(0)
        expect(pressPath(pop.x + 12, pop.y + pop.height / 2)).toContain("vector-frame-popover-vf1")
    })
})
