// Color Drop: the map and mask helpers' sanity check.
//
// Exercises `_floodFillSeed.ts` end-to-end against the native map (#1392)
// and the GPU mask pass. Builds a synthetic two-region texture (left half white,
// right half black), seeds the flood at the centre of the white half,
// and asserts:
//
//   • low threshold → only the white region is in the mask, the dark
//     half (which is too far in colour distance from the seed) stays 0
//   • high threshold → the whole image is in the mask (both halves are
//     reachable via 4-connected expansion under the looser threshold)
//   • boundary pixels feather rather than hard-cut
//
// Real GPU; without one, skipped as a missing capability.

import { describeIf, test, expect } from "./framework"
import { computeBottleneckMap, computeFillMask } from "../src/nodes/_floodFillSeed"
import { isGPUAvailable } from "../src/pipeline"

const W = 32
const H = 32
const SEED_X = 8
const SEED_Y = 16

interface MaskStats {
    leftHalfCount: number   // pixels with mask alpha > 0.5 in x < W/2
    rightHalfCount: number  // pixels with mask alpha > 0.5 in x >= W/2
    seedAlpha: number       // mask alpha exactly at the seed pixel
}

function readMaskStats(textureId: string): MaskStats {
    const gpu = magerie.gpu
    if (!gpu) throw new Error("magerie.gpu unavailable")
    const rb = gpu.readbackTexture(textureId)
    if (!rb) throw new Error(`readbackTexture failed for ${textureId}`)
    let leftHalfCount = 0
    let rightHalfCount = 0
    let seedAlpha = 0
    for (let y = 0; y < rb.height; y++) {
        for (let x = 0; x < rb.width; x++) {
            const idx = (y * rb.width + x) * 4
            const a = rb.data[idx + 3] / 255
            if (a > 0.5) {
                if (x < rb.width / 2) leftHalfCount++
                else rightHalfCount++
            }
            if (x === SEED_X && y === SEED_Y) seedAlpha = a
        }
    }
    return { leftHalfCount, rightHalfCount, seedAlpha }
}

function buildTwoRegionTexture(): string {
    // Pack a CPU buffer: left half white, right half black, alpha=1.
    const bytes = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const idx = (y * W + x) * 4
            const isLeft = x < W / 2
            bytes[idx + 0] = isLeft ? 255 : 0
            bytes[idx + 1] = isLeft ? 255 : 0
            bytes[idx + 2] = isLeft ? 255 : 0
            bytes[idx + 3] = 255
        }
    }
    const gpu = magerie.gpu
    if (!gpu) throw new Error("magerie.gpu unavailable")
    return gpu.createTextureFromRGBA(bytes, W, H)
}

