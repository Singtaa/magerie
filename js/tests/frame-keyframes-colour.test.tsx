// Paint channels (Frame Keyframes v2, #635): fill / stroke / strokeWidth
// as ABSOLUTE keys. The evaluator lerps colours in straight-alpha sRGB, the
// style-bar seam routes a patch to keys under THE RULE with the base value
// as the key at 0, the raster paints the resolved colour, the sheet's
// diamond keys the base value, and Lottie c / o / w round-trip.

import { describe, describeIf, test, beforeEach, expect, assertGPUPixel } from "./framework"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { createMockContext } from "./test-helpers"
import { evaluateTracks, lerpHexColor } from "../src/pipeline-core"
import { parseHex } from "../src/utils"
import { writeMemberStylePatch, toggleKeyAt, setKeyframePlayhead, sampleChannelAt } from "../src/node-graph"
import { importLottie, exportLottie } from "../src/lottie"
import type { LottieAnimation, LottieExportMember } from "../src/lottie"
import type { VectorAnchor } from "../src/graph-model"
import type { FrameKeyframes, MemberKeyTracks, VectorFrameParams } from "../src/node-types"

const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
function near(a: number, b: number, eps = 1e-3) {
    expect(Math.abs(a - b) < eps).toBe(true)
}
const BASE_STYLE = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }

describe("paint channels - evaluator", () => {
    test("colours lerp in sRGB with alpha; 'none' holds; width lerps", () => {
        expect(lerpHexColor("#ff0000", "#0000ff", 0.5)).toBe("#800080")
        expect(lerpHexColor("#ff000000", "#ff0000", 0.5)).toBe("#ff000080")
        expect(lerpHexColor("none", "#0000ff", 0.5)).toBe("none")
        expect(lerpHexColor("none", "#0000ff", 1)).toBe("#0000ff")
        expect(parseHex("#12345678")!.a * 255).toBe(0x78)
        const tracks: Record<string, MemberKeyTracks> = { a: {
            fill: [{ t: 0, v: "#ff0000", ease: { kind: "linear" } }, { t: 1, v: "#0000ff" }],
            strokeWidth: [{ t: 0, v: 2, ease: { kind: "linear" } }, { t: 1, v: 6 }],
        } }
        const r = evaluateTracks({ keyframes: { tracks }, t: 0.5, elementIds: ["a", "b"] })
        expect(r.get("a")!.style!.fill).toBe("#800080")
        near(r.get("a")!.style!.strokeWidth!, 4)
        expect(r.get("a")!.style!.stroke).toBe(undefined)
        expect(r.get("b")!.style).toBe(undefined)
    })
})

describe("paint channels - THE RULE for the style bar", () => {
    const BASE: VectorFrameParams = { width: 100, height: 100, animationMode: "keyframes", keyframes: { tracks: {} } }

    test("at playhead 0 with no keys a patch is a base edit; past 0 it is two keys (base value at 0)", () => {
        expect(writeMemberStylePatch(setKeyframePlayhead(BASE, 0), "m1", { fill: "#00ff00" }, BASE_STYLE)).toBe(null)
        const next = writeMemberStylePatch(setKeyframePlayhead(BASE, 0.5), "m1", { fill: "#00ff00", strokeWidth: 3 }, BASE_STYLE)!
        expect(next.keyframes!.tracks.m1.fill).toEqual([{ t: 0, v: "#ff0000" }, { t: 0.5, v: "#00ff00" }])
        expect(next.keyframes!.tracks.m1.strokeWidth).toEqual([{ t: 0, v: 0 }, { t: 0.5, v: 3 }])
        expect(next.keyframes!.tracks.m1.stroke).toBe(undefined)
        // With keys present, a write at 0 lands as a key, not a base edit.
        const again = writeMemberStylePatch(setKeyframePlayhead(next, 0), "m1", { fill: "#123456" }, BASE_STYLE)!
        expect(again.keyframes!.tracks.m1.fill![0].v).toBe("#123456")
        // Fields outside the channels are never keyed.
        expect(writeMemberStylePatch(setKeyframePlayhead(BASE, 0.5), "m1", { fillRule: "evenodd" } as never, BASE_STYLE)).toBe(null)
        // States mode: never.
        expect(writeMemberStylePatch({ width: 1, height: 1, states: [{ id: "s", holdSec: 1, overrides: {} }], activeState: 0 }, "m1", { fill: "#000000" }, BASE_STYLE)).toBe(null)
    })

    test("the sheet diamond keys the BASE value for an absolute channel", () => {
        const p = toggleKeyAt(setKeyframePlayhead(BASE, 0), "m1", "fill", 0, "#ff0000")
        expect(p.keyframes!.tracks.m1.fill).toEqual([{ t: 0, v: "#ff0000" }])
        expect(sampleChannelAt(p, "m1", "stroke", 0, "#0000ff")).toBe("#0000ff")
    })
})

