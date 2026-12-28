// A Frame's Options and Animate panels always open south of its bottom pill
// and are at most FRAME_PANEL_MAX_HEIGHT tall; taller content scrolls inside.
// Neither the side nor the height follows the window: it stays south, with a
// maximum height. Contents sits left of the Frame instead, its top at the
// Frame's top, at most FRAME_INSPECTOR_MAX_HEIGHT tall, and a pick's fields
// are in the inspector right of the Frame, not under its rows.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, getRect, elementExists, expectElement, auditLayout } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode, showFrameContents } from "./node-graph-utils"
import { FRAME_INSPECTOR_MAX_HEIGHT } from "../src/node-graph/testing"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"

function frame(y: number): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 400, y, width: 300, height: 200, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 300, height: 200, clipContents: false },
    }
}

function bar(id: string, y: number, h = 30): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(450, y), a(550, y), a(550, y + h), a(450, y + h)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}

/** The Frame at world y `y` with `paths` inside, `tab` open, at 100%. */
function mountPanel(y: number, tab = "hierarchy", paths: VectorPath[] = [bar("a", y + 40), bar("b", y + 100)]): void {
    magerie.setWindowSize(1280, 800)
    const graph: Graph = { nodes: [frame(y)], connections: [], annotations: { strokes: [], paths } }
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
    flushAll()
    expect(selectNode("vf1")).toBe(true)
    flushAll()
    if (tab === "hierarchy") showFrameContents()
    else click(`vector-frame-tab-${tab}-vf1`)
    flushAll()
    flushAll()
}

/** Forty thin members: more rows than Contents' tree shows at once. */
const many = (y: number) => Array.from({ length: 40 }, (_, i) => bar(`m${i}`, y + 10 + i * 4, 3))

const pill = () => getRect("node-title-pill-vf1")
const panel = () => getRect("vector-frame-popover-vf1")
const board = () => getRect("node-graph")

describe("a Frame's panel opens south of its pill", () => {
    test("near the window's bottom, Options opens south at its full height, not above or cut to the window", () => {
        mountPanel(100, "options")
        const full = panel().height
        // Low enough that Options has less room under the pill than it needs.
        const b = board()
        mountPanel(100 + (b.y + b.height) - 120 - (pill().y + pill().height), "options")
        const p = pill()
        expect(b.y + b.height - (p.y + p.height)).toBeLessThan(full)
        expect(panel().y).toBeGreaterThanOrEqual(p.y + p.height)
        expect(panel().height).toBe(full)
    })

    test("a member picked low on the board: Contents is left of the Frame, its top at the Frame's top, and the fields are in the inspector", () => {
        mountPanel(100)
        const b = board()
        mountPanel(100 + (b.y + b.height) - 120 - (pill().y + pill().height))
        click("vfrow-a")
        flushAll()
        flushAll()
        const f = getRect("node-vf1"), c = getRect("frame-contents-viewport-vf1")
        expect(c.x + c.width).toBeLessThanOrEqual(f.x)
        expect(Math.round(c.y)).toBe(Math.round(f.y))
        expectElement("frame-member-fields-vf1").toBeInsideOf("frame-inspector-viewport-vf1")
    })
})

describe("Contents stays under FRAME_INSPECTOR_MAX_HEIGHT: its tree scrolls its own rows", () => {
    test("Contents with forty members, high on the board: its own height, under the cap, and a wheel scrolls the rows", () => {
        mountPanel(60, "hierarchy", many(60))
        const shown = getRect("frame-contents-viewport-vf1")
        expect(Math.round(shown.height)).toBe(Math.round(panel().height))
        expect(shown.height).toBeLessThanOrEqual(FRAME_INSPECTOR_MAX_HEIGHT)
        // A row a few down from the top of the ones in view.
        const inView = Array.from({ length: 40 }, (_, i) => `vfrow-m${i}`)
            .filter(id => elementExists(id))
            .map(id => ({ id, y: getRect(id).y }))
            .filter(r => r.y >= shown.y && r.y < shown.y + shown.height)
            .sort((a, b) => a.y - b.y)
        // Liveness: forty rows would not fit; only some are in view.
        expect(inView.length).toBeGreaterThan(4)
        expect(inView.length).toBeLessThan(40)
        const id = inView[4].id
        const before = getRect(id).y
        magerie.injectScroll(Math.round(shown.x + shown.width / 2), Math.round(shown.y + shown.height / 2), 0, -60)
        flushAll()
        expect(getRect(id).y).toBeLessThan(before)
    })

    test("held out: a short Contents is its own height, with no scrolling", () => {
        mountPanel(100)
        const shown = getRect("frame-contents-viewport-vf1")
        expect(Math.round(shown.height)).toBe(Math.round(panel().height))
        expect(panel().height).toBeLessThan(FRAME_INSPECTOR_MAX_HEIGHT)
    })
})

describe("a Frame's Contents: the rows alone", () => {
    test("a pick's fields are in the inspector, not under the rows, and the rows lay out clean", () => {
        mountPanel(100)
        expect(elementExists("vfrow-a")).toBe(true)
        click("vfrow-a")
        flushAll()
        flushAll()
        expectElement("frame-member-fields-vf1").toBeInsideOf("frame-inspector-viewport-vf1")
        expect(auditLayout("vector-frame-popover-vf1").filter(i => i.severity === "error")).toHaveLength(0)
    })
})
