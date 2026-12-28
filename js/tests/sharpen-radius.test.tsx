// #571 - the Sharpen node's Radius must drive the kernel EXTENT.
//
// It used to shape a Gaussian inside a hardcoded 3x3 window, so the whole
// 0.1-5 slider moved the output by at most 3 levels out of 255 and radius 3
// and radius 5 were bit-identical: past sigma ~1.5 all nine weights converge
// and the operator degenerates into a fixed 3x3 box unsharp.
//
// The probe is a sine, not a step edge or a ramp. Both of those are degenerate
// here: a symmetric unsharp leaves a linear ramp untouched, and a hard step
// saturates at every radius, so either would have "passed" against the broken
// kernel. A sine of known period responds in proportion to how much of it the
// kernel window actually covers.

import { describe, test, expect, skip, missing } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"

declare const magerie: { gpu?: unknown }

/** Vertical sine bands of the given period, full alpha. Amplitude is
 *  deliberately LOW (128 +/- 40) so a sharpened result has headroom: a
 *  full-range sine clips at 255 and the monotonic comparison below collapses
 *  into "saturated === saturated". */
function sineTexture(gpu: NonNullable<ReturnType<typeof createGPUContext>>, n: number, period: number): string {
    const px = new Uint8Array(n * n * 4)
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            const i = (y * n + x) * 4
            const v = Math.round(128 + 40 * Math.sin((x * 2 * Math.PI) / period))
            px[i] = v; px[i + 1] = v; px[i + 2] = v; px[i + 3] = 255
        }
    }
    return gpu.createTextureFromRGBA(px, n, n)
}

/** Peak-to-trough contrast along the middle row. */
function midRowAmplitude(gpu: NonNullable<ReturnType<typeof createGPUContext>>, texId: string, n: number): number {
    const rb = gpu.readbackTexture(texId)!
    const y = Math.floor(n / 2)
    let lo = 255, hi = 0
    for (let x = 0; x < n; x++) {
        const v = rb.data[(y * rb.width + x) * 4]
        if (v < lo) lo = v
        if (v > hi) hi = v
    }
    return hi - lo
}

