// Trim path (Frame Keyframes v2, #635): the geometry cut, the evaluator's
// trim channel, the raster cutting the same arc, the panel's Trim card
// writing a key through THE RULE, and Lottie `tm` in / out.

import React from "react"
import { describe, describeIf, test, beforeEach, expect, mountTestHarness, flushAll, click, drag, expectElement, assertGPUPixel, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode } from "./node-graph-utils"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { createMockContext } from "./test-helpers"
import { trimVectorPath, isIdentityTrim } from "../src/vector"
import { evaluateTracks } from "../src/pipeline-core"
import { importLottie, exportLottie } from "../src/lottie"
import type { LottieAnimation, LottieExportMember } from "../src/lottie"
import type { VectorAnchor } from "../src/graph-model"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { FrameKeyframes, MemberKeyTracks } from "../src/node-types"
import type { NodeGraphAction } from "../src/node-graph/types"

const A = (x: number, y: number, inDx = 0, inDy = 0, outDx = 0, outDy = 0): VectorAnchor => ({ x, y, inDx, inDy, outDx, outDy })
function near(a: number, b: number, eps = 0.5) {
    expect(Math.abs(a - b) < eps).toBe(true)
}
const SQUARE = [A(0, 0), A(100, 0), A(100, 100), A(0, 100)]   // perimeter 400, clockwise from the top-left

describe("trim path - geometry", () => {
    test("identity returns the input; a half window on a line ends half-way", () => {
        const line = [A(0, 0), A(100, 0)]
        expect(isIdentityTrim({ start: 0, end: 1, offset: 0.3 })).toBe(true)
        expect(trimVectorPath(line, false, { start: 0, end: 1, offset: 0 }).anchors).toBe(line)
        const half = trimVectorPath(line, false, { start: 0, end: 0.5, offset: 0 })
        expect(half.closed).toBe(false)
        expect(half.anchors.length).toBe(2)
        near(half.anchors[0].x, 0)
        near(half.anchors[1].x, 50)
        // Offset shifts the window along the line.
        const shifted = trimVectorPath(line, false, { start: 0, end: 0.5, offset: 0.25 })
        near(shifted.anchors[0].x, 25)
        near(shifted.anchors[1].x, 75)
    })

    test("a quarter of a closed square is one side; a window across the seam stays one piece", () => {
        const side = trimVectorPath(SQUARE, true, { start: 0, end: 0.25, offset: 0 })
        expect(side.closed).toBe(false)
        expect(side.anchors.length).toBe(2)
        near(side.anchors[0].x, 0); near(side.anchors[0].y, 0)
        near(side.anchors[1].x, 100); near(side.anchors[1].y, 0)
        // [0.9, 1.15] wraps: from (0,40) up the left side, across the top to (60,0).
        const wrap = trimVectorPath(SQUARE, true, { start: 0, end: 0.25, offset: 0.9 })
        expect(wrap.anchors.some(a => a.newSubpath)).toBe(false)
        near(wrap.anchors[0].x, 0); near(wrap.anchors[0].y, 40)
        const last = wrap.anchors[wrap.anchors.length - 1]
        near(last.x, 60); near(last.y, 0)
        // An OPEN path with the same window splits in two pieces.
        const open = trimVectorPath([...SQUARE, A(0, 0)], false, { start: 0, end: 0.25, offset: 0.9 })
        expect(open.anchors.filter(a => a.newSubpath).length).toBe(1)
        // An empty window draws nothing.
        expect(trimVectorPath(SQUARE, true, { start: 0.5, end: 0.5, offset: 0 }).anchors.length).toBe(0)
    })

    test("a cubic is cut by arc length (quarter circle ends on the axis)", () => {
        const K = 0.5522847498, r = 50
        const circle = [
            A(r, 0, 0, -r * K, 0, r * K), A(0, r, r * K, 0, -r * K, 0), A(-r, 0, 0, r * K, 0, -r * K), A(0, -r, -r * K, 0, r * K, 0),
        ]
        const q = trimVectorPath(circle, true, { start: 0, end: 0.25, offset: 0 })
        const last = q.anchors[q.anchors.length - 1]
        near(last.x, 0, 1); near(last.y, r, 1)
        const eighth = trimVectorPath(circle, true, { start: 0, end: 0.125, offset: 0 })
        const e = eighth.anchors[eighth.anchors.length - 1]
        near(Math.hypot(e.x, e.y), r, 1)
        near(Math.atan2(e.y, e.x), Math.PI / 4, 0.02)
    })
})

describe("trim path - evaluator + tracks", () => {
    test("the trim channel lerps and only appears when keyed", () => {
        const tracks: Record<string, MemberKeyTracks> = { a: { trim: [{ t: 0, v: { start: 0, end: 0, offset: 0 }, ease: { kind: "linear" } }, { t: 1, v: { start: 0, end: 1, offset: 0 } }] } }
        const r = evaluateTracks({ keyframes: { tracks }, t: 0.5, elementIds: ["a", "b"] })
        near(r.get("a")!.trim!.end, 0.5, 1e-6)
        expect(r.get("b")!.trim).toBe(undefined)
    })
})

