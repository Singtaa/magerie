// #575 - the gradient generator must sample at pixel CENTRES.
//
// It divided by width without the half-texel offset, so the ramp was biased
// half a pixel and t never reached 1.0: the last column topped out at (w-1)/w,
// the end stop was never actually reached, and a narrow gradient came out
// asymmetric. Every sibling kernel already sampled at centres.

import { describe, test, expect, skip, missing } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"

declare const magerie: { gpu?: unknown }

function row(gpu: NonNullable<ReturnType<typeof createGPUContext>>, texId: string, w: number): number[] {
    const rb = gpu.readbackTexture(texId)!
    const out: number[] = []
    for (let x = 0; x < w; x++) out.push(rb.data[x * 4])
    return out
}

describe("gradient pixel centres (#575)", () => {
    test("a linear ramp is symmetric about its midpoint", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const W = 64
        const t = gpu.createGradientTexture(W, 4, 0, 0, 0.5, 0.5,
            [0, 0, 0, 0, 1, 1, 1, 1, 1, 1])
        try {
            const r = row(gpu, t, W)
            // Symmetry is the clean test: with a half-texel bias the two ends
            // are unequal distances from their limits, so r[i] + r[W-1-i]
            // drifts off the constant it should hold.
            for (let i = 0; i < W; i++) {
                expect(Math.abs((r[i] + r[W - 1 - i]) - 255)).toBeLessThanOrEqual(2)
            }
        } finally {
            gpu.releaseTexture(t)
        }
    })

    test("the first and last pixels are equidistant from the stops", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const W = 32
        const t = gpu.createGradientTexture(W, 4, 0, 0, 0.5, 0.5,
            [0, 0, 0, 0, 1, 1, 1, 1, 1, 1])
        try {
            const r = row(gpu, t, W)
            // Sampling at centres, the extremes sit half a texel inside the
            // ramp at BOTH ends. Pre-fix the first was exactly 0 while the
            // last stopped short of 255, an asymmetry of a whole texel.
            expect(Math.abs(r[0] - (255 - r[W - 1]))).toBeLessThanOrEqual(2)
            expect(r[0]).toBeGreaterThan(0)
            expect(r[W - 1]).toBeLessThan(255)
        } finally {
            gpu.releaseTexture(t)
        }
    })

    test("a 2px gradient puts one stop on each pixel", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const t = gpu.createGradientTexture(2, 2, 0, 0, 0.5, 0.5,
            [0, 0, 0, 0, 1, 1, 1, 1, 1, 1])
        try {
            const r = row(gpu, t, 2)
            // Degenerate case that makes the bias unmissable: pre-fix this was
            // 0 and 128 - the ramp used only half its range.
            expect(r[0]).toBeLessThan(90)
            expect(r[1]).toBeGreaterThan(165)
            expect(Math.abs(r[0] - (255 - r[1]))).toBeLessThanOrEqual(2)
        } finally {
            gpu.releaseTexture(t)
        }
    })
})