describe("sharpen radius drives the kernel extent (#571)", () => {
    test("a wider radius enhances a coarser feature; the old 3x3 could not", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const N = 64
        // Period 24: three quarters of it lies outside a 3x3 window, so the
        // broken kernel barely touched it at ANY radius.
        const src = sineTexture(gpu, N, 24)
        try {
            const base = midRowAmplitude(gpu, src, N)

            // Radii kept inside the responsive range. Beyond a window that
            // spans a full period the blur IS the local mean and widening
            // further cannot change it, so the response correctly plateaus.
            //
            // The measured plateau at the time this was written (80, 84, 94,
            // 102, 102, 102 for radius 0.5/2/4/6/8/12) was blamed on the period
            // here, but that was wrong: a radius-8 window is 17 wide against a
            // period of 24, so it had not reached the local mean. The plateau
            // started exactly at 6 because the HOST clamped radius to 5 before
            // the shader saw it (found 2026-08-22; the clamp now matches the
            // kernel's own cap of 16, and the sibling test below pins it).
            const amps: number[] = []
            for (const radius of [0.5, 2, 4, 6]) {
                const out = gpu.applySharpen(src, 1.0, radius)
                amps.push(midRowAmplitude(gpu, out, N))
                gpu.releaseTexture(out)
            }

            // Every radius sharpens (amplitude above the source)...
            for (const a of amps) expect(a).toBeGreaterThanOrEqual(base)
            // ...and a wider window enhances this feature MORE, monotonically.
            // Pre-fix these were all within ~3 of each other.
            for (let i = 1; i < amps.length; i++) {
                expect(amps[i]).toBeGreaterThan(amps[i - 1])
            }
            // The end-to-end spread is the headline: the slider now does work.
            // Pre-fix this whole range spanned about 2 levels.
            expect(amps[amps.length - 1] - amps[0]).toBeGreaterThan(15)
        } finally {
            gpu.releaseTexture(src)
        }
    })

    test("radius 3 and radius 5 are no longer bit-identical", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const N = 64
        const src = sineTexture(gpu, N, 24)
        try {
            const a = gpu.applySharpen(src, 1.0, 3)
            const b = gpu.applySharpen(src, 1.0, 5)
            const ra = gpu.readbackTexture(a)!.data
            const rb = gpu.readbackTexture(b)!.data
            let differing = 0
            for (let i = 0; i < ra.length; i += 4) if (ra[i] !== rb[i]) differing++
            // The exact figure that made #571 undeniable: these two were byte
            // for byte the same output.
            expect(differing).toBeGreaterThan(N * 4)
            gpu.releaseTexture(a); gpu.releaseTexture(b)
        } finally {
            gpu.releaseTexture(src)
        }
    })

    test("unsharp cannot push RGB above alpha on premultiplied input", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const N = 8
        // Uniform half-alpha plate with a fully-saturated centre (RGB == alpha).
        const px = new Uint8Array(N * N * 4)
        for (let i = 0; i < N * N; i++) {
            px[i * 4] = 64; px[i * 4 + 1] = 64; px[i * 4 + 2] = 64; px[i * 4 + 3] = 128
        }
        const c = (4 * N + 4) * 4
        px[c] = 128; px[c + 1] = 128; px[c + 2] = 128
        const src = gpu.createTextureFromRGBA(px, N, N)
        try {
            const out = gpu.applySharpen(src, 0.5, 1.0)
            const rb = gpu.readbackTexture(out)!
            for (let i = 0; i < rb.data.length; i += 4) {
                const a = rb.data[i + 3]
                // RGB > alpha is invalid premultiplied data and paints as a
                // bright fringe on the semi-transparent edge.
                expect(rb.data[i]).toBeLessThanOrEqual(a)
                expect(rb.data[i + 1]).toBeLessThanOrEqual(a)
                expect(rb.data[i + 2]).toBeLessThanOrEqual(a)
            }
            // Liveness gate: the centre really was pushed to the ceiling, so
            // the clamp above had something to clamp.
            expect(rb.data[c]).toBe(rb.data[c + 3])
            gpu.releaseTexture(out)
        } finally {
            gpu.releaseTexture(src)
        }
    })
})

describe("sharpen radius reaches the top of its range (2026-08-22 review)", () => {
    test("radius 6, 10 and 16 are distinct - the host clamp no longer stops at 5", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        // A long period so a 33-wide window is still narrower than one cycle:
        // the response has to come from the kernel width, not from the blur
        // having converged to the local mean.
        const N = 192
        const src = sineTexture(gpu, N, 96)
        try {
            const base = midRowAmplitude(gpu, src, N)
            const amps: number[] = []
            const outs: string[] = []
            for (const radius of [6, 10, 16]) {
                const out = gpu.applySharpen(src, 1.0, radius)
                outs.push(out)
                amps.push(midRowAmplitude(gpu, out, N))
            }
            try {
                // Liveness: all three actually sharpened, so the monotonic
                // check below is not comparing three copies of the input.
                for (const a of amps) expect(a).toBeGreaterThan(base)
                // The claim: every step above the old clamp does real work.
                // Before the fix all three were byte-identical (radius 5).
                for (let i = 1; i < amps.length; i++) {
                    expect(amps[i]).toBeGreaterThan(amps[i - 1])
                }
                // And they are distinct as IMAGES, not merely in amplitude.
                const a = gpu.readbackTexture(outs[0])!.data
                const c = gpu.readbackTexture(outs[2])!.data
                let differing = 0
                for (let i = 0; i < a.length; i += 4) if (a[i] !== c[i]) differing++
                expect(differing).toBeGreaterThan(a.length / 4 * 0.5)
            } finally {
                for (const o of outs) gpu.releaseTexture(o)
            }
        } finally {
            gpu.releaseTexture(src)
        }
    })
})
