// Path morph (Frame Keyframes v3a, #636): the `anchors` channel holds
// per-anchor DELTAS from the base geometry. Pins: the delta helpers + the
// layout guard, the evaluator's anchor-wise lerp, the raster painting the
// morphed shape, an anchor drag past playhead 0 writing morph keys under
// THE RULE, a frame scale scaling the keys, and Lottie sh / el in and out.

import React from "react"
import { describe, describeIf, test, beforeEach, expect, mountTestHarness, flushAll, getElement, expectElement, elementExists, assertGPUPixel, pressKey, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode, hideFrameContents } from "./node-graph-utils"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { createMockContext } from "./test-helpers"
import { morphAnchors, anchorDeltas, anchorDeltaFits, lerpAnchorDeltas, scaleAnchorDeltas } from "../src/vector"
import { evaluateTracks } from "../src/pipeline-core"
import { planFrameScale } from "../src/node-graph"
import { importLottie, exportLottie } from "../src/lottie"
import type { LottieAnimation, LottieExportMember } from "../src/lottie"
import type { VectorAnchor } from "../src/graph-model"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { FrameKeyframes, MemberKeyTracks, VectorFrameParams } from "../src/node-types"
import type { NodeGraphAction } from "../src/node-graph/types"

const A = (x: number, y: number, inDx = 0, inDy = 0, outDx = 0, outDy = 0): VectorAnchor => ({ x, y, inDx, inDy, outDx, outDy })
const D = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
function near(a: number, b: number, eps = 1e-6) {
    expect(Math.abs(a - b) < eps).toBe(true)
}
const SQUARE = [A(8, 8), A(24, 8), A(24, 24), A(8, 24)]
const SHIFT = [D(32, 0), D(32, 0), D(32, 0), D(32, 0)]

describe("path morph - deltas + the layout guard", () => {
    test("identity is empty; base + delta; edited - base; a layout mismatch is refused", () => {
        expect(morphAnchors(SQUARE, [])).toBe(SQUARE)
        expect(morphAnchors(SQUARE, undefined)).toBe(SQUARE)
        const moved = morphAnchors(SQUARE, SHIFT)
        expect(moved[0].x).toBe(40); expect(moved[2].y).toBe(24)
        expect(anchorDeltas(SQUARE, moved)).toEqual(SHIFT)
        expect(anchorDeltas(SQUARE, SQUARE)).toEqual([])          // all-zero collapses to identity
        expect(anchorDeltas(SQUARE, SQUARE.slice(0, 3))).toBe(null)  // count differs
        expect(anchorDeltaFits(SQUARE, SHIFT.slice(0, 3))).toBe(false)
        expect(morphAnchors(SQUARE, SHIFT.slice(0, 3))).toBe(SQUARE)  // ignored, never garbled
        // newSubpath layout is part of the guard.
        const compound = [A(0, 0), A(10, 0), { ...A(20, 20), newSubpath: true }, A(30, 20)]
        expect(anchorDeltaFits(compound, [D(1, 1), D(1, 1), D(1, 1), D(1, 1)])).toBe(false)
        expect(anchorDeltaFits(compound, [D(1, 1), D(1, 1), { ...D(1, 1), newSubpath: true }, D(1, 1)])).toBe(true)
        // Lerp: empty means zeros; mismatch holds a.
        const half = lerpAnchorDeltas([], SHIFT, 0.5)
        expect(half.length).toBe(4); near(half[0].x, 16)
        expect(lerpAnchorDeltas(SHIFT, SHIFT.slice(0, 2), 0.5)).toBe(SHIFT)
        near(scaleAnchorDeltas(SHIFT, 0.5)[0].x, 16)
    })
})

describe("path morph - evaluator", () => {
    test("the anchors channel lerps anchor-wise and only appears when keyed", () => {
        const tracks: Record<string, MemberKeyTracks> = { a: { anchors: [{ t: 0, v: [], ease: { kind: "linear" } }, { t: 1, v: SHIFT }] } }
        const r = evaluateTracks({ keyframes: { tracks }, t: 0.25, elementIds: ["a", "b"] })
        near(r.get("a")!.anchors![0].x, 8)
        expect(r.get("a")!.anchors!.length).toBe(4)
        expect("anchors" in r.get("b")!).toBe(false)
        // At t=0 the identity key yields no delta at all.
        expect("anchors" in evaluateTracks({ keyframes: { tracks }, t: 0, elementIds: ["a"] }).get("a")!).toBe(false)
    })
})

