// #569 - the Blur kernel must not staircase.
//
// It was one 2D gather, O(r^2) - 201x201 = 40401 taps per pixel at radius 100 -
// so it could not afford its own kernel and STRODE the sample grid instead
// (`step = halfSize/8 | /16 | /32` for the three quality tiers). Weights were
// normalised so brightness held, but the reconstruction was point-sampled: the
// output was a sum of N discrete offset copies rather than a blur.
//
// Measured across a step edge at radius 40, quality low, before the fix:
//   147,147,147,147,147,182,182,182,182,182,211,211
// Five-pixel plateaus with 35-level jumps, 83% of the falloff flat. Medium -
// the DEFAULT - still stepped at 2px plateaus, and even High staircased at
// radius 100.

import { describe, test, expect, skip, missing, maxAdjacentStep } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"

declare const magerie: { gpu?: unknown }

/** Left half black, right half white. */
function stepEdge(gpu: NonNullable<ReturnType<typeof createGPUContext>>, n: number): string {
    const px = new Uint8Array(n * n * 4)
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            const i = (y * n + x) * 4
            const v = x < n / 2 ? 0 : 255
            px[i] = v; px[i + 1] = v; px[i + 2] = v; px[i + 3] = 255
        }
    }
    return gpu.createTextureFromRGBA(px, n, n)
}

function midRow(gpu: NonNullable<ReturnType<typeof createGPUContext>>, texId: string, n: number): number[] {
    const rb = gpu.readbackTexture(texId)!
    const y = Math.floor(n / 2)
    const out: number[] = []
    for (let x = 0; x < n; x++) out.push(rb.data[(y * rb.width + x) * 4])
    return out
}

/** The ACTIVE part of the transition: the run where the value is strictly
 *  between the two plateaus. Measuring a fixed +/-radius band instead counts
 *  the saturated tails as "flat" - at radius 8 a sigma of 2.67 finishes well
 *  inside the band, and the flat tails alone read as 35% flat on a perfectly
 *  smooth ramp. */
function activeBand(row: number[]): number[] {
    const out: number[] = []
    for (const v of row) if (v > 4 && v < 251) out.push(v)
    return out
}

/** Fraction of the active transition where the value does not change at all.
 *  A staircase is mostly flat; a Gaussian ramp is almost never flat. */
function flatFraction(seg: number[]): number {
    if (seg.length < 2) return 1
    let flat = 0
    for (let i = 1; i < seg.length; i++) if (seg[i] === seg[i - 1]) flat++
    return flat / (seg.length - 1)
}

/** Largest single-pixel jump across the active transition. */

describe("blur is separable, not strided (#569)", () => {
    test("the falloff is a smooth ramp at every radius", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const N = 512
        const src = stepEdge(gpu, N)
        try {
            for (const radius of [8, 40, 100]) {
                const out = gpu.applyBlur(src, radius, 1)   // quality 1 = old "medium"
                const row = midRow(gpu, out, N)
                const band = activeBand(row)

                // Liveness gate: a real transition exists and spans roughly the
                // radius, so the smoothness figures below describe a real ramp
                // rather than a two-pixel edge.
                expect(band.length).toBeGreaterThan(radius)

                // Flat runs are the staircase signature: a strided kernel
                // alternates plateaus with jumps, a Gaussian ramp is never
                // flat. Pre-fix: 0.83 flat at radius 40, 0.73 at radius 100.
                expect(flatFraction(band)).toBeLessThan(0.2)

                // The steepest step must be near the THEORETICAL peak slope of
                // a Gaussian of this sigma, 255 / (sigma * sqrt(2*pi)) - not a
                // constant, since that peak scales as 1/sigma and is legitimately
                // 38/px at radius 8. Pre-fix at radius 40 the strided kernel
                // jumped 39 where theory allows 7.6: five times over.
                const sigma = radius / 3
                const theoreticalPeak = 255 / (sigma * Math.sqrt(2 * Math.PI))
                expect(maxAdjacentStep(band)).toBeLessThan(theoreticalPeak * 1.5)
                gpu.releaseTexture(out)
            }
        } finally {
            gpu.releaseTexture(src)
        }
    })

    test("the retired quality argument no longer changes the output", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const N = 256
        const src = stepEdge(gpu, N)
        try {
            // All three tiers used to give visibly different staircases. They
            // must now be identical: there is one kernel and it runs in full.
            const rows = [0, 1, 2].map(q => {
                const o = gpu.applyBlur(src, 40, q)
                const r = midRow(gpu, o, N)
                gpu.releaseTexture(o)
                return r
            })
            for (let i = 0; i < N; i++) {
                expect(rows[0][i]).toBe(rows[1][i])
                expect(rows[1][i]).toBe(rows[2][i])
            }
            // Liveness gate: these rows are a real blur, not three blank frames.
            expect(Math.max(...rows[0]) - Math.min(...rows[0])).toBeGreaterThan(200)
        } finally {
            gpu.releaseTexture(src)
        }
    })

    test("a large radius stays monotonic across the whole band", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const N = 512
        const src = stepEdge(gpu, N)
        try {
            const out = gpu.applyBlur(src, 100, 2)
            const row = midRow(gpu, out, N)
            // A Gaussian of a step edge is monotonic everywhere. The strided
            // kernel's discrete offset copies could and did reverse locally.
            for (let x = 1; x < N; x++) {
                expect(row[x]).toBeGreaterThanOrEqual(row[x - 1] - 1)
            }
            gpu.releaseTexture(out)
        } finally {
            gpu.releaseTexture(src)
        }
    })
})
