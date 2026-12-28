// Rulers (Shift+R) and a Frame's guides on the board's round trip. A drag out
// of a ruler onto a Frame adds a guide, members snap to it, a drag moves it,
// and a drop on its ruler deletes it, one undo entry each. Guides show and
// snap only while the rulers do.

import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, getRect, pixelAt, inkBounds, pointerSequence, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import { RULER_SIZE } from "../src/node-graph/frame/FrameRulers"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { FrameGuide } from "../src/node-types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import { TooltipProvider } from "../src/tooltip"

// 400 x 300 at (100, 100); the viewport is at scale 1, so world is screen.
function frame(guides?: FrameGuide[], x = 100): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, ...(guides ? { guides } : {}) },
    }
}
const a = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
// Frame-local 30..90 x 40..100.
const P1: VectorPath = {
    id: "p1", anchors: [a(130, 140), a(190, 140), a(190, 200), a(130, 200)], closed: true,
    style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
}
// A vertical guide at Frame-local x 150: world x 250.
const G1: FrameGuide = { id: "g1", axis: "x", at: 150 }

interface Host { graph: Graph; undo: () => void }
interface View { viewport?: { x: number; y: number; scale: number }; topInset?: number; frameX?: number; pixelGrid?: boolean }
function Board({ initial, host, view }: { initial: Graph; host: { current: Host | null }; view: View }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions(initial)
    const [rulers, setRulers] = useState(false)
    const [pixelGrid, setPixelGrid] = useState(view.pixelGrid ?? false)
    host.current = { graph, undo }
    return (
        <TooltipProvider>
            <NodeGraphTestWrapper
                initialGraph={graph}
                actionLog={actionLog}
                onAction={(act: NodeGraphAction) => handleAction(act)}
                activeDesignTool="pointer"
                initialViewport={view.viewport ?? { x: 0, y: 0, scale: 1 }}
                topInset={view.topInset}
                rulersVisible={rulers}
                onToggleRulers={() => setRulers(v => !v)}
                pixelGridVisible={pixelGrid}
                onTogglePixelGrid={() => setPixelGrid(v => !v)}
            />
        </TooltipProvider>
    )
}

function mount(guides?: FrameGuide[], view: View = {}): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<Board initial={{ nodes: [frame(guides, view.frameX)], connections: [], annotations: { strokes: [], paths: [P1] } }} host={host} view={view} />)
    flushAll()
    return host
}

function shiftR() {
    magerie.injectKeyboardEvent("down", "R", "KeyR", magerie.Modifier.Shift)
    magerie.injectKeyboardEvent("up", "R", "KeyR", magerie.Modifier.Shift)
    advanceFrames(2)
    flushAll()
}

/** `midway` runs after half the moves, to see the gesture under way. */
function drag(x0: number, y0: number, x1: number, y1: number, midway?: () => void) {
    pointerSequence([{ type: "down", x: x0, y: y0 }])
    for (const f of [0.25, 0.5, 0.75, 1]) {
        pointerSequence([{ type: "move", x: x0 + (x1 - x0) * f, y: y0 + (y1 - y0) * f }])
        if (f === 0.5) midway?.()
    }
    pointerSequence([{ type: "up", x: x1, y: y1 }])
}

const guidesOf = (host: { current: Host | null }) =>
    ((host.current!.graph.nodes.find(n => n.id === "vf1")?.params ?? {}) as { guides?: FrameGuide[] }).guides ?? []
const shape = (gs: readonly FrameGuide[]) => gs.map(g => `${g.axis}${g.at}`)
const p1Left = (host: { current: Host | null }) =>
    Math.min(...(host.current!.graph.annotations?.paths ?? []).find(p => p.id === "p1")!.anchors.map(q => q.x))
const exists = (id: string) => !!magerie.findElementByTestId(id)

describe("frame rulers: Shift+R", () => {
    test("rulers start hidden; Shift+R shows both and hides them again", () => {
        mount()
        expect(exists("board-ruler-top") || exists("board-ruler-left")).toBe(false)
        shiftR()
        expect(exists("board-ruler-top") && exists("board-ruler-left")).toBe(true)
        expect(getRect("board-ruler-top").height).toBe(RULER_SIZE)
        expect(getRect("board-ruler-left").width).toBe(RULER_SIZE)
        shiftR()
        expect(exists("board-ruler-top") || exists("board-ruler-left")).toBe(false)
    })
})

