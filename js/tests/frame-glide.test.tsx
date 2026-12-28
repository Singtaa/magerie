// The Frame glide and Hide UI (#848): Right / Left glide the camera to the
// next or previous Frame (every node on a board with no Frames) while nothing
// is selected, F with nothing selected frames everything with loose drawings,
// and Cmd+/ hides the board's chrome while editing carries on.
//
// Pinned here:
//   - the stop order (left to right, a stacked column top to bottom, hidden
//     nodes left out), where the camera is in it, and what F with nothing
//     selected takes in (the loose spine included);
//   - the glide: the length set, eased in and out, landing on F's fit, no
//     selection made or cleared, instant with Animate Transitions off, eased
//     after the board sat idle; the arrows stay out of a selection's way and
//     a text field's;
//   - the Glide settings: Slide never zooms out on the way, Cut lands at once,
//     Edge to Edge fills the whole window with the Frame, under the title
//     bar too;
//   - loose paths keep painting far from the board's origin;
//   - Hide UI: grid, unselected Frame outlines, title pills and the Action Bar
//     go; a click still selects and the selected outline still shows; a
//     focused text field keeps Cmd+/; on Windows, Ctrl+/ through the real
//     window procedure arrives named "/" and hides the UI.

import React, { useState } from "react"
import { View } from "magerie-react"
import type { KeyboardEvent } from "magerie-react"
import { describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, pressKey, clickAt, rightClickAt, elementExists, screenshot, wallSleep, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { getNodeGraphDebugState } from "./node-graph-utils"
import { glideStops, glideTarget, boardBounds, planViewTransition, easeInOutCubic, easeOutCubic, setViewTransitionClock } from "../src/node-graph"
import type { Graph, GraphCommandBridge, ContextMenuItem } from "../src/node-graph/types"
import type { GraphNode, VectorPath } from "../src/graph-model"
import { CMD, registerAppCommands, CommandRegistry, type AppCommandContext } from "../src/commands"
import { buildTriangleTimeline, CARD_W, CARD_H, CARD_Y, SPINE_Y, DIAGRAM } from "../src/fixtures/triangle-timeline"
import type { GlideStyle, GlideFit } from "../src/settings"
import { TITLEBAR_HEIGHT } from "../src/panels"
import { createEmptyActionBar } from "../src/action-bar"

const W = 1280
const H = 800

function frameNode(id: string, x: number, y: number, w: number, h: number, extra: Partial<GraphNode> = {}): GraphNode {
    return { id, type: "vectorFrame", x, y, width: w, height: h, label: id, inputs: [], outputs: [], ...extra }
}
function plainNode(id: string, x: number, y: number, extra: Partial<GraphNode> = {}): GraphNode {
    return { id, type: "noise", x, y, width: 160, height: 80, label: id, inputs: [], outputs: [], ...extra }
}

type Bounds = { minX: number; minY: number; maxX: number; maxY: number }

/** The view frameToBounds "fit" makes of a world rect: 50 units of padding
 *  (none for Glide Fit's Edge to Edge), no top inset in the harness. */
function fitOf(b: Bounds, padding = 50): { x: number; y: number; scale: number } {
    const scale = Math.min(W / (b.maxX - b.minX + 2 * padding), H / (b.maxY - b.minY + 2 * padding), 20)
    return { x: W / 2 - ((b.minX + b.maxX) / 2) * scale, y: H / 2 - ((b.minY + b.maxY) / 2) * scale, scale }
}

const close = (a: number, b: number, eps = 0.01) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b))
const timeline = () => { const { ids, ...graph } = buildTriangleTimeline(); return { ids, graph } }

