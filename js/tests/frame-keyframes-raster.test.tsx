// Frame Keyframes K-P0 (#631): the RASTER follows the tracks - idle at the
// authoring playhead, playing at the engine clock - through the same
// evaluator the board and the bake use. Real GPU; pinned by pixels.

import { describeIf, test, beforeEach, expect, assertGPUPixel } from "./framework"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { createMockContext } from "./test-helpers"
import type { FrameKeyframes } from "../src/node-types"

/** A 16x16 filled square at frame-local (8,8), member id m1. */
const SQUARE = {
    id: "m1",
    anchors: [
        { x: 8, y: 8, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
        { x: 24, y: 8, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
        { x: 24, y: 24, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
        { x: 8, y: 24, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
    ],
    closed: true,
    pivot: { x: 16, y: 16 },
    style: { fill: "#ff8800", stroke: "none", strokeWidth: 0 },
}
const ORANGE = { r: 255, g: 136, b: 0, a: 255 }
const CLEAR = { r: 0, g: 0, b: 0, a: 0 }

/** m1 slides 32 px right over one second, linear. */
const TRACKS: FrameKeyframes = {
    tracks: { m1: { translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 1, v: { x: 32, y: 0 } }] } },
}

/** The GPU texture of an executor result's out-image, or null. */
function texOf(result: Awaited<ReturnType<typeof vectorFrameNode.execute>>): string | null {
    const out = result[0].output
    if (out.type !== "image" || !out.handle.isGPU) return null
    return out.handle.textureId
}

function params(keyframes: FrameKeyframes) {
    return { width: 64, height: 64, backgroundColor: "transparent", clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [], keyframes, _members: [SQUARE] }
}

describeIf(isGPUAvailable(), "frame keyframes raster - follows the tracks", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })

    test("idle renders the authoring PLAYHEAD", async () => {
        const at1 = await vectorFrameNode.execute(params({ ...TRACKS, playhead: 1 }) as never, createMockContext({ gpu }))
        const tex = texOf(at1)
        expect(tex !== null).toBe(true)
        if (!tex) return
        assertGPUPixel(tex, 48, 16, ORANGE, 16)   // moved 32 right: covers 40..56
        assertGPUPixel(tex, 16, 16, CLEAR, 16)    // the base spot is empty
        gpu.releaseTexture(tex)

        const at0 = await vectorFrameNode.execute(params({ ...TRACKS, playhead: 0 }) as never, createMockContext({ gpu }))
        const tex0 = texOf(at0)
        if (!tex0) throw new Error("the frame produced no GPU image at playhead 0")
        assertGPUPixel(tex0, 16, 16, ORANGE, 16)
        assertGPUPixel(tex0, 48, 16, CLEAR, 16)
        gpu.releaseTexture(tex0)
    })

    test("playing renders the engine clock, not the playhead", async () => {
        // Playhead says 0; the clock says 0.5 -> the square sits 16 px right (24..40).
        const ctx = createMockContext({ gpu, time: 0.5, isPlaying: true })
        const res = await vectorFrameNode.execute(params({ ...TRACKS, playhead: 0 }) as never, ctx)
        const tex = texOf(res)
        expect(tex !== null).toBe(true)
        if (!tex) return
        assertGPUPixel(tex, 32, 16, ORANGE, 16)
        assertGPUPixel(tex, 12, 16, CLEAR, 16)
        assertGPUPixel(tex, 52, 16, CLEAR, 16)
        gpu.releaseTexture(tex)
    })

    test("determinism: the same t renders the same pixels", async () => {
        const read = async () => {
            const r = await vectorFrameNode.execute(params({ ...TRACKS, playhead: 0.25 }) as never, createMockContext({ gpu }))
            const tex = texOf(r)
            if (!tex) return null
            const px = gpu.readbackTexture(tex)
            gpu.releaseTexture(tex)
            return px ? Array.from(px.data.slice(0, 64 * 4 * 20)) : null
        }
        const a = await read()
        const b = await read()
        expect(a !== null && b !== null).toBe(true)
        expect(JSON.stringify(a) === JSON.stringify(b)).toBe(true)
    })
})