describe("frame rulers: a guide out of a ruler", () => {
    test("out of the top ruler onto the Frame: a horizontal guide there, one undo entry", () => {
        const host = mount()
        shiftR()
        drag(300, RULER_SIZE / 2, 300, 250)
        expect(shape(guidesOf(host))).toEqual(["y150"])
        host.current!.undo(); flushAll()
        expect(guidesOf(host)).toEqual([])
    })

    test("out of the left ruler: a vertical guide", () => {
        const host = mount()
        shiftR()
        drag(RULER_SIZE / 2, 300, 230, 300)
        expect(shape(guidesOf(host))).toEqual(["x130"])
    })

    test("released off every Frame, it adds nothing", () => {
        const host = mount()
        shiftR()
        let pulled = false
        drag(300, RULER_SIZE / 2, 800, 600, () => { pulled = exists("board-ruler-preview") })
        expect(pulled).toBe(true)
        expect(exists("board-ruler-preview")).toBe(false)
        expect(guidesOf(host)).toEqual([])
    })
})

describe("frame rulers: a Frame's guides", () => {
    test("a guide draws across its Frame, only while the rulers show", () => {
        mount([G1])
        expect(exists("frame-guide-vf1-g1")).toBe(false)
        shiftR()
        const r = getRect("frame-guide-vf1-g1")
        expect(Math.abs(r.x + r.width / 2 - 250) <= 1).toBe(true)
        expect([r.y, r.height]).toEqual([100, 300])
        expect(r.width <= 2).toBe(true)
        shiftR()
        expect(exists("frame-guide-vf1-g1")).toBe(false)
    })

    test("a member dragged near a guide snaps onto it, and not while the rulers are hidden", () => {
        // 57 right puts p1's right edge at Frame-local 147, 3 short of the guide.
        const hidden = mount([G1])
        drag(160, 170, 217, 170)
        expect(p1Left(hidden)).toBe(187)
        const shown = mount([G1])
        shiftR()
        drag(160, 170, 217, 170)
        expect(p1Left(shown)).toBe(190)
    })

    test("a drag moves a guide, a drop on its ruler deletes it, one undo entry each", () => {
        const host = mount([G1])
        shiftR()
        drag(250, 300, 300, 300)
        expect(shape(guidesOf(host))).toEqual(["x200"])
        host.current!.undo(); flushAll()
        expect(shape(guidesOf(host))).toEqual(["x150"])
        drag(250, 300, RULER_SIZE / 2, 300)
        expect(guidesOf(host)).toEqual([])
        host.current!.undo(); flushAll()
        expect(shape(guidesOf(host))).toEqual(["x150"])
    })

    test("zoomed in, a guide moves by the board distance dragged", () => {
        // At 2x the guide is at screen 2 * (100 + 150) = 500.
        const host = mount([G1], { viewport: { x: 0, y: 0, scale: 2 } })
        shiftR()
        drag(500, 600, 600, 600)
        expect(shape(guidesOf(host))).toEqual(["x200"])
    })

    test("dropped on its ruler with the Frame under it, a guide is deleted", () => {
        // Panned 150 left: the Frame spans screen -50..350, the guide is at 100,
        // and the ruler covers Frame-local 50..70.
        const host = mount([G1], { viewport: { x: -150, y: 0, scale: 1 } })
        shiftR()
        let midX = 0
        drag(100, 300, RULER_SIZE / 2, 300, () => { const r = getRect("frame-guide-vf1-g1"); midX = r.x + r.width / 2 })
        // Halfway, the guide is under the pointer at 55.
        expect(Math.abs(midX - 55) <= 1).toBe(true)
        expect(guidesOf(host)).toEqual([])
    })

    test("under a titlebar inset, the top ruler sits below it and a pull lands where it is dropped", () => {
        const host = mount(undefined, { topInset: 40 })
        shiftR()
        expect(getRect("board-ruler-top").y).toBe(40)
        drag(300, 40 + RULER_SIZE / 2, 300, 250)
        expect(shape(guidesOf(host))).toEqual(["y150"])
    })
})

// The native RulerElement. At scale 1 labelled ticks are 100 apart with a
// minor tick every 20 along the inner edge; a label sits just after its tick.
const delta = (p: { x: number; y: number }, q: { x: number; y: number }) => {
    const a = pixelAt(p.x, p.y), b = pixelAt(q.x, q.y)
    return Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b))
}
const inked = (p: { x: number; y: number }, bg: { x: number; y: number }) => delta(p, bg) > 20
const at = (x: number, y: number) => ({ x, y })