describeIf(isGPUAvailable(), "path morph - raster paints the morphed shape", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })
    const member = { id: "m1", anchors: SQUARE, closed: true, pivot: { x: 16, y: 16 }, style: { fill: "#ff8800", stroke: "none", strokeWidth: 0 } }
    const ORANGE = { r: 255, g: 136, b: 0, a: 255 }
    const CLEAR = { r: 0, g: 0, b: 0, a: 0 }

    test("at the playhead the square sits where base + delta puts it", async () => {
        const keyframes: FrameKeyframes = { tracks: { m1: { anchors: [{ t: 0, v: [], ease: { kind: "linear" } }, { t: 1, v: SHIFT }] } }, playhead: 1 }
        const params = { width: 64, height: 64, backgroundColor: "transparent", clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [], keyframes, _members: [member] }
        const res = await vectorFrameNode.execute(params as never, createMockContext({ gpu }))
        expect(res[0].output.type).toBe("image")
        if (res[0].output.type !== "image" || !res[0].output.handle.isGPU) throw new Error("the frame produced no GPU image")
        const tex = res[0].output.handle.textureId
        assertGPUPixel(tex, 48, 16, ORANGE, 16)   // morphed position
        assertGPUPixel(tex, 16, 16, CLEAR, 16)    // base position, empty
        gpu.releaseTexture(tex)
    })
})

describe("path morph - an anchor drag past playhead 0 writes morph keys (THE RULE)", () => {
    function frame(id: string, params: Record<string, unknown>): GraphNode {
        return { id, type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false, ...params } }
    }
    const member: VectorPath = { id: "m1", anchors: [A(150, 150), A(250, 150), A(250, 250), A(150, 250)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }
    const lastKf = (log: NodeGraphAction[]) => {
        for (let i = log.length - 1; i >= 0; i--) { const a = log[i]; if (a.type === "paramChange" && a.paramKey === "keyframes") return a.value as FrameKeyframes }
        return undefined
    }
    function mount(playhead: number, tracks: FrameKeyframes["tracks"], log: NodeGraphAction[]) {
        const graph: Graph = { nodes: [frame("vf1", { animationMode: "keyframes", keyframes: { tracks, playhead } })], connections: [], annotations: { strokes: [], paths: [member] } }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        hideFrameContents()
        pointerSequence([
            { type: "down", x: 200, y: 200 },
            { type: "up", x: 200, y: 200 },
        ])
    }
    function dragAnchor0(dx: number, dy: number) {
        const r = getElement("vector-anchor-0")!.getScreenRect()
        const x = r.x + r.width / 2, y = r.y + r.height / 2
        pointerSequence([
            { type: "down", x, y },
            { type: "move", x: x + dx, y: y + dy },
        ])
        pointerSequence([{ type: "up", x: x + dx, y: y + dy }])
    }

    test("a Shape-keyed member keeps its anchor chrome past playhead 0; the drag lands the delta as a key at the playhead", () => {
        const log: NodeGraphAction[] = []
        // The Shape row's diamond at 0 (the stopwatch) started morph authoring.
        mount(0.5, { m1: { anchors: [{ t: 0, v: [] }] } }, log)
        pressKey("Enter", "Enter")
        expectElement("vector-anchor-0").toHaveNonZeroSize()
        dragAnchor0(-30, -20)
        const kf = lastKf(log)!
        const keys = kf.tracks.m1.anchors!
        expect(keys.length).toBe(2)
        expect(keys[0].t).toBe(0)
        expect(keys[0].v).toEqual([])
        expect(keys[1].t).toBe(0.5)
        expect(keys[1].v.length).toBe(4)
        near(keys[1].v[0].x, -30, 1); near(keys[1].v[0].y, -20, 1)
        expect(keys[1].v[1]).toEqual(D(0, 0))
        expect(log.some(a => a.type === "updateVectorPath")).toBe(false)
    })

    test("no Shape key, or a transform key too: anchor editing stays suppressed (the transform box owns the member)", () => {
        const log: NodeGraphAction[] = []
        mount(0.5, {}, log)
        pressKey("Enter", "Enter")
        expect(elementExists("vector-anchor-0")).toBe(false)
        mount(0.5, { m1: { anchors: [{ t: 0, v: [] }], translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 50, y: 0 } }] } }, log)
        pressKey("Enter", "Enter")
        expect(elementExists("vector-anchor-0")).toBe(false)
    })
})