describeIf(isGPUAvailable(), "paint channels - raster paints the resolved colour", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })
    const member = { id: "m1", anchors: [A(8, 8), A(56, 8), A(56, 56), A(8, 56)], closed: true, pivot: { x: 32, y: 32 }, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 } }

    test("a fill key at the playhead overrides the member's red with blue", async () => {
        const keyframes: FrameKeyframes = { tracks: { m1: { fill: [{ t: 0, v: "#ff0000", ease: { kind: "linear" } }, { t: 1, v: "#0000ff" }] } }, playhead: 1 }
        const params = { width: 64, height: 64, backgroundColor: "transparent", clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [], keyframes, _members: [member] }
        const res = await vectorFrameNode.execute(params as never, createMockContext({ gpu }))
        expect(res[0].output.type).toBe("image")
        if (res[0].output.type !== "image" || !res[0].output.handle.isGPU) throw new Error("the frame produced no GPU image")
        const tex = res[0].output.handle.textureId
        assertGPUPixel(tex, 32, 32, { r: 0, g: 0, b: 255, a: 255 }, 16)
        gpu.releaseTexture(tex)
    })
})

describe("paint channels - Lottie c / o / w round trip", () => {
    test("animated fill colour + stroke width import as keys and export back", () => {
        const anim: LottieAnimation = {
            fr: 10, ip: 0, op: 10, w: 100, h: 100,
            layers: [{ ty: 4, ind: 1, nm: "Paint", ip: 0, op: 10, ks: {},
                shapes: [
                    { ty: "rc", p: { a: 0, k: [50, 50] }, s: { a: 0, k: [40, 40] }, r: 0 },
                    { ty: "fl", c: { a: 1, k: [{ t: 0, s: [1, 0, 0, 1], i: { x: [1], y: [1] }, o: { x: [0], y: [0] } }, { t: 10, s: [0, 0, 1, 1] }] }, o: { a: 0, k: 100 } },
                    { ty: "st", c: { a: 0, k: [0, 0, 0, 1] }, o: { a: 0, k: 100 }, w: { a: 1, k: [{ t: 0, s: [2], i: { x: [1], y: [1] }, o: { x: [0], y: [0] } }, { t: 10, s: [6] }] } },
                ] }],
        }
        let n = 0
        const r = importLottie(anim, { newId: () => `c${++n}`, frameId: "vf" })
        const tr = r.tracks[r.paths[0].id]
        expect(tr.fill!.map(k => k.v)).toEqual(["#ff0000", "#0000ff"])
        near(tr.fill![1].t, 1, 1e-6)
        expect(tr.strokeWidth!.map(k => k.v)).toEqual([2, 6])
        expect("animatedColor" in r.stats.skipped).toBe(false)
        const members: LottieExportMember[] = [{ id: "p", anchors: r.paths[0].anchors, closed: true, style: r.paths[0].style, pivot: { x: 50, y: 50 }, kind: "path" }]
        const out = exportLottie({ name: "paint", width: 100, height: 100, pixelsPerUnit: 1, fps: 10, duration: 1, members, tracks: { p: tr } })
        const it = out.anim.layers[0].shapes![0].it ?? []
        const fl = it.find(s => s.ty === "fl")!, st = it.find(s => s.ty === "st")!
        expect((fl.c as { a: number }).a).toBe(1)
        expect((st.w as { a: number }).a).toBe(1)
        const back = importLottie(out.anim, { newId: () => `d${++n}`, frameId: "vf" })
        const tr2 = back.tracks[back.paths[0].id]
        expect(tr2.fill!.map(k => k.v)).toEqual(["#ff0000", "#0000ff"])
        expect(tr2.strokeWidth!.map(k => k.v)).toEqual([2, 6])
    })
})