describe("Frame glide: the stops", () => {
    test("a row goes left to right, a stacked column top to bottom; hidden Frames and other nodes are left out", () => {
        const nodes: GraphNode[] = [
            frameNode("c", 1400, 0, 500, 300),
            frameNode("a", 0, 0, 500, 300),
            // A caption over its picture: the same column, read top first.
            frameNode("b-picture", 700, 400, 500, 300),
            frameNode("b-caption", 760, -200, 380, 120),
            frameNode("hidden", 2000, 0, 300, 300, { hidden: true }),
            plainNode("noise", -500, 0),
        ]
        expect(glideStops(nodes).map(s => s.id)).toEqual(["a", "b-caption", "b-picture", "c"])
    })

    test("cards side by side that touch stay separate stops", () => {
        // Overlap of 40 on 560-wide cards is far under half: a row, not a column.
        const nodes = [frameNode("one", 0, 0, 560, 360), frameNode("two", 520, 400, 560, 360)]
        expect(glideStops(nodes).map(s => s.id)).toEqual(["one", "two"])
    })

    test("a board with no Frames glides through every node, in the same order", () => {
        const nodes = [plainNode("blur", 600, 0), plainNode("noise", 0, 200), plainNode("above", 20, -100), plainNode("gone", 300, 0, { hidden: true })]
        expect(glideStops(nodes).map(s => s.id)).toEqual(["above", "noise", "blur"])
    })

    test("the Triangle Timeline glides through its cards in year order, then the diagram", () => {
        const { ids, graph } = timeline()
        expect(ids.frames).toHaveLength(6)
        expect(glideStops(graph.nodes as unknown as GraphNode[]).map(s => s.id)).toEqual(ids.frames)
    })

    test("where the camera is: on a stop it steps on, between stops it takes the nearer side, at the ends nothing", () => {
        const stops = glideStops([frameNode("a", 0, 0, 500, 300), frameNode("b", 700, 0, 500, 300), frameNode("c", 1400, 0, 500, 300)])
        expect(glideTarget(stops, { x: 950, y: 150 }, 1)).toBe(2)       // on b
        expect(glideTarget(stops, { x: 950, y: 150 }, -1)).toBe(0)
        expect(glideTarget(stops, { x: 600, y: 150 }, 1)).toBe(1)       // between a and b
        expect(glideTarget(stops, { x: 600, y: 150 }, -1)).toBe(0)
        expect(glideTarget(stops, { x: -900, y: 900 }, 1)).toBe(0)      // left of everything
        expect(glideTarget(stops, { x: 1650, y: 150 }, 1)).toBe(null)   // on the last
        expect(glideTarget(stops, { x: 250, y: 150 }, -1)).toBe(null)   // on the first
        // A glide still on its way counts from where it is going.
        expect(glideTarget(stops, { x: 600, y: 150 }, 1, 1)).toBe(2)
        expect(glideTarget([], { x: 0, y: 0 }, 1)).toBe(null)
    })

    test("Frame All takes in every node and the loose spine with its arrowhead, not the Frames' own members", () => {
        const { graph } = timeline()
        const nodes = graph.nodes as unknown as GraphNode[]
        const paths = graph.annotations?.paths ?? []
        const b = boardBounds(nodes, { paths })!
        // The spine starts at x 0, left of every Frame (the first card is at 100).
        expect(b.minX <= -2).toBe(true)     // half its 4-unit stroke, or its head's reach
        expect(b.maxX).toBe(DIAGRAM.x + DIAGRAM.w)
        expect(b.minY).toBe(DIAGRAM.y)
        expect(b.maxY).toBe(DIAGRAM.y + DIAGRAM.h)
        expect(boardBounds(nodes, {})!.minX).toBe(100)
        // A Frame's member never widens it, however far it reaches.
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        const far: VectorPath = { id: "far", frameId: nodes[0].id, anchors: [{ x: -9000, y: 0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }, { x: -8000, y: 0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }], closed: false, style: { fill: "none", stroke: "#ffffff", strokeWidth: 2 } }
        expect(boardBounds(nodes, { paths: [...paths, far] })!.minX).toBe(b.minX)
        // Any node counts, not just Frames; a hidden one does not.
        expect(boardBounds([...nodes, plainNode("left", -2000, 0)], { paths })!.minX).toBe(-2000)
        expect(boardBounds([...nodes, plainNode("hid", -2000, 0, { hidden: true })], { paths })!.minX).toBe(b.minX)
        expect(boardBounds([], {})).toBe(null)
    })
})

describe("Frame glide: the move", () => {
    test("the length asked for, eased in and out, on F's path", () => {
        const from = { x: 0, y: 0, scale: 1 }
        const to = { x: -3000, y: -400, scale: 1.6 }
        const quick = planViewTransition(from, to, { width: W, height: H })!
        const paced = planViewTransition(from, to, { width: W, height: H }, undefined, { durationMs: 1000, ease: easeInOutCubic })!
        expect(paced.durationMs).toBe(1000)
        expect(quick.durationMs <= 450).toBe(true)
        expect(paced.sample(0)).toEqual(quick.sample(0))
        expect(paced.sample(1)).toEqual(quick.sample(1))
        // Eased in: a quarter of the way through, much less of the path is
        // covered than by F's ease-out.
        const travelled = (v: { x: number }) => (v.x - from.x) / (to.x - from.x)
        expect(travelled(paced.sample(0.25)) < travelled(quick.sample(0.25))).toBe(true)
        expect(easeInOutCubic(0.5)).toBe(0.5)
        expect(easeInOutCubic(0.25) < easeOutCubic(0.25)).toBe(true)
    })

    test("Slide goes straight: the same ends as Fly, no zoom out on the way, the zoom even between sizes", () => {
        const from = { x: 0, y: 0, scale: 1 }
        const across = { x: -3000, y: -400, scale: 1 }
        const linear = (t: number) => t
        const slide = planViewTransition(from, across, { width: W, height: H }, undefined, { durationMs: 1000, ease: linear, path: "straight" })!
        const fly = planViewTransition(from, across, { width: W, height: H }, undefined, { durationMs: 1000, ease: linear })!
        expect(slide.durationMs).toBe(1000)
        expect(slide.sample(0)).toEqual(fly.sample(0))
        expect(slide.sample(1)).toEqual(fly.sample(1))
        // Liveness: on the same move Fly zooms out half way.
        expect(fly.sample(0.5).scale < 0.9).toBe(true)
        for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
            const v = slide.sample(t)
            expect(close(v.scale, 1, 1e-6)).toBe(true)
            expect(close((v.x - from.x) / (across.x - from.x), t, 1e-6)).toBe(true)
            expect(close((v.y - from.y) / (across.y - from.y), t, 1e-6)).toBe(true)
        }
        // To a Frame twice the zoom: never below either end, even in log space.
        const closer = { x: -3000, y: -400, scale: 2 }
        const grow = planViewTransition(from, closer, { width: W, height: H }, undefined, { durationMs: 1000, ease: linear, path: "straight" })!
        for (const t of [0.1, 0.5, 0.9]) {
            const s = grow.sample(t).scale
            expect(s > 1 && s < 2).toBe(true)
            expect(close(Math.log(s), t * Math.log(2), 1e-6)).toBe(true)
        }
    })
})

