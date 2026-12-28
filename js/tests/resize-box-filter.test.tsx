// #570 - resizeTexture must box-filter on minification.
//
// A single bilinear tap reads 2x2 texels regardless of ratio, so downscaling
// 1024 -> 64 sampled 4 of every 256 source texels and discarded 15/16 of the
// image. That is destructive rather than merely soft, and the user-facing
// canvas-resize action goes through this path.

import { describe, test, expect, skip, missing } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"

declare const magerie: { gpu?: unknown }

/** Vertical stripes of the given period. Period 3 is deliberate: it shares no
 *  factor with any power-of-two downscale, so it cannot phase-align into a
 *  correct-looking answer the way a 1px checkerboard does (a checkerboard
 *  bilinear-averages to a flat 128 at every ratio and looks perfect while the
 *  filter is completely wrong). */
function stripes(gpu: NonNullable<ReturnType<typeof createGPUContext>>, n: number, period: number): string {
    const px = new Uint8Array(n * n * 4)
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            const i = (y * n + x) * 4
            const v = x % period === 0 ? 255 : 0
            px[i] = v; px[i + 1] = v; px[i + 2] = v; px[i + 3] = 255
        }
    }
    return gpu.createTextureFromRGBA(px, n, n)
}

function stats(gpu: NonNullable<ReturnType<typeof createGPUContext>>, texId: string) {
    const rb = gpu.readbackTexture(texId)!
    let lo = 255, hi = 0, sum = 0, n = 0
    for (let i = 0; i < rb.data.length; i += 4) {
        const v = rb.data[i]
        if (v < lo) lo = v
        if (v > hi) hi = v
        sum += v; n++
    }
    return { lo, hi, mean: sum / n }
}

describe("resizeTexture box filter (#570)", () => {
    test("spread SHRINKS as the downscale gets heavier, converging on the mean", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const N = 1024
        const src = stripes(gpu, N, 3)   // 1/3 white -> true mean 85
        try {
            // Convergence is the signal, not a flat threshold. A 2x box over
            // period-3 stripes legitimately still has structure (its window
            // holds either one white or none), so demanding a small spread at
            // EVERY ratio would be demanding something a box filter does not
            // and should not do. What the single bilinear tap could never do
            // is converge at all: pre-fix this measured min=0 max=128 at 512,
            // 256, 128 AND 64 alike.
            const spreads: number[] = []
            for (const target of [512, 256, 128, 64]) {
                const dst = gpu.resizeTexture(src, target, target)
                const st = stats(gpu, dst)
                expect(Math.abs(st.mean - 85)).toBeLessThan(6)
                spreads.push(st.hi - st.lo)
                gpu.releaseTexture(dst)
            }
            for (let i = 1; i < spreads.length; i++) {
                expect(spreads[i]).toBeLessThan(spreads[i - 1])
            }
            // ...and the heaviest ratio is genuinely close to flat.
            expect(spreads[spreads.length - 1]).toBeLessThan(40)
        } finally {
            gpu.releaseTexture(src)
        }
    })

    test("magnification is untouched - still a crisp bilinear upscale", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        // 2x2 quadrants; upscaled it must keep full contrast, not box-blur to
        // a flat mean. A box filter applied on the magnify path would.
        const px = new Uint8Array(2 * 2 * 4)
        const set = (i: number, v: number) => { px[i * 4] = v; px[i * 4 + 1] = v; px[i * 4 + 2] = v; px[i * 4 + 3] = 255 }
        set(0, 0); set(1, 255); set(2, 255); set(3, 0)
        const src = gpu.createTextureFromRGBA(px, 2, 2)
        try {
            const dst = gpu.resizeTexture(src, 64, 64)
            const s = stats(gpu, dst)
            expect(s.lo).toBeLessThan(20)
            expect(s.hi).toBeGreaterThan(235)
            gpu.releaseTexture(dst)
        } finally {
            gpu.releaseTexture(src)
        }
    })

    test("a non-square downscale filters on both axes independently", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const src = stripes(gpu, 256, 3)
        try {
            // Heavy on X, mild on Y: the per-axis tap counts must differ, and a
            // shared ratio would under-filter one axis.
            const dst = gpu.resizeTexture(src, 16, 200)
            const s = stats(gpu, dst)
            expect(Math.abs(s.mean - 85)).toBeLessThan(10)
            // 16x on X is heavy enough to flatten; a shared (mild) ratio taken
            // from the Y axis would leave this at full 0-255 spread.
            expect(s.hi - s.lo).toBeLessThan(60)
            gpu.releaseTexture(dst)
        } finally {
            gpu.releaseTexture(src)
        }
    })
})
