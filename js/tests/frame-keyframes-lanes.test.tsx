// Frame Keyframes: the two render lanes agree (field 2026-09-10).
//
// An idle playhead REWRITES member geometry (transformAnchors); play and
// scrub ride a native wrapper transform (the fast lane). The native
// transform origin is a fraction of the element's rect, so on the
// zero-size wrapper a pixel pivot was silently the wrapper's corner and
// every rotated / scaled member flew off during play while stepping frames
// looked right. Pinned by pixels: the same t through both lanes paints
// the same red.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, getElement, getText, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode, hideFrameContents } from "./node-graph-utils"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { FrameKeyframes } from "../src/node-types"

function frame(id: string, params: Record<string, unknown>): GraphNode {
    return { id, type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false, ...params } }
}
const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const D = A
const member: VectorPath = { id: "m1", anchors: [A(160, 160), A(200, 160), A(200, 180), A(160, 180)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }
/** Translate + non-uniform scale + rotation about a pivot off the frame corner. */
const TR: FrameKeyframes["tracks"] = { m1: {
    pivot: { x: 80, y: 70 },
    translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 1, v: { x: 60, y: 20 } }],
    scale: [{ t: 0, v: { x: 1, y: 1 }, ease: { kind: "linear" } }, { t: 1, v: { x: 2, y: 0.5 } }],
    rotation: [{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 1, v: 1.4 }],
    // A morph too: a morphing member must not get the transform twice
    // (rewrite + native) during play (field 2026-09-11, gatin's mouth).
    anchors: [{ t: 0, v: [], ease: { kind: "linear" } }, { t: 1, v: [D(0, 0), D(10, 0), D(10, 6), D(0, 6)] }],
} }
/** Red sample points on a 4 px grid over the frame. */
function redGrid(): string[] {
    magerie.forceRender()
    const out: string[] = []
    for (let y = 100; y < 400; y += 4) for (let x = 100; x < 500; x += 4) {
        const p = magerie.readPixel(x, y)
        if (p && p.r > 200 && p.g < 80 && p.b < 80) out.push(`${x},${y}`)
    }
    return out
}

describe("frame keyframes lanes - idle geometry vs live native transform", () => {
    test("the same t paints the same pixels through both lanes (pivot honoured natively)", () => {
        const log: NodeGraphAction[] = []
        const graph: Graph = { nodes: [frame("vf1", { animationMode: "keyframes", keyframes: { tracks: TR, fps: 10, playhead: 0.5 } })], connections: [], annotations: { strokes: [], paths: [member] } }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        hideFrameContents()
        const idle = redGrid()
        expect(idle.length > 20).toBe(true)
        // Liveness for the expected placement: centre = pivot + translate at
        // t=0.5 -> frame-local (110, 80) -> world (210, 180).
        magerie.forceRender()
        const centre = magerie.readPixel(210, 180)!
        expect(centre.r > 200 && centre.g < 80).toBe(true)
        // Scrub the ruler to f5 (t = 0.5) and HOLD: the live lane.
        expect(selectNode("vf1")).toBe(true); flushAll()
        click("vector-frame-tab-states-vf1"); flushAll()
        const r = getElement("frame-kf-ruler-vf1")!.getScreenRect()
        let x = r.x + 5
        for (; x < r.x + r.width; x += 1) {
            pointerSequence([{ type: "down", x, y: r.y + r.height / 2 }])
            if (getText("frame-kf-readout-vf1").startsWith("f5 ")) break
            pointerSequence([{ type: "up", x, y: r.y + r.height / 2 }])
        }
        expect(getText("frame-kf-readout-vf1").startsWith("f5 ")).toBe(true)
        const live = redGrid()
        pointerSequence([{ type: "up", x, y: r.y + r.height / 2 }])
        const a = new Set(idle), b = new Set(live)
        const diff = idle.filter(k => !b.has(k)).length + live.filter(k => !a.has(k)).length
        // A couple of edge samples may flip with anti-aliasing; a wrong pivot
        // moves the whole shape (59 vs 57 disjoint samples before the fix).
        expect(diff <= 4).toBe(true)
    })
})

describe("frame keyframes lanes - a clipping frame scales about the same pivot as the evaluator", () => {
    test("a 4x member lands where transformAnchors puts it, in both lanes (the clip inset is not a pivot offset)", () => {
        // Field 2026-09-11 (gatin's mouth, 7x from a 4 px base): the clip
        // branch rebased members against the INSET box while the override
        // pivot is frame-origin relative; (S - 1) * inset became an 8 px drift.
        const log: NodeGraphAction[] = []
        const small: VectorPath = { id: "m1", anchors: [A(200, 200), A(210, 200), A(210, 210), A(200, 210)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }
        const tracks: FrameKeyframes["tracks"] = { m1: { pivot: { x: 105, y: 105 }, scale: [{ t: 0, v: { x: 1, y: 1 }, ease: { kind: "linear" } }, { t: 1, v: { x: 4, y: 4 } }] } }
        const graph: Graph = { nodes: [frame("vf1", { clipContents: true, animationMode: "keyframes", keyframes: { tracks, fps: 10, playhead: 1 } })], connections: [], annotations: { strokes: [], paths: [small] } }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        hideFrameContents()
        magerie.forceRender()
        // Expected: 40 x 40 about (205, 205) world -> x 185..225, y 185..225.
        const redSpan = (y: number) => { let lo = -1, hi = -1; for (let x = 150; x < 260; x++) { const p = magerie.readPixel(x, y)!; if (p.r > 200 && p.g < 80) { if (lo < 0) lo = x; hi = x } } return [lo, hi] }
        const [lo, hi] = redSpan(205)
        expect(Math.abs(lo - 185) <= 2).toBe(true)
        expect(Math.abs(hi - 224) <= 2).toBe(true)
        // Same through the live lane (scrub to the last frame).
        expect(selectNode("vf1")).toBe(true); flushAll()
        click("vector-frame-tab-states-vf1"); flushAll()
        const r = getElement("frame-kf-ruler-vf1")!.getScreenRect()
        let x = r.x + r.width - 8
        for (; x > r.x; x -= 1) {
            pointerSequence([{ type: "down", x, y: r.y + r.height / 2 }])
            if (getText("frame-kf-readout-vf1").startsWith("f10 ")) break
            pointerSequence([{ type: "up", x, y: r.y + r.height / 2 }])
        }
        expect(getText("frame-kf-readout-vf1").startsWith("f10 ")).toBe(true)
        magerie.forceRender()
        const [lo2, hi2] = redSpan(205)
        pointerSequence([{ type: "up", x, y: r.y + r.height / 2 }])
        expect(Math.abs(lo2 - 185) <= 2).toBe(true)
        expect(Math.abs(hi2 - 224) <= 2).toBe(true)
    })
})
