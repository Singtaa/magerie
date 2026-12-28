// A selected node's outline is drawn OUTSIDE the node: drawn
// inset, it was covered by anything that fills the node to its edge, and the
// YouTube player in a Webpage node is a native view the board cannot paint
// over. The outline is the screen-space border (#1014): 2 screen px just
// outside the node's rect at every zoom, the way a Frame's already was.

import React from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, advanceFrames, getRect, getText, stubNative, pixelAt, screenshot } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import { webVideoHostTestId, videoNodeHeight } from "../src/node-graph/testing"
import { clearSessionPosters } from "../src/webvideo"
import type { GraphNode } from "../src/graph-model"

const SELECTED = { r: 0xc0, g: 0x88, b: 0x20 }   // theme nodeSelected
const near = (p: { r: number; g: number; b: number } | null, c: { r: number; g: number; b: number }, tol = 24) =>
    !!p && Math.abs(p.r - c.r) <= tol && Math.abs(p.g - c.g) <= tol && Math.abs(p.b - c.b) <= tol
const isOutline = (x: number, y: number) => near(pixelAt(Math.round(x), Math.round(y)), SELECTED)

function node(type: string, id: string, width: number, height: number, params: Record<string, unknown> = {}): GraphNode {
    const n = createGraphNode({ type, id, x: 40, y: 60 })
    n.width = width
    n.height = height
    n.params = { ...n.params, ...params }
    return n
}

/** One selected node on a board at `scale`; its on-screen rect. */
function selected(n: GraphNode, scale: number) {
    magerie.setWindowSize(1280, 900)
    mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [n], connections: [] }} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale }} />)
    flushAll()
    advanceFrames(2)
    expect(selectNode(n.id), `${n.id} selects`).toBe(true)
    flushAll()
    // Liveness: the board has it selected, so an outline must be drawn.
    expect(getText("debug-selected-nodes")).toContain(n.id)
    magerie.forceRender()
    // The body as laid out on screen: a body may size to its content, and the
    // title pill sits below it, outside this rect.
    const r = getRect(`node-${n.id}`)
    return { left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height }
}

/** The left, right and bottom edges (the top carries the title pill), the
 *  sides at `fy` of the height (their middle by default): the two screen px
 *  just outside are the outline, the pixel just inside is the node. */
function expectOutlineOutside(r: { left: number; top: number; right: number; bottom: number }, what: string, fy = 0.5) {
    const midY = r.top + (r.bottom - r.top) * fy, midX = (r.left + r.right) / 2
    expect([
        `left outside: ${isOutline(r.left - 1, midY)} ${isOutline(r.left - 2, midY)}`,
        `right outside: ${isOutline(r.right, midY)} ${isOutline(r.right + 1, midY)}`,
        `bottom outside: ${isOutline(midX, r.bottom)} ${isOutline(midX, r.bottom + 1)}`,
        `left inside: ${isOutline(r.left + 1, midY)}`,
        `right inside: ${isOutline(r.right - 2, midY)}`,
        `bottom inside: ${isOutline(midX, r.bottom - 2)}`,
    ], what).toEqual([
        "left outside: true true",
        "right outside: true true",
        "bottom outside: true true",
        "left inside: false",
        "right inside: false",
        "bottom inside: false",
    ])
}

describe("a selected node's outline is outside the node", () => {
    for (const [type, w, h] of [["noise", 220, 260], ["text", 240, 120], ["image", 260, 200]] as const) {
        test(`${type} at 100%`, () => {
            expectOutlineOutside(selected(node(type, "n1", w, h), 1), type)
        })
    }

    test("the same 2 screen px at 300%, not 6", () => {
        // Small enough to stay whole on screen at 300%.
        const r = selected(node("text", "n1", 160, 80), 3)
        expect(r.right - r.left, "drawn at 300%").toBeGreaterThan(400)
        expectOutlineOutside(r, "text at 300%")
        // Constant width: nothing past the second pixel out is outline.
        expect(isOutline(r.left - 4, (r.top + r.bottom) / 2), "3 px out is not outline").toBe(false)
    })
})

/** A player that opens and draws nothing (the board cannot paint over the
 *  real one, so where it sits is what a case checks), and offline hosts: no
 *  poster, no oEmbed, no network. */
function stubVideoPlayer(): void {
    stubNative(magerie, "webVideo", {
        maxLive: () => 6, open: () => 1, setShown: () => {}, pause: () => {}, close: () => {},
        setPassthroughBottom: () => {}, click: () => false,
        _liveForTests: () => [], _followCostUsForTests: () => 0, _eventForTests: () => {}, _takesPressAtForTests: () => false,
    })
    stubNative(magerie.http, "request", (opts, cb) => {
        cb(opts.binaryResponse ? { ok: false, status: 404 } : { ok: false, status: 0, error: "offline" })
    })
}

describe("a selected Webpage video node's outline is clear of the player", () => {
    afterEach(() => { clearSessionPosters() })

    test("the outline lies outside the player's rect, all round", () => {
        stubVideoPlayer()
        const n = node("webpage", "page", 480, videoNodeHeight(480), { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
        const r = selected(n, 1)
        // The native player covers its host's rect, whatever the board paints
        // there. The host sits inside the node, so an outline outside the node
        // is outside the player.
        const host = getRect(webVideoHostTestId("page"))
        expect(host.width > 0 && host.height > 0, "the player's host is laid out").toBe(true)
        expect([host.x >= r.left, host.y >= r.top, host.x + host.width <= r.right, host.y + host.height <= r.bottom],
            "the player sits inside the node").toEqual([true, true, true, true])
        expectOutlineOutside(r, "webpage video")
    })
})

// Four kinds: an Image, a Text, a Frame and a video node, selected, at 100%
// and 300%. Each keeps its outline outside at a constant 2 screen px, and each
// is captured for review.
describe("Image, Text, Frame and video: outside at 100% and 300%", () => {
    afterEach(() => { clearSessionPosters() })

    const kinds: Array<[string, () => GraphNode]> = [
        ["image", () => node("image", "n1", 120, 90)],
        ["text", () => node("text", "n1", 160, 80)],
        ["frame", () => node("vectorFrame", "n1", 160, 120)],
        ["video", () => { stubVideoPlayer(); return node("webpage", "n1", 240, videoNodeHeight(240), { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }) }],
    ]
    for (const [kind, make] of kinds) {
        for (const scale of [1, 3]) {
            test(`${kind} at ${scale * 100}%`, () => {
                const r = selected(make(), scale)
                screenshot(`outline-${kind}-${scale * 100}`)
                // The sides below the middle: a selected Frame opens its
                // Contents panel over its top half at 100%, and above the
                // resize handle in the bottom-right corner.
                expectOutlineOutside(r, `${kind} at ${scale * 100}%`, 0.7)
                expect(isOutline(r.left - 4, r.top + (r.bottom - r.top) * 0.7), "3 px out is not outline").toBe(false)
            })
        }
    }
})
