// A Frame's outline (FrameChromeLayer): two reports, one layer.
//
// 1. "Drag moving a selected and newly created Frame node
//    will leave its orange outline behind during the drag. Only when I lift
//    the mouse will the outline snap to the right position." The outline
//    followed a drag only through frameDragOffsets, which the move handler
//    builds from the Frame's MEMBERS, so a new, empty Frame's outline stayed
//    at the committed rect. It rides the slot's own drag transform now.
// 2. #1014: at 800% a dark band one Frame unit wide sat inside the Frame's
//    edges. The outline was a world-unit border, which paints INSIDE the box,
//    so it grew with zoom and covered the art's edge. It is a screen-space
//    border now (borderScreenSpace): a hairline at any zoom, just outside.
import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, advanceFrames, getRect, pixelAt, assertGPUPixel, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode, selectNodes } from "./node-graph-utils"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { createMockContext } from "./test-helpers"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"

type RGB = { r: number; g: number; b: number }
const SELECTED: RGB = { r: 0xc0, g: 0x88, b: 0x20 }   // theme nodeSelected
const WHITE: RGB = { r: 255, g: 255, b: 255 }          // the Frames' fill
const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })

function frame(id: string, x: number, y: number, w: number, h: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: w, height: h, label: id,
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        params: { width: w, height: h, clipContents: false, backgroundColor: "#ffffff" },
    }
}

function square(id: string, frameId: string, x: number, y: number, size: number): VectorPath {
    // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
    return { id, anchors: [A(x, y), A(x + size, y), A(x + size, y + size), A(x, y + size)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId }
}

const near = (p: RGB | null, c: RGB, tol = 24) =>
    !!p && Math.abs(p.r - c.r) <= tol && Math.abs(p.g - c.g) <= tol && Math.abs(p.b - c.b) <= tol

function mountGraph(graph: Graph, viewport = { x: 0, y: 0, scale: 1 }) {
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={viewport} />)
    flushAll()
}

const sameXY = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5

describe("frame outline - it follows a live drag", () => {
    /** Press the name label and move, no lift. */
    function pressAndMove(id: string, dx: number, dy: number) {
        const b = getRect(`node-title-${id}`)
        const cx = b.x + b.width / 2
        const cy = b.y + b.height / 2
        pointerSequence([{ type: "down", x: cx, y: cy }, { type: "move", x: cx + dx, y: cy + dy }])
        return () => pointerSequence([{ type: "up", x: cx + dx, y: cy + dy }])
    }

    test("a new, empty Frame's outline moves with its body mid-drag, and lands with it", () => {
        mountGraph({ nodes: [frame("vf1", 100, 100, 300, 200)], connections: [], annotations: { strokes: [], paths: [] } })
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        const body0 = getRect("node-vf1")
        const midY = body0.y + body0.height / 2
        expect(sameXY(getRect("frame-chrome-vf1"), body0)).toBe(true)

        const lift = pressAndMove("vf1", 60, 40)
        const body = getRect("node-vf1")
        // Liveness: the body moved.
        expect(body.x).toBeGreaterThan(body0.x + 30)
        expect(body.y).toBeGreaterThan(body0.y + 20)
        expect(sameXY(getRect("frame-chrome-vf1"), body)).toBe(true)
        // On screen: the outline's colour is just outside the moved body's
        // left edge, and gone from where the edge was.
        expect(near(pixelAt(body.x - 1, midY + 40), SELECTED)).toBe(true)
        expect(near(pixelAt(body0.x - 1, midY), SELECTED)).toBe(false)

        lift()
        const landed = getRect("node-vf1")
        expect(landed.x).toBeGreaterThan(body0.x + 30)
        expect(sameXY(getRect("frame-chrome-vf1"), landed)).toBe(true)
    })

    test("a Frame with members: its outline moves once with the body, not twice", () => {
        mountGraph({
            nodes: [frame("vf1", 100, 100, 300, 200)], connections: [],
            annotations: { strokes: [], paths: [square("m1", "vf1", 110, 110, 30)] },
        })
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        const body0 = getRect("node-vf1")
        const lift = pressAndMove("vf1", 60, 40)
        const body = getRect("node-vf1")
        expect(body.x).toBeGreaterThan(body0.x + 30)
        expect(sameXY(getRect("frame-chrome-vf1"), body)).toBe(true)
        lift()
        expect(sameXY(getRect("frame-chrome-vf1"), getRect("node-vf1"))).toBe(true)
    })

    test("two selected Frames, one with members and one empty: both outlines follow", () => {
        mountGraph({
            nodes: [frame("vf1", 100, 100, 300, 200), frame("vf2", 100, 400, 300, 200)], connections: [],
            annotations: { strokes: [], paths: [square("m1", "vf1", 110, 110, 30)] },
        })
        expect(selectNodes(["vf1", "vf2"])).toBe(true)
        flushAll()
        const a0 = getRect("node-vf1")
        const b0 = getRect("node-vf2")
        const lift = pressAndMove("vf1", 60, 40)
        const a = getRect("node-vf1")
        const b = getRect("node-vf2")
        // Liveness: both bodies moved.
        expect(a.x).toBeGreaterThan(a0.x + 30)
        expect(b.x).toBeGreaterThan(b0.x + 30)
        expect(sameXY(getRect("frame-chrome-vf1"), a)).toBe(true)
        expect(sameXY(getRect("frame-chrome-vf2"), b)).toBe(true)
        lift()
    })
})

