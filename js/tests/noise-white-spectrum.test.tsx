// White noise is white (#1251).
//
// The claim: the Noise node's White type has a flat power spectrum. Its
// strongest 2D FFT bin stays near what independent uniform values give
// (about ln(N) times the mean bin power, 12-15 at 512 x 512), with no
// spectral lines.
//
// The float hash it replaced, fract(p * 443.897...) with one mixing step,
// is a linear ramp on integer cells. Its neighbour correlation is near zero,
// so it looks right by eye, but the spectrum had lines at 75-90x mean power
// at 512 x 512 (400-570x at 960 x 960). Blur keeps the low end, so White into
// Blur, the obvious tileable gaussian noise, swung about 20% more seed to seed
// than a true white. The kernel now hashes with pcg3d (`hash` in the
// generateNoise kernel, MetalRenderer.mm + D2DRenderer.cpp).
//
// The byte baselines in kernel-parity pin the exact pixels; this file
// measures the property on the real GPU output.

import { describeIf, test, expect, readTexture } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"

const WHITE = 3
const N = 512
// Independent values: the top bin is the max of N*N/2 exponentials, about
// ln(131072) = 11.8x mean, and a bin above 25x has odds near 1e-6. The old
// hash's lines sat at 75-90x for every seed tried.
const MAX_PEAK_RATIO = 25

/** White noise, one value per pixel (scale = size, tiled), the red channel 0..255. */
function whiteNoise(seed: number): Float64Array {
    const gpu = createGPUContext()!
    const tex = gpu.createNoiseTexture(N, N, WHITE, N, seed, 1, 0.5, 0, 0, N, 0, { tile: true })
    try {
        return Float64Array.from(readTexture(tex).channel("r"))
    } finally {
        gpu.releaseTexture(tex)
    }
}

/** In-place radix-2 FFT of one row or column, stride `step` from `off`. */
function fft1(re: Float64Array, im: Float64Array, off: number, step: number): void {
    for (let i = 1, j = 0; i < N; i++) {
        let bit = N >> 1
        for (; j & bit; bit >>= 1) j ^= bit
        j ^= bit
        if (i < j) {
            const a = off + i * step, b = off + j * step
            let t = re[a]; re[a] = re[b]; re[b] = t
            t = im[a]; im[a] = im[b]; im[b] = t
        }
    }
    for (let len = 2; len <= N; len <<= 1) {
        const ang = -2 * Math.PI / len
        const wr = Math.cos(ang), wi = Math.sin(ang)
        for (let i = 0; i < N; i += len) {
            let cr = 1, ci = 0
            for (let k = 0; k < len / 2; k++) {
                const a = off + (i + k) * step, b = off + (i + k + len / 2) * step
                const xr = re[b] * cr - im[b] * ci
                const xi = re[b] * ci + im[b] * cr
                re[b] = re[a] - xr; im[b] = im[a] - xi
                re[a] += xr; im[a] += xi
                const nr = cr * wr - ci * wi
                ci = cr * wi + ci * wr
                cr = nr
            }
        }
    }
}

/** Strongest bin over mean bin power, mean removed, DC excluded. */
function peakRatio(v: Float64Array): number {
    let mean = 0
    for (let i = 0; i < v.length; i++) mean += v[i]
    mean /= v.length
    const re = new Float64Array(v.length)
    const im = new Float64Array(v.length)
    for (let i = 0; i < v.length; i++) re[i] = v[i] - mean
    for (let y = 0; y < N; y++) fft1(re, im, y * N, 1)
    for (let x = 0; x < N; x++) fft1(re, im, x, N)
    let sum = 0, peak = 0
    for (let i = 1; i < v.length; i++) {
        const p = re[i] * re[i] + im[i] * im[i]
        sum += p
        if (p > peak) peak = p
    }
    return peak / (sum / (v.length - 1))
}

describeIf(isGPUAvailable(), "White noise spectrum (#1251)", () => {
    for (const seed of [91, 42]) {
        test(`seed ${seed}: no spectral line, values centred on 0.5`, () => {
            const v = whiteNoise(seed)
            let mean = 0
            for (let i = 0; i < v.length; i++) mean += v[i]
            mean /= v.length * 255
            const ratio = peakRatio(v)
            console.log(`[white-spectrum] seed ${seed}: peak bin ${ratio.toFixed(1)}x mean, value mean ${mean.toFixed(4)}`)
            expect(mean).toBeGreaterThan(0.49)
            expect(mean).toBeLessThan(0.51)
            expect(ratio).toBeLessThan(MAX_PEAK_RATIO)
        })
    }
})