describe("Frame glide: the commands", () => {
    test("Cmd+/ hides the UI anywhere; the glide has no command of its own and no mode is left behind", () => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        const hide = r.get(CMD.VIEW_HIDE_UI)!
        expect({ label: hide.label, shortcut: hide.shortcut, category: hide.category }).toEqual({ label: "Hide UI", shortcut: "Cmd+/", category: "View" })
        // Cmd+/ is its key (#848); nothing else in the app claims it.
        expect(r.getAll().filter(c => c.shortcut === "Cmd+/").map(c => c.type)).toEqual([CMD.VIEW_HIDE_UI])
        expect(hide.scope ?? "app").toBe("app")
        // Right / Left are the board's own keys; nothing else claims a paging key.
        const keys = r.getAll().map(c => c.shortcut)
        for (const k of ["PageDown", "PageUp", "Home", "Right", "Left", "Cmd+Shift+P"]) expect(keys).not.toContain(k)
        expect(r.get("view.present")).toBe(undefined)
        expect(r.get(CMD.TOOL_LASER)!.scope).toBe("board")
    })
})

// On the board

let clockMs = 0
function frame(ms = 16): void {
    clockMs += ms
    magerie.advanceTime(ms)
    magerie.forceRender()
    flushAll()
}
function frames(ms: number): void {
    for (let t = 0; t < ms; t += 16) frame(16)
}
/** Past a 1 s glide's end in 100 ms frames, then one more: where it lands is
 *  the same as at 60 Hz, in a sixth of the renders. The tests that look
 *  inside a glide (its length, a press during one) step it at 16 ms. */
function glideLand(): void {
    for (let t = 0; t < 1100; t += 100) frame(100)
    frame()
}

interface Board {
    bridge: () => GraphCommandBridge
    menus: ContextMenuItem[][]
}

function mountTimeline(opts: { view?: { x: number; y: number; scale: number }; glideSeconds?: number; glideStyle?: GlideStyle; glideFit?: GlideFit; animate?: boolean; chromeHidden?: boolean; topInset?: number; looseSwatch?: boolean; noLoose?: boolean; filledSlot?: boolean } = {}): Board {
    const { graph } = timeline()
    if (opts.noLoose) graph.annotations!.paths = graph.annotations!.paths!.filter(p => p.frameId)
    // A gradient square loose on the board far left of the cards: its ramp is
    // a SIZED image in the loose layer beside the lines, which have no rect.
    if (opts.looseSwatch) {
        const c = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
        const [x0, y0] = SWATCH
        graph.annotations!.paths!.push({
            id: "loose-swatch",
            anchors: [c(x0, y0), c(x0 + 300, y0), c(x0 + 300, y0 + 300), c(x0, y0 + 300)],
            closed: true,
            // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
            style: { fill: { kind: "linear", stops: [{ position: 0, color: "#ff0000" }, { position: 1, color: "#0000ff" }], angle: 0 }, stroke: "none", strokeWidth: 0 },
        })
    }
    let bridge: GraphCommandBridge | null = null
    const menus: ContextMenuItem[][] = []
    // A colour in slot 1, so the Action Bar shows on its own.
    const actionBar = createEmptyActionBar()
    if (opts.filledSlot) actionBar.slots[0] = { kind: "color", color: { r: 230, g: 80, b: 60 } }
    mountTestHarness(
        <NodeGraphTestWrapper
            initialGraph={graph as unknown as Graph}
            initialActionBar={opts.filledSlot ? actionBar : undefined}
            initialViewport={opts.view ?? { x: 0, y: -300, scale: 1 }}
            activeDesignTool="pointer"
            animateTransitions={opts.animate ?? true}
            glideSeconds={opts.glideSeconds}
            glideStyle={opts.glideStyle}
            glideFit={opts.glideFit}
            chromeHidden={opts.chromeHidden}
            topInset={opts.topInset}
            onOpenContextMenu={(items) => { menus.push(items) }}
            onBridgeReady={(b) => { bridge = b }}
        />,
    )
    magerie.flushLayout()
    frame()
    return { menus, bridge: () => { if (!bridge) throw new Error("bridge not ready"); return bridge } }
}

const view = (b: Board) => { const v = b.bridge().getViewport(); return { x: v.x, y: v.y, scale: v.scale } }
function expectView(b: Board, want: { x: number; y: number; scale: number }): void {
    const v = view(b)
    expect({ x: close(v.x, want.x), y: close(v.y, want.y), scale: close(v.scale, want.scale) }).toEqual({ x: true, y: true, scale: true })
}
/** Zoomed out, the view's centre at world x -500: left of the first card. */
const LEFT_OF_ALL = { x: W / 2 + 500 * 0.2, y: 0, scale: 0.2 }
const cardRect = (i: number): Bounds => ({ minX: 100 + i * 700, minY: CARD_Y, maxX: 100 + i * 700 + CARD_W, maxY: CARD_Y + CARD_H })
const diagramRect: Bounds = { minX: DIAGRAM.x, minY: DIAGRAM.y, maxX: DIAGRAM.x + DIAGRAM.w, maxY: DIAGRAM.y + DIAGRAM.h }
const sameRgb = (a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }) => a.r === b.r && a.g === b.g && a.b === b.b
/** The whole board as F frames it with nothing selected. */
function everything(): Bounds {
    const { graph } = timeline()
    return boardBounds(graph.nodes as unknown as GraphNode[], { paths: graph.annotations?.paths ?? [], texts: graph.annotations?.texts ?? [] })!
}
const RIGHT = () => pressKey("ArrowRight", "ArrowRight")
const LEFT = () => pressKey("ArrowLeft", "ArrowLeft")