describeIf(isGPUAvailable(), "trim path - raster cuts the same arc", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })
    const BLUE = { r: 0, g: 0, b: 255, a: 255 }
    const CLEAR = { r: 0, g: 0, b: 0, a: 0 }
    const member = { id: "m1", anchors: [A(16, 16), A(48, 16), A(48, 48), A(16, 48)], closed: true, pivot: { x: 32, y: 32 }, style: { fill: "none", stroke: "#0000ff", strokeWidth: 4 } }

    test("a quarter window draws only the top side", async () => {
        const keyframes: FrameKeyframes = { tracks: { m1: { trim: [{ t: 0, v: { start: 0, end: 0.25, offset: 0 } }] } }, playhead: 0 }
        const params = { width: 64, height: 64, backgroundColor: "transparent", clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [], keyframes, _members: [member] }
        const res = await vectorFrameNode.execute(params as never, createMockContext({ gpu }))
        expect(res[0].output.type).toBe("image")
        if (res[0].output.type !== "image" || !res[0].output.handle.isGPU) throw new Error("the frame produced no GPU image")
        const tex = res[0].output.handle.textureId
        assertGPUPixel(tex, 32, 16, BLUE, 32)    // top side, drawn
        assertGPUPixel(tex, 32, 48, CLEAR, 32)   // bottom side, cut
        assertGPUPixel(tex, 48, 32, CLEAR, 32)   // right side, cut
        gpu.releaseTexture(tex)
    })
})

describe("trim path - panel card writes a key through THE RULE", () => {
    function frame(id: string, params: Record<string, unknown>): GraphNode {
        return { id, type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false, ...params } }
    }
    const member: VectorPath = { id: "m1", anchors: [A(150, 150), A(250, 150), A(250, 250), A(150, 250)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }
    const lastKf = (log: NodeGraphAction[]) => {
        for (let i = log.length - 1; i >= 0; i--) { const a = log[i]; if (a.type === "paramChange" && a.paramKey === "keyframes") return a.value as FrameKeyframes }
        return undefined
    }

    test("select the member, drag End on the Trim card: two keys land (identity at 0, the value at the playhead)", () => {
        const log: NodeGraphAction[] = []
        const graph: Graph = { nodes: [frame("vf1", { animationMode: "keyframes", keyframes: { tracks: {}, playhead: 0.5 } })], connections: [], annotations: { strokes: [], paths: [member] } }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        // Select the member on the board (raw-world hit region; tap = select).
        pointerSequence([
            { type: "down", x: 200, y: 200 },
            { type: "up", x: 200, y: 200 },
        ])
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        // Re-select the member after the node select cleared it.
        pointerSequence([
            { type: "down", x: 200, y: 200 },
            { type: "up", x: 200, y: 200 },
        ])
        click("vector-frame-tab-states-vf1")
        flushAll()
        expectElement("frame-kf-trim-vf1").toHaveNonZeroSize()
        drag("frame-kf-trim-end-vf1", -40, 0)
        flushAll()
        const kf = lastKf(log)!
        const keys = kf.tracks.m1.trim!
        expect(keys.length).toBe(2)
        expect(keys[0].t).toBe(0)
        expect(keys[0].v).toEqual({ start: 0, end: 1, offset: 0 })
        expect(keys[1].t).toBe(0.5)
        expect(keys[1].v.end < 1).toBe(true)
        expect(log.some(a => a.type === "updateVectorPath")).toBe(false)
    })
})

describe("trim path - Lottie tm in / out", () => {
    test("an animated tm becomes trim keys; export writes tm back", () => {
        const anim: LottieAnimation = {
            fr: 10, ip: 0, op: 10, w: 100, h: 100,
            layers: [{ ty: 4, ind: 1, nm: "Draw", ip: 0, op: 10, ks: {},
                shapes: [
                    { ty: "sh", ks: { a: 0, k: { c: false, v: [[0, 50], [100, 50]], i: [[0, 0], [0, 0]], o: [[0, 0], [0, 0]] } } },
                    { ty: "tm", s: { a: 0, k: 0 }, e: { a: 1, k: [{ t: 0, s: [0], i: { x: [1], y: [1] }, o: { x: [0], y: [0] } }, { t: 10, s: [100] }] }, o: { a: 0, k: 90 }, m: 1 },
                    { ty: "st", c: { a: 0, k: [0, 0, 1, 1] }, o: { a: 0, k: 100 }, w: { a: 0, k: 4 } },
                ] }],
        }
        let n = 0
        const r = importLottie(anim, { newId: () => `t${++n}`, frameId: "vf" })
        expect(r.paths.length).toBe(1)
        const trim = r.tracks[r.paths[0].id].trim!
        expect(trim.length).toBe(2)
        near(trim[0].v.end, 0, 1e-6); near(trim[1].v.end, 1, 1e-6)
        near(trim[0].v.offset, 0.25, 1e-6)
        near(trim[1].t, 1, 1e-6)
        expect(trim[0].ease).toEqual({ kind: "linear" })
        expect("trim" in r.stats.skipped).toBe(false)
        // Export: a tm sits in the group; re-import agrees.
        const members: LottieExportMember[] = [{ id: "p", anchors: r.paths[0].anchors, closed: false, style: r.paths[0].style, pivot: { x: 50, y: 50 }, kind: "path" }]
        const out = exportLottie({ name: "tm", width: 100, height: 100, pixelsPerUnit: 1, fps: 10, duration: 1, members, tracks: { p: { trim } } })
        const tm = (out.anim.layers[0].shapes![0].it ?? []).find(s => s.ty === "tm")!
        expect(tm).toBeTruthy()
        expect((tm.e as { a: number }).a).toBe(1)
        const back = importLottie(out.anim, { newId: () => `b${++n}`, frameId: "vf" })
        const t2 = back.tracks[back.paths[0].id].trim!
        near(t2[1].v.end, 1, 1e-6); near(t2[0].v.offset, 0.25, 1e-6)
    })
})