describe("frame outline - a hairline outside the Frame at any zoom (#1014)", () => {
    // A 40 x 30 Frame at (100, 100). At 800% it is 320 x 240 on screen, and a
    // one-unit border would be 8 px wide.
    const GRAPH: Graph = { nodes: [frame("vf1", 100, 100, 40, 30)], connections: [], annotations: { strokes: [], paths: [] } }

    /** One pixel per edge, at its middle: `inside` 2 px in, `outline` the first
     *  pixel out, `beyond` 4 px out. */
    function ring(where: "inside" | "outline" | "beyond") {
        const r = getRect("node-vf1")
        const R = r.x + r.width
        const B = r.y + r.height
        const mx = r.x + r.width / 2
        const my = r.y + r.height / 2
        const at = {
            inside: { left: r.x + 2, top: r.y + 2, right: R - 2, bottom: B - 2 },
            outline: { left: r.x - 1, top: r.y - 1, right: R + 0.5, bottom: B + 0.5 },
            beyond: { left: r.x - 4, top: r.y - 4, right: R + 4, bottom: B + 4 },
        }[where]
        return [pixelAt(at.left, my), pixelAt(mx, at.top), pixelAt(at.right, my), pixelAt(mx, at.bottom)]
    }

    test("unselected at 800%: the Frame's fill reaches all four edges, the outline sits outside", () => {
        mountGraph(GRAPH, { x: -500, y: -500, scale: 8 })
        // Liveness: the Frame is on screen at 8x.
        expect(Math.round(getRect("node-vf1").width)).toBe(320)
        for (const p of ring("inside")) expect(near(p, WHITE, 8)).toBe(true)
        // nodeBorder (26) against the board (38, a little less in the shadow).
        for (const p of ring("outline")) expect(p!.r).toBeLessThanOrEqual(31)
    })

    test("selected at 800%: the fill reaches all four edges, and the outline is 2 px, not 2 units", () => {
        mountGraph(GRAPH, { x: -500, y: -500, scale: 8 })
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        expect(Math.round(getRect("node-vf1").width)).toBe(320)
        for (const p of ring("inside")) expect(near(p, WHITE, 8)).toBe(true)
        for (const p of ring("outline")) expect(near(p, SELECTED)).toBe(true)
        // Only the glow's faint tint out there.
        for (const p of ring("beyond")) expect(near(p, SELECTED)).toBe(false)
    })

    test("a pinch to a high zoom keeps it a hairline, with no React render of the outline", () => {
        // Centred on the window, so the zoom keeps it on screen.
        mountGraph(GRAPH, { x: 550 - 120 * 2, y: 450 - 115 * 2, scale: 2 })
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        const w0 = getRect("node-vf1").width
        magerie.injectMagnifyOnElement("node-graph", 2)
        flushAll()
        advanceFrames(3)
        // Liveness: the board zoomed in at least 2x, and the Frame is still
        // whole on screen.
        const r = getRect("node-vf1")
        expect(r.width / w0).toBeGreaterThan(2)
        expect(r.x).toBeGreaterThan(8)
        expect(r.y).toBeGreaterThan(8)
        expect(r.x + r.width).toBeLessThan(1090)
        expect(r.y + r.height).toBeLessThan(890)
        for (const p of ring("inside")) expect(near(p, WHITE, 8)).toBe(true)
        for (const p of ring("outline")) expect(near(p, SELECTED)).toBe(true)
        for (const p of ring("beyond")) expect(near(p, SELECTED)).toBe(false)
    })
})

describeIf(isGPUAvailable(), "frame outline - the export raster has none (#1014)", () => {
    test("a Frame's raster is its fill out to every edge", async () => {
        const gpu = createGPUContext()!
        const result = await vectorFrameNode.execute(
            // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
            { width: 16, height: 12, backgroundColor: "#ffffff", clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [], _members: [] } as never,
            createMockContext({ gpu }),
        )
        const out = result[0].output
        if (out.type !== "image" || !out.handle.isGPU) throw new Error("the frame produced no GPU image")
        const tex = out.handle.textureId
        for (const [x, y] of [[0, 0], [0, 6], [15, 6], [8, 0], [8, 11], [15, 11]]) {
            assertGPUPixel(tex, x, y, { r: 255, g: 255, b: 255, a: 255 }, 2)
        }
        gpu.releaseTexture(tex)
    })
})