/** The middle of the loose stem under card `i`, on screen. */
function stemOnScreen(b: Board, i: number): { x: number; y: number } {
    const v = view(b)
    return {
        x: Math.round((cardRect(i).minX + 80) * v.scale + v.x),
        y: Math.round(((CARD_Y + CARD_H + SPINE_Y) / 2) * v.scale + v.y),
    }
}

/** Whether the loose stem under card `i` paints, half way down: its grey
 *  (#8a8f98) within a few pixels of where the view puts it. */
function stemShows(b: Board, i: number): boolean {
    const { x: sx, y: sy } = stemOnScreen(b, i)
    magerie.forceRender()
    for (let dx = -4; dx <= 4; dx++) {
        const p = magerie.readPixel(sx + dx, sy)!
        if (Math.abs(p.r - 0x8a) < 24 && Math.abs(p.g - 0x8f) < 24 && Math.abs(p.b - 0x98) < 24) return true
    }
    return false
}

/** World top-left of the loose gradient square: far left of the cards. */
const SWATCH = [-2800, SPINE_Y - 150] as const

describe("Frame glide: on the board", () => {
    beforeEach(() => {
        clockMs = 0
        setViewTransitionClock(() => clockMs)
    })
    afterEach(() => setViewTransitionClock(null))

    test("→ steps on and ← back, each landing on F's fit; past the last it stays; nothing gets selected", () => {
        const b = mountTimeline({ view: LEFT_OF_ALL })
        const steps: Array<[() => boolean, Bounds]> = [[RIGHT, cardRect(0)], [RIGHT, cardRect(1)], [RIGHT, cardRect(2)], [LEFT, cardRect(1)], [LEFT, cardRect(0)]]
        for (const [press, rect] of steps) {
            press()
            glideLand()
            expectView(b, fitOf(rect))
        }
        for (let i = 0; i < 6; i++) { RIGHT(); glideLand() }
        expectView(b, fitOf(diagramRect))
        screenshot("glide-diagram")
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual([])
    })

    test("the loose stems and spine stay on far from the board's origin: gliding 1974 to 1977, and F on the 1977 card", () => {
        // A loose path lives in one layer at the world origin; the board's
        // viewport cull once judged the whole layer by a screen-sized box
        // there, so every loose line went dark a screen away.
        const b = mountTimeline({ view: LEFT_OF_ALL })
        for (let i = 0; i < 3; i++) { RIGHT(); glideLand() }
        expect(stemShows(b, 2)).toBe(true)                      // 1974
        RIGHT()
        glideLand()
        expectView(b, fitOf(cardRect(3)))
        screenshot("glide-1977")
        expect(stemShows(b, 3)).toBe(true)                      // 1977
        // Not the glide's doing: any view out there, F's included.
        b.bridge().frameBounds(cardRect(4), { animate: false })
        frame()
        expect(stemShows(b, 4)).toBe(true)                      // 1980
        // And a click out there still picks one.
        expect(elementExists("vector-selection-layer")).toBe(false)
        const s = stemOnScreen(b, 4)
        clickAt(s.x, s.y)
        frame()
        expect(elementExists("vector-selection-layer")).toBe(true)
    })

    test("away from every loose line the layer draws nothing: culled, not just kept on", () => {
        // An empty spot far from the board, the Frames off screen too.
        const far = { x: W / 2 - 60000, y: H / 2 + 40000, scale: 1 }
        // Each count is the board drawn in full, never its kept picture
        // (#1116: under MAGERIE_RETAIN_CHECK=eager the picture is kept sooner).
        const vertices = (opts: { noLoose?: boolean }) => {
            mountTimeline({ view: far, animate: false, ...opts })
            frame()
            magerie.invalidateRetainedLayers()
            magerie.forceRender()
            return magerie.getRenderStats()!.totalVertices
        }
        const without = vertices({ noLoose: true })
        expect(vertices({})).toBe(without)
        // Liveness: in view, the loose lines do add vertices.
        const at1977 = (opts: { noLoose?: boolean }) => {
            const b = mountTimeline({ animate: false, ...opts })
            b.bridge().frameBounds(cardRect(3), { animate: false })
            frame()
            magerie.invalidateRetainedLayers()
            magerie.forceRender()
            return magerie.getRenderStats()!.totalVertices
        }
        expect(at1977({}) > at1977({ noLoose: true })).toBe(true)
    })

    test("with a gradient shape loose on the board far away, the lines still paint where it is off screen", () => {
        const b = mountTimeline({ view: LEFT_OF_ALL, looseSwatch: true })
        const [x0, y0] = SWATCH
        // Liveness: the ramp paints where it is in view, red at its left end.
        b.bridge().frameBounds({ minX: x0, minY: y0, maxX: x0 + 300, maxY: y0 + 300 }, { animate: false })
        frame()
        const v = view(b)
        magerie.forceRender()
        const p = magerie.readPixel(Math.round((x0 + 30) * v.scale + v.x), Math.round((y0 + 150) * v.scale + v.y))!
        expect(p.r > 150 && p.b < 120 ? "red" : `rgb(${p.r},${p.g},${p.b})`).toBe("red")
        b.bridge().frameBounds(cardRect(3), { animate: false })
        frame()
        expect(stemShows(b, 3)).toBe(true)
    })

    test("F with nothing selected frames the loose spine too, at 100% and then fitted; from either → starts at the first card and ← stays", () => {
        const b = mountTimeline({ view: LEFT_OF_ALL, animate: false })
        const all = everything()
        const centred = { x: W / 2 - (all.minX + all.maxX) / 2, y: H / 2 - (all.minY + all.maxY) / 2, scale: 1 }
        b.bridge().zoomToFit()
        frame()
        expectView(b, centred)
        LEFT()
        frame()
        expectView(b, centred)
        b.bridge().zoomToFit()
        frame()
        expectView(b, fitOf(all))
        screenshot("glide-overview")
        LEFT()
        frame()
        expectView(b, fitOf(all))
        RIGHT()
        frame()
        expectView(b, fitOf(cardRect(0)))
    })

    test("the board menu's Frame All is F with nothing selected: everything, the loose spine included", () => {
        const b = mountTimeline({ view: LEFT_OF_ALL, animate: false })
        // Empty board: the view's centre is left of the first card.
        rightClickAt(W / 2, H / 2)
        frame()
        const item = b.menus[b.menus.length - 1]?.find(i => "id" in i && i.id === "frame-all") as { label: string; shortcut?: string; onSelect: () => void } | undefined
        expect(item ? { label: item.label, shortcut: item.shortcut } : null).toEqual({ label: "Frame All", shortcut: "F" })
        const all = everything()
        item!.onSelect()
        frame()
        expectView(b, { x: W / 2 - (all.minX + all.maxX) / 2, y: H / 2 - (all.minY + all.maxY) / 2, scale: 1 })
        item!.onSelect()
        frame()
        expectView(b, fitOf(all))
    })

    test("the glide takes the length set: still moving half way, landed at the end", () => {
        const b = mountTimeline({ view: LEFT_OF_ALL, glideSeconds: 2 })
        const start = view(b)
        RIGHT()
        frames(1000)
        const mid = view(b)
        const target = fitOf(cardRect(0))
        expect(close(mid.scale, start.scale)).toBe(false)
        expect(close(mid.scale, target.scale)).toBe(false)
        frames(1100)
        expectView(b, target)
    })

    test("a quick second press counts from where the first glide is going", () => {
        const b = mountTimeline({ view: LEFT_OF_ALL })
        RIGHT()
        frames(300)
        RIGHT()
        frames(1100)
        expectView(b, fitOf(cardRect(1)))
    })

    test("with Animate Transitions off the glide lands at once", () => {
        const b = mountTimeline({ view: LEFT_OF_ALL, animate: false })
        RIGHT()
        frame()
        expectView(b, fitOf(cardRect(0)))
    })

    test("Glide: Slide keeps the zoom across the row of same-size cards and lands where Fly does", () => {
        const lowest = (style?: GlideStyle) => {
            const b = mountTimeline({ view: fitOf(cardRect(0)), glideStyle: style })
            let min = Infinity
            RIGHT()
            for (let t = 0; t < 1100; t += 16) { frame(16); min = Math.min(min, view(b).scale) }
            expectView(b, fitOf(cardRect(1)))
            return min
        }
        const scale = fitOf(cardRect(0)).scale
        // Liveness: Fly, the default, zooms out between the cards.
        expect(lowest() < scale * 0.95).toBe(true)
        expect(close(lowest("slide"), scale, 1e-3)).toBe(true)
    })

    test("Glide: Cut lands at once with Animate Transitions on", () => {
        const b = mountTimeline({ view: LEFT_OF_ALL, glideStyle: "cut" })
        RIGHT()
        frame()
        expectView(b, fitOf(cardRect(0)))
        // And steps on from there, as a glide does.
        RIGHT()
        frame()
        expectView(b, fitOf(cardRect(1)))
    })

    test("Glide Fit: Edge to Edge fills the whole window with the Frame, under the title bar too; Margin leaves board around it", () => {
        // The card's top and bottom middle are its bare fill; the board shows
        // beside it, as the card is wider than the window's shape.
        // D2D lands the fill one level off in blue; one level per
        // channel, as other pixel pins allow.
        const FILL = { r: 0x1b, g: 0x1d, b: 0x22, a: 255 }
        const offFill = (p: { r: number; g: number; b: number; a: number }) =>
            Math.max(Math.abs(p.r - FILL.r), Math.abs(p.g - FILL.g), Math.abs(p.b - FILL.b), Math.abs(p.a - FILL.a))
        const row = (y: number) => magerie.readPixel(W / 2, y)!
        const board = () => magerie.readPixel(4, H / 2)!
        const meetsTopAndBottom = (b: Board) => {
            const v = view(b)
            expect(close(v.y + CARD_Y * v.scale, 0, 1e-3)).toBe(true)
            expect(close(v.y + (CARD_Y + CARD_H) * v.scale, H, 1e-3)).toBe(true)
        }

        const m = mountTimeline({ view: LEFT_OF_ALL, chromeHidden: true })
        RIGHT()
        glideLand()
        expectView(m, fitOf(cardRect(0)))
        magerie.forceRender()
        expect(sameRgb(row(0), board())).toBe(true)

        // UI hidden: the window's top and bottom rows are the card's.
        const b = mountTimeline({ view: LEFT_OF_ALL, glideFit: "edge", chromeHidden: true })
        RIGHT()
        glideLand()
        expectView(b, fitOf(cardRect(0), 0))
        meetsTopAndBottom(b)
        magerie.forceRender()
        screenshot("glide-edge-to-edge")
        expect(offFill(row(0))).toBeLessThanOrEqual(1)
        expect(offFill(row(H - 1))).toBeLessThanOrEqual(1)
        expect(sameRgb(row(0), board())).toBe(false)

        // UI showing: the board runs under the title bar to the window's top,
        // and so does the Frame. The unselected outline shows
        // with the UI and takes the first rows, so the band's middle is read.
        const s = mountTimeline({ view: LEFT_OF_ALL, glideFit: "edge", topInset: TITLEBAR_HEIGHT })
        RIGHT()
        glideLand()
        expectView(s, fitOf(cardRect(0), 0))
        meetsTopAndBottom(s)
        magerie.forceRender()
        screenshot("glide-edge-to-edge-ui")
        expect(offFill(row(TITLEBAR_HEIGHT / 2))).toBeLessThanOrEqual(1)
        expect(offFill(row(H - TITLEBAR_HEIGHT / 2))).toBeLessThanOrEqual(1)
    })

    test("it starts from the Frame in view", () => {
        const c = cardRect(2)
        const b = mountTimeline({ view: { x: W / 2 - (c.minX + c.maxX) / 2, y: H / 2 - (c.minY + c.maxY) / 2, scale: 1 } })
        RIGHT()
        glideLand()
        expectView(b, fitOf(cardRect(3)))
    })

    test("with something selected the arrows stay out of it; deselect and they glide", () => {
        const b = mountTimeline()
        const frameId = timeline().ids.frames[0]
        // The first card's empty middle, on screen at scale 1, view (0, -300).
        clickAt(380, 470)
        frame()
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual([frameId])
        const before = view(b)
        RIGHT()
        glideLand()
        expectView(b, before)
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual([frameId])
        // Liveness: empty board deselects, and the same key glides.
        clickAt(720, 700)
        frame()
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual([])
        RIGHT()
        glideLand()
        expectView(b, fitOf(cardRect(1)))
    })

    test("a text field on the board keeps its arrows: → in the Omni search glides nothing", () => {
        const b = mountTimeline()
        magerie.setFocusByTestId("node-graph")
        pressKey("Tab", "Tab")
        frame()
        expect(elementExists("omni-menu")).toBe(true)
        const before = view(b)
        RIGHT()
        glideLand()
        expectView(b, before)
        expect(elementExists("omni-menu")).toBe(true)
        // Liveness: closed, the board has the key again.
        pressKey("Escape", "Escape")
        frame()
        expect(elementExists("omni-menu")).toBe(false)
        magerie.setFocusByTestId("node-graph")
        RIGHT()
        glideLand()
        expectView(b, fitOf(cardRect(1)))
    })
})