describe("frame rulers: the native ruler", () => {
    test("ticks on the top ruler: a full one at each 100, a short one at each 20", () => {
        mount()
        shiftR()
        expect(inked(at(200, 3), at(250, 3))).toBe(true)
        expect(inked(at(240, RULER_SIZE - 3), at(250, RULER_SIZE - 3))).toBe(true)
        expect(inked(at(240, 3), at(250, 3))).toBe(false)
    })

    test("ticks down the left ruler, the same steps", () => {
        mount()
        shiftR()
        expect(inked(at(10, 200), at(10, 250))).toBe(true)
        expect(inked(at(RULER_SIZE - 3, 240), at(RULER_SIZE - 3, 250))).toBe(true)
        expect(inked(at(3, 240), at(3, 250))).toBe(false)
    })

    test("the ticks follow the viewport's pan and zoom", () => {
        // Panned 30 left: world 200 is at screen 170.
        mount(undefined, { viewport: { x: -30, y: 0, scale: 1 } })
        shiftR()
        expect(inked(at(170, 3), at(250, 3))).toBe(true)
        expect(inked(at(200, 3), at(250, 3))).toBe(false)
        // At 2x the labelled step is 50: world 150 is at screen 300.
        mount(undefined, { viewport: { x: 0, y: 0, scale: 2 } })
        shiftR()
        expect(inked(at(300, 3), at(350, 3))).toBe(true)
    })

    test("the corner stays empty: a label that would start under it is left out", () => {
        // Board -100 at screen 10 on each ruler: its label would start under
        // the corner square and run out past it.
        const ink = (x0: number, x1: number, y0: number, y1: number, bg: { x: number; y: number }) =>
            inkBounds({ x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }, { background: pixelAt(bg.x, bg.y), tolerance: 20 }) !== null
        mount(undefined, { viewport: { x: 110, y: 0, scale: 1 } })
        shiftR()
        // The label of board 0, at 113, proves labels draw here.
        expect(ink(113, 120, 3, 12, at(60, 8))).toBe(true)
        expect(ink(21, 34, 3, 12, at(60, 8))).toBe(false)
        mount(undefined, { viewport: { x: 0, y: 130, scale: 1 } })
        shiftR()
        // Up from board 0's tick at 130, its label.
        expect(ink(2, 13, 120, 127, at(8, 60))).toBe(true)
        expect(ink(2, 13, 21, 27, at(8, 60))).toBe(false)
    })

    test("a selected member: labels from its Frame's corner, and its extent lit", () => {
        // The Frame at x 130 holds p1 at Frame-local 0..60.
        mount(undefined, { frameX: 130 })
        shiftR()
        expect(inked(at(130, 3), at(150, 3))).toBe(false)
        pointerSequence([{ type: "down", x: 160, y: 170 }, { type: "up", x: 160, y: 170 }])
        // A labelled tick at the Frame's left edge, inside the band.
        expect(inked(at(130, 3), at(170, 3))).toBe(true)
        // Clear of the labels after the ticks at 230 and 330.
        expect(inked(at(170, 3), at(290, 3))).toBe(true)
        expect(inked(at(290, 3), at(310, 3))).toBe(false)
    })
})

// The pixel grid: a hairline at each Frame unit over a Frame, from 400% zoom.
function cmdQuote() {
    magerie.injectKeyboardEvent("down", "'", "Quote", primaryModifier())
    magerie.injectKeyboardEvent("up", "'", "Quote", primaryModifier())
    advanceFrames(2)
    flushAll()
}
// The Frame at (100, 100); at 4x its unit k is at screen 400 + 4k.
const ZOOM4 = { viewport: { x: 0, y: 0, scale: 4 }, frameX: 100 }

describe("frame rulers: the pixel grid", () => {
    test("Cmd+' toggles each Frame's grid, with the rulers hidden or shown", () => {
        mount(undefined, { pixelGrid: true })
        expect(exists("frame-pixel-grid-vf1")).toBe(true)
        cmdQuote()
        expect(exists("frame-pixel-grid-vf1")).toBe(false)
        shiftR()
        cmdQuote()
        expect(exists("frame-pixel-grid-vf1")).toBe(true)
        const r = getRect("frame-pixel-grid-vf1")
        expect([r.x, r.y, r.width, r.height]).toEqual([100, 100, 400, 300])
    })

    test("at 400% a line at each Frame unit, faint; none at 200%", () => {
        // The Frame's own body, clear of p1 (screen 520..760 by 560..800):
        // unit 100 is at 800, and row 850 falls between two lines.
        mount(undefined, { ...ZOOM4, pixelGrid: true })
        const line = delta(at(800, 850), at(802, 850))
        expect(line > 0 && line < 60).toBe(true)
        expect(delta(at(804, 850), at(806, 850)) > 0).toBe(true)
        // At 2x unit 150 is at 500, clear of p1 too.
        mount(undefined, { viewport: { x: 0, y: 0, scale: 2 }, frameX: 100, pixelGrid: true })
        expect(delta(at(500, 501), at(501, 501))).toBe(0)
    })

    test("with the grid off, no lines at 400%", () => {
        mount(undefined, ZOOM4)
        expect(delta(at(800, 850), at(802, 850))).toBe(0)
    })
})