describeIf(isGPUAvailable(), "Color Drop: the flood fill helpers", () => {
    test("low threshold fills only the same-color region; high threshold fills the whole image", () => {
        const gpu = magerie.gpu!

        const srcId = buildTwoRegionTexture()
        expect(srcId).not.toBe("")

        const bottleneckId = computeBottleneckMap(gpu, srcId, SEED_X, SEED_Y)
        expect(bottleneckId).not.toBeUndefined()
        if (!bottleneckId) return

        // Low threshold — well below the white→black RGB distance
        // (which is sqrt(3) / 2 ≈ 0.866 after our /2 normalisation).
        const tightMask = computeFillMask(gpu, bottleneckId, W, H, 0.3)
        expect(tightMask).not.toBeUndefined()
        if (!tightMask) return
        const tight = readMaskStats(tightMask)
        // Build a diagnostic histogram for any failure surface.
        const bnReadback = gpu.readbackTexture(bottleneckId)
        const leftHist = new Map<string, number>()
        if (bnReadback) {
            for (let y = 0; y < bnReadback.height; y++) {
                for (let x = 0; x < bnReadback.width / 2; x++) {
                    const idx = (y * bnReadback.width + x) * 4
                    const packed = bnReadback.data[idx] | (bnReadback.data[idx + 1] << 8)
                    const v = (packed / 65535).toFixed(2)
                    leftHist.set(v, (leftHist.get(v) ?? 0) + 1)
                }
            }
        }
        const histStr = Array.from(leftHist.entries()).sort()
            .map(([k, v]) => `${k}=${v}`).join(",")
        if (tight.leftHalfCount !== (W / 2) * H) {
            throw new Error(
                `tight.leftHalfCount=${tight.leftHalfCount} expected 512. ` +
                `Bottleneck left-half histogram: ${histStr}`
            )
        }
        expect(tight.rightHalfCount).toBe(0)
        expect(tight.seedAlpha).toBeGreaterThan(0.99)
        gpu.releaseTexture(tightMask)

        // High threshold — above the cross-region distance. The black
        // half should still be reachable via 4-conn expansion through
        // the white/black boundary (the boundary pixel's bottleneck is
        // 0.866, which is under 0.95).
        const looseMask = computeFillMask(gpu, bottleneckId, W, H, 0.95)
        expect(looseMask).not.toBeUndefined()
        if (!looseMask) return
        const loose = readMaskStats(looseMask)
        if (loose.leftHalfCount !== (W / 2) * H || loose.rightHalfCount !== (W / 2) * H) {
            throw new Error(
                `loose: left=${loose.leftHalfCount}/512 right=${loose.rightHalfCount}/512. ` +
                `Bottleneck left-half histogram: ${histStr}`
            )
        }
        gpu.releaseTexture(looseMask)

        gpu.releaseTexture(bottleneckId)
        gpu.releaseTexture(srcId)
    })

    // #220 — when a lasso selection is active, Color Drop's fill
    // mask must be intersected with the lasso mask so the result is
    // confined to the selection (matches brush-stroke behaviour). This
    // pins the GPU primitive (`blendTexturesMasked` with clip semantics
    // against a transparent base) that `useColorDropDrag.intersectMasks`
    // relies on — `out.r = fillMask.r * lassoMask.r` end-to-end.
    test("lasso mask × fill mask intersection clips fill to selection (#220)", () => {
        const gpu = magerie.gpu!

        // Uniform white canvas → bottleneck at high threshold fills
        // the whole image.
        const whiteBytes = new Uint8Array(W * H * 4)
        whiteBytes.fill(255)
        const srcId = gpu.createTextureFromRGBA(whiteBytes, W, H)
        const bottleneckId = computeBottleneckMap(gpu, srcId, SEED_X, SEED_Y)
        expect(bottleneckId).not.toBeUndefined()
        if (!bottleneckId) return

        const fillMask = computeFillMask(gpu, bottleneckId, W, H, 0.95)
        expect(fillMask).not.toBeUndefined()
        if (!fillMask) return
        const fillStats = readMaskStats(fillMask)
        // Sanity: the fill itself covers everything before the lasso clip.
        expect(fillStats.leftHalfCount).toBe((W / 2) * H)
        expect(fillStats.rightHalfCount).toBe((W / 2) * H)

        // Build a lasso mask: left half = selected (RGBA 255), right
        // half = excluded (RGBA 0). Matches the shape `getOrBuildLassoMask`
        // produces — single-channel-as-RGBA with R=G=B=A=mask.
        const lassoBytes = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const idx = (y * W + x) * 4
                const v = x < W / 2 ? 255 : 0
                lassoBytes[idx + 0] = v
                lassoBytes[idx + 1] = v
                lassoBytes[idx + 2] = v
                lassoBytes[idx + 3] = v
            }
        }
        const lassoMask = gpu.createTextureFromRGBA(lassoBytes, W, H)
        expect(lassoMask).not.toBe("")

        // The intersect op — same call `useColorDropDrag.intersectMasks`
        // makes. clip-mode blend against a transparent base computes
        // `mask.r * top + (1 - mask.r) * base` per pixel = `lasso * fill`.
        const transparent = gpu.createBlankTexture(W, H, 0, 0, 0, 0)
        const clipped = gpu.blendTexturesMasked(transparent, fillMask, lassoMask, 0, 1, 0)
        expect(clipped).not.toBe("")
        expect(gpu.hasTexture(clipped)).toBe(true)

        const clippedStats = readMaskStats(clipped)
        // Left half still fully filled (lasso=1 → keeps fillMask).
        expect(clippedStats.leftHalfCount).toBe((W / 2) * H)
        // Right half wiped (lasso=0 → forces transparent).
        expect(clippedStats.rightHalfCount).toBe(0)

        gpu.releaseTexture(clipped)
        gpu.releaseTexture(transparent)
        gpu.releaseTexture(lassoMask)
        gpu.releaseTexture(fillMask)
        gpu.releaseTexture(bottleneckId)
        gpu.releaseTexture(srcId)
    })

    test("uniform-colour canvas at 1024² fills the entire image from a corner seed", () => {
        // Regression test for the old GPU map's K-too-small bug: a
        // relaxation of too few passes left a diamond-shaped unreached
        // zone opposite the seed. The exact map (#1392) has no pass count;
        // this stays as the corner-to-corner case.
        const gpu = magerie.gpu!

        const SIZE = 1024
        const bytes = new Uint8Array(SIZE * SIZE * 4)
        bytes.fill(255)  // RGBA = 255 everywhere → opaque white
        const srcId = gpu.createTextureFromRGBA(bytes, SIZE, SIZE)
        expect(srcId).not.toBe("")

        const bottleneckId = computeBottleneckMap(gpu, srcId, 10, 10)
        expect(bottleneckId).not.toBeUndefined()
        if (!bottleneckId) return

        const mask = computeFillMask(gpu, bottleneckId, SIZE, SIZE, 0.15)
        expect(mask).not.toBeUndefined()
        if (!mask) return

        const rb = gpu.readbackTexture(mask)
        if (!rb) {
            gpu.releaseTexture(mask)
            gpu.releaseTexture(bottleneckId)
            gpu.releaseTexture(srcId)
            throw new Error("mask readback failed")
        }

        // Sample the four corners + centre — all should be at full
        // alpha because the source is uniform colour.
        const sample = (x: number, y: number) => rb.data[(y * SIZE + x) * 4 + 3]
        const corners = [
            sample(0, 0),
            sample(SIZE - 1, 0),
            sample(0, SIZE - 1),
            sample(SIZE - 1, SIZE - 1),
            sample(SIZE / 2, SIZE / 2),
        ]
        for (const a of corners) expect(a).toBeGreaterThan(250)

        gpu.releaseTexture(mask)
        gpu.releaseTexture(bottleneckId)
        gpu.releaseTexture(srcId)
    })

    test("mask feathers across a gradient image's bottleneck band (AA)", () => {
        const gpu = magerie.gpu!

        // Horizontal greyscale ramp 0..1 left-to-right. Bottleneck from
        // a left-edge seed is then just the per-pixel colour distance,
        // which spans the full range — so a mid-band threshold + wide
        // feather lights up partial-alpha pixels in the transition.
        const bytes = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const idx = (y * W + x) * 4
                const v = Math.round((x / (W - 1)) * 255)
                bytes[idx + 0] = v
                bytes[idx + 1] = v
                bytes[idx + 2] = v
                bytes[idx + 3] = 255
            }
        }
        const srcId = gpu.createTextureFromRGBA(bytes, W, H)
        const bottleneckId = computeBottleneckMap(gpu, srcId, 0, 16)
        if (!bottleneckId) {
            gpu.releaseTexture(srcId)
            throw new Error("computeBottleneckMap failed")
        }

        const mask = computeFillMask(gpu, bottleneckId, W, H, 0.4, 0.1)
        if (!mask) {
            gpu.releaseTexture(bottleneckId)
            gpu.releaseTexture(srcId)
            throw new Error("computeFillMask failed")
        }
        const rb = gpu.readbackTexture(mask)
        if (!rb) {
            gpu.releaseTexture(mask)
            gpu.releaseTexture(bottleneckId)
            gpu.releaseTexture(srcId)
            throw new Error("mask readback failed")
        }

        let intermediateCount = 0
        for (let i = 3; i < rb.data.length; i += 4) {
            const a = rb.data[i]
            if (a > 8 && a < 247) intermediateCount++
        }
        expect(intermediateCount).toBeGreaterThan(0)

        gpu.releaseTexture(mask)
        gpu.releaseTexture(bottleneckId)
        gpu.releaseTexture(srcId)
    })
})