const osQueue = typeof magerie !== "undefined" && typeof magerie._postToOSMainQueueForTests === "function"
const realSetTimeout = globalThis.setTimeout
function busy(ms: number): void {
    const end = Date.now() + ms
    while (Date.now() < end) { /* no pass runs while this does */ }
}

describeIf(osQueue, "Frame glide: after the board sits idle", () => {
    // A person pauses between presses while talking. The press after a pause
    // is handled outside any pass (the OS main queue), the path where a stale
    // frame clock once landed an ease on its second frame.
    test("an arrow pressed after 5 s with no pass glides through its frames instead of jumping", async () => {
        const b = mountTimeline({ view: LEFT_OF_ALL })
        magerie.setFocusByTestId("node-graph")
        const str = () => { const v = view(b); return `${v.x},${v.y},${v.scale}` }
        const from = str()
        const seen: string[] = []
        let sampling = true
        const sample = () => {
            const v = str()
            if (seen[seen.length - 1] !== v) seen.push(v)
            if (sampling) requestAnimationFrame(sample)
        }
        let ran = false
        const posted = magerie._postToOSMainQueueForTests(() => {
            busy(5000)
            magerie.injectKey("ArrowRight", "ArrowRight")
            requestAnimationFrame(sample)
            ran = true
        })
        expect(posted).toBe(true)
        // The pause, then the glide until the view holds still off where it
        // was: polled, not a fixed 6.8 s (the budget is that and 3 s more).
        const deadline = Date.now() + 5000 + 1000 + 800 + 3000
        while (!ran && Date.now() < deadline) await wallSleep(50)
        let last = str()
        let stillSince = Date.now()
        while (Date.now() < deadline) {
            await wallSleep(50)
            const v = str()
            if (v !== last) { last = v; stillSince = Date.now() } else if (v !== from && Date.now() - stillSince >= 300) break
        }
        expect(ran).toBe(true)
        sampling = false
        await wallSleep(50)
        flushAll()
        const landed = str()
        expect(landed === from ? "the view did not move" : "moved").toBe("moved")
        expectView(b, fitOf(cardRect(0)))
        const between = seen.filter(v => v !== from && v !== landed).length
        expect(between >= 10 ? "eased" : `${between} views between start and end (${seen.length} distinct)`).toBe("eased")
    })
})