describe("path morph - a frame scale scales the keys with the members", () => {
    test("planFrameScale halves pivot, translate, stroke width and anchor deltas", () => {
        const node: GraphNode = { id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 200, height: 100, label: "F", inputs: [], outputs: [], params: { width: 200, height: 100, keyframes: { tracks: { p1: {
            pivot: { x: 20, y: 20 },
            translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 10, y: 4 } }],
            strokeWidth: [{ t: 0, v: 4 }],
            anchors: [{ t: 0, v: [] }, { t: 1, v: [D(8, 6)] }],
        } } } } }
        const g: Graph = { nodes: [node], connections: [], annotations: { strokes: [], paths: [{ id: "p1", anchors: [A(120, 120)], closed: false, style: { fill: "none", stroke: "#000000", strokeWidth: 4 }, frameId: "vf1" }] } }
        const p = planFrameScale(g, "vf1", 0.5)!.node.params as unknown as VectorFrameParams
        const tr = p.keyframes!.tracks.p1
        expect(tr.pivot).toEqual({ x: 10, y: 10 })
        expect(tr.translate![1].v).toEqual({ x: 5, y: 2 })
        expect(tr.strokeWidth![0].v).toBe(2)
        expect(tr.anchors![1].v[0].x).toBe(4); expect(tr.anchors![1].v[0].y).toBe(3)
        expect(tr.anchors![0].v).toEqual([])
    })
})

describe("path morph - Lottie sh / el in and out", () => {
    const bez = (pts: number[][]) => ({ c: true, v: pts, i: pts.map(() => [0, 0]), o: pts.map(() => [0, 0]) })
    test("an animated sh becomes anchors keys (deltas from the first key); a vertex-count change is dropped and counted", () => {
        const anim: LottieAnimation = {
            fr: 10, ip: 0, op: 10, w: 100, h: 100,
            layers: [{ ty: 4, ind: 1, nm: "Morph", ip: 0, op: 10, ks: {},
                shapes: [
                    { ty: "sh", ks: { a: 1, k: [
                        { t: 0, s: [bez([[0, 0], [10, 0], [10, 10]])], i: { x: [1], y: [1] }, o: { x: [0], y: [0] } },
                        { t: 5, s: [bez([[0, 0], [20, 0], [20, 20]])], i: { x: [1], y: [1] }, o: { x: [0], y: [0] } },
                        { t: 10, s: [bez([[0, 0], [20, 0], [20, 20], [0, 20]])] },
                    ] } },
                    { ty: "fl", c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 } },
                ] }],
        }
        let n = 0
        const r = importLottie(anim, { newId: () => `m${++n}`, frameId: "vf" })
        expect(r.paths.length).toBe(1)
        expect(r.paths[0].anchors.length).toBe(3)
        const keys = r.tracks[r.paths[0].id].anchors!
        expect(keys.length).toBe(2)
        expect(keys[0].v).toEqual([])
        near(keys[1].t, 0.5)
        near(keys[1].v[1].x, 10); near(keys[1].v[2].y, 10)
        expect(keys[0].ease).toEqual({ kind: "linear" })
        expect(r.stats.skipped.morphLayout).toBe(1)
        expect("animatedShape" in r.stats.skipped).toBe(false)
        // Export writes an animated ks per contour; the importer reads it back.
        const members: LottieExportMember[] = [{ id: "p", anchors: r.paths[0].anchors, closed: true, style: r.paths[0].style, pivot: { x: 5, y: 5 }, kind: "path" }]
        const out = exportLottie({ name: "morph", width: 100, height: 100, pixelsPerUnit: 1, fps: 10, duration: 1, members, tracks: { p: { anchors: keys } } })
        const sh = (out.anim.layers[0].shapes![0].it ?? []).find(s => s.ty === "sh")!
        expect((sh.ks as { a: number }).a).toBe(1)
        const back = importLottie(out.anim, { newId: () => `b${++n}`, frameId: "vf" })
        const k2 = back.tracks[back.paths[0].id].anchors!
        expect(k2.length).toBe(2)
        near(k2[1].v[1].x, 10, 1e-3)
    })

    test("an ellipse with animated size becomes anchors keys at the size's key frames", () => {
        const anim: LottieAnimation = {
            fr: 10, ip: 0, op: 10, w: 100, h: 100,
            layers: [{ ty: 4, ind: 1, nm: "Grow", ip: 0, op: 10, ks: {},
                shapes: [
                    { ty: "el", p: { a: 0, k: [50, 50] }, s: { a: 1, k: [{ t: 0, s: [20, 20], i: { x: [1], y: [1] }, o: { x: [0], y: [0] } }, { t: 10, s: [40, 40] }] } },
                    { ty: "fl", c: { a: 0, k: [0, 0, 1, 1] }, o: { a: 0, k: 100 } },
                ] }],
        }
        let n = 0
        const r = importLottie(anim, { newId: () => `e${++n}`, frameId: "vf" })
        const keys = r.tracks[r.paths[0].id].anchors!
        expect(keys.length).toBe(2)
        // The rightmost anchor (cx + rx) moves from 60 to 70.
        near(r.paths[0].anchors[0].x, 60)
        near(keys[1].v[0].x, 10)
        near(keys[1].t, 1)
    })
})