/** A board whose Hide UI the menu can flip, as the app's is. */
function HideUIBoard({ onMenu }: { onMenu: (items: ContextMenuItem[]) => void }) {
    const [hidden, setHidden] = useState(false)
    const { graph } = timeline()
    return (
        <NodeGraphTestWrapper
            initialGraph={graph as unknown as Graph}
            initialViewport={{ x: 0, y: -300, scale: 1 }}
            activeDesignTool="pointer"
            chromeHidden={hidden}
            onToggleChromeHidden={() => setHidden(h => !h)}
            onOpenContextMenu={onMenu}
        />
    )
}

describe("Hide UI: on the board", () => {
    test("the grid, Frame outlines, title pills and the Action Bar go; the menu brings them back", () => {
        const menus: ContextMenuItem[][] = []
        mountTestHarness(<HideUIBoard onMenu={(items) => { menus.push(items) }} />)
        magerie.flushLayout()
        frame()
        const frameId = timeline().ids.frames[0]
        // Screen points at scale 1, view (0, -300): the first card spans
        // x 100..660, y 160..520, its pill sits under its middle, and the gap
        // between the first two cards (x 660..800) is empty board.
        const pillShows = () => { magerie.forceRender(); return !sameRgb(magerie.readPixel(350, 540)!, magerie.readPixel(350, 580)!) }
        const gridShows = () => { magerie.forceRender(); const row = Array.from({ length: 60 }, (_, i) => magerie.readPixel(700 + i, 580)!); return row.some(p => !sameRgb(p, row[0])) }
        expect({ pill: pillShows(), grid: gridShows(), outline: elementExists(`frame-chrome-${frameId}`) }).toEqual({ pill: true, grid: true, outline: true })
        screenshot("hide-ui-before")

        rightClickAt(720, 700)
        const hide = menus[0].find(i => "id" in i && i.id === "hide-ui") as { label: string; shortcut?: string; onSelect: () => void }
        expect({ label: hide.label, shortcut: hide.shortcut }).toEqual({ label: "Hide UI", shortcut: "Cmd+/" })
        hide.onSelect()
        frame()
        expect({ pill: pillShows(), grid: gridShows(), outline: elementExists(`frame-chrome-${frameId}`) }).toEqual({ pill: false, grid: false, outline: false })
        screenshot("hide-ui-hidden")

        rightClickAt(720, 700)
        const show = menus[1].find(i => "id" in i && i.id === "hide-ui") as { label: string; onSelect: () => void }
        expect(show.label).toBe("Show UI")
        show.onSelect()
        frame()
        expect({ pill: pillShows(), grid: gridShows(), outline: elementExists(`frame-chrome-${frameId}`) }).toEqual({ pill: true, grid: true, outline: true })

        // Cmd+/ does the same, both ways.
        expect(pressKey("/", "Slash", primaryModifier())).toBe(true)
        frame()
        expect({ grid: gridShows(), outline: elementExists(`frame-chrome-${frameId}`) }).toEqual({ grid: false, outline: false })
        expect(pressKey("/", "Slash", primaryModifier())).toBe(true)
        frame()
        expect({ grid: gridShows(), outline: elementExists(`frame-chrome-${frameId}`) }).toEqual({ grid: true, outline: true })
    })

    test("a focused text field keeps Cmd+/: in the Omni search the UI stays", () => {
        mountTestHarness(<HideUIBoard onMenu={() => {}} />)
        magerie.flushLayout()
        frame()
        const frameId = timeline().ids.frames[0]
        magerie.setFocusByTestId("node-graph")
        pressKey("Tab", "Tab")
        frame()
        expect(elementExists("omni-menu")).toBe(true)
        pressKey("/", "Slash", primaryModifier())
        frame()
        expect(elementExists(`frame-chrome-${frameId}`)).toBe(true)
        expect(elementExists("omni-menu")).toBe(true)
        // Liveness: closed, the same key hides the UI.
        pressKey("Escape", "Escape")
        frame()
        expect(elementExists("omni-menu")).toBe(false)
        magerie.setFocusByTestId("node-graph")
        expect(pressKey("/", "Slash", primaryModifier())).toBe(true)
        frame()
        expect(elementExists(`frame-chrome-${frameId}`)).toBe(false)
    })

    test("editing carries on: a click selects, the selected outline shows, the Action Bar stays away", () => {
        // Liveness: on the board as it is, a filled slot shows the Action Bar.
        mountTimeline({ filledSlot: true })
        clickAt(380, 470)
        frame()
        expect(elementExists("action-bar-container")).toBe(true)

        mountTimeline({ chromeHidden: true, filledSlot: true })
        const frameId = timeline().ids.frames[0]
        expect(elementExists(`frame-chrome-${frameId}`)).toBe(false)
        clickAt(380, 470)
        frame()
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual([frameId])
        expect(elementExists(`frame-chrome-${frameId}`)).toBe(true)
        expect(elementExists("action-bar-container")).toBe(false)
        screenshot("hide-ui-selected")
    })
})

// Windows: Ctrl+/ through the real window procedure
//
// pressKey hands the app a ready-made key event. On Windows, a Ctrl chord's
// key is named by WinMain's VirtualKeyToKeyString, which had no name for a
// punctuation key: Ctrl+/ arrived as "Unidentified" and matched nothing, so
// Hide UI's key never worked there (#848). The Windows box's layout is U.S.
// The Mac's native-message sender refuses the Win32 probe (message 0), so this suite skips there.

const canSendNative = typeof magerie !== "undefined" && magerie._sendNativeMessageForTests?.(0, 0, 0) === true
const WM_KEYDOWN = 0x0100
const WM_KEYUP = 0x0101
const VK_CONTROL = 0x11
const VK_OEM_2 = 0xBF   // "/" on a U.S. layout
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_INPUT_RESET = 0
const TEST_KEY_STATE = 5
const TEST_KEY_SYNC_AFTER_PIN = 30

function sendNative(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}
/** Ctrl held in this thread's key state (GetKeyState reads it), the key
 *  down and up through WindowProc, Ctrl released. */
function ctrlChord(vk: number): void {
    sendNative(WM_MAGERIE_TEST_INPUT, TEST_KEY_STATE, VK_CONTROL | (1 << 8))
    sendNative(WM_KEYDOWN, vk, 1)
    sendNative(WM_KEYUP, vk, 0xC0000001)
    sendNative(WM_MAGERIE_TEST_INPUT, TEST_KEY_STATE, VK_CONTROL)
}

describeIf(canSendNative, "Hide UI: Ctrl+/ through the Windows window procedure", () => {
    afterEach(() => { magerie._sendNativeMessageForTests(WM_MAGERIE_TEST_INPUT, TEST_INPUT_RESET, 0) })

    test("Ctrl+/ hides the UI and brings it back; in the Omni search it stays", () => {
        mountTestHarness(<HideUIBoard onMenu={() => {}} />)
        magerie.flushLayout()
        frame()
        const frameId = timeline().ids.frames[0]
        magerie.setFocusByTestId("node-graph")
        expect(elementExists(`frame-chrome-${frameId}`)).toBe(true)
        ctrlChord(VK_OEM_2)
        frame()
        expect(elementExists(`frame-chrome-${frameId}`)).toBe(false)
        ctrlChord(VK_OEM_2)
        frame()
        expect(elementExists(`frame-chrome-${frameId}`)).toBe(true)

        // A focused text field keeps the key.
        pressKey("Tab", "Tab")
        frame()
        expect(elementExists("omni-menu")).toBe(true)
        ctrlChord(VK_OEM_2)
        frame()
        expect(elementExists(`frame-chrome-${frameId}`)).toBe(true)
    })

    // Someone at the box presses or releases Ctrl in another app while the
    // chord is sent: Windows syncs that into this thread's key state at its next
    // GetKeyState, after the sender pinned the test's Ctrl. A full on 17 Nov
    // went red here so (the hook read Ctrl up at the first Ctrl+/).
    test("Ctrl+/ hides the UI while Ctrl moves on the real keyboard", () => {
        mountTestHarness(<HideUIBoard onMenu={() => {}} />)
        magerie.flushLayout()
        frame()
        const frameId = timeline().ids.frames[0]
        magerie.setFocusByTestId("node-graph")
        sendNative(WM_MAGERIE_TEST_INPUT, TEST_KEY_STATE, VK_CONTROL | (1 << 8))
        sendNative(WM_MAGERIE_TEST_INPUT, TEST_KEY_SYNC_AFTER_PIN, VK_CONTROL)
        sendNative(WM_KEYDOWN, VK_OEM_2, 1)
        sendNative(WM_KEYUP, VK_OEM_2, 0xC0000001)
        sendNative(WM_MAGERIE_TEST_INPUT, TEST_KEY_STATE, VK_CONTROL)
        frame()
        expect(elementExists(`frame-chrome-${frameId}`)).toBe(false)
    })

    // Every punctuation key, not only "/": Ctrl+\ was the old Hide UI key and
    // came through as "Unidentified" too. Named by the U.S. layout's
    // unshifted character, as the Mac and a browser name them.
    test("Ctrl with each punctuation key arrives named by the layout's character", () => {
        const keys: string[] = []
        mountTestHarness(
            <View testID="punct-key-log" focusable={true} style={{ flex: 1 }}
                onKeyDown={(e: KeyboardEvent) => { if (e.ctrlKey) keys.push(e.key) }} />,
        )
        magerie.setFocusByTestId("punct-key-log")
        frame()
        const US: Array<[number, string]> = [
            [0xBA, ";"],   // VK_OEM_1
            [0xBB, "="],   // VK_OEM_PLUS
            [0xBC, ","],   // VK_OEM_COMMA
            [0xBD, "-"],   // VK_OEM_MINUS
            [0xBE, "."],   // VK_OEM_PERIOD
            [0xBF, "/"],   // VK_OEM_2
            [0xC0, "`"],   // VK_OEM_3
            [0xDB, "["],   // VK_OEM_4
            [0xDC, "\\"],  // VK_OEM_5
            [0xDD, "]"],   // VK_OEM_6
            [0xDE, "'"],   // VK_OEM_7
        ]
        for (const [vk] of US) ctrlChord(vk)
        expect(keys).toEqual(US.map(([, key]) => key))
    })
}, { platformGated: magerie.platform !== "windows" })
