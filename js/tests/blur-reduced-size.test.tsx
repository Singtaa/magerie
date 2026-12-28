// A large-radius Blur runs at a reduced size (src/core/renderer/BlurPlan.h):
// past sigma 12 (radius 36) the picture is boxed down, blurred small and brought back with a
// cubic B-spline. This holds it to the full-size separable Gaussian, the JS
// kernel in nodes/_gaussianBlur.ts given the native sigma (r / 3) and extent
// (ceil r), on a picture with the worst detail for it: per-pixel noise, a hard
// step, a bright line along the edge and a half-transparent block.

import { describe, test, expect, skip, missing } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { ShaderOutputFormat } from "../src/nodes"
import { GAUSSIAN_KERNEL } from "../src/nodes/_gaussianBlur"

declare const magerie: { gpu?: unknown }

type GPU = NonNullable<ReturnType<typeof createGPUContext>>

const N = 512

function testPicture(gpu: GPU): string {
    const px = new Uint8Array(N * N * 4)
    let seed = 12345
    const rand = () => {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
        return (seed >>> 16) & 255
    }
    for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
            const i = (y * N + x) * 4
            const noise = rand()
            const step = x < N / 2 ? 40 : 215
            const v = x === 0 ? 255 : (step + noise) >> 1
            px[i] = v
            px[i + 1] = (v * 3 + noise) >> 2
            px[i + 2] = y < N / 3 ? 255 - v : v
            px[i + 3] = x > N * 0.6 && y > N * 0.6 ? 128 : 255
        }
    }
    const tex8 = gpu.createTextureFromRGBA(px, N, N)
    // A float copy, so the comparison is not about 8-bit rounding.
    const copy = gpu.compileAndRunShader!(GAUSSIAN_KERNEL.forPlatform(false), tex8, N, N, 0, 0, 0.5, 0,
        undefined, undefined, ShaderOutputFormat.RGBA32F)
    gpu.releaseTexture(tex8)
    return copy!.textureId
}

function reference(gpu: GPU, src: string, radius: number, wrap: boolean): string {
    const kernel = GAUSSIAN_KERNEL.forPlatform(wrap)
    const extent = Math.ceil(radius)
    const sigma = radius / 3
    const a = gpu.compileAndRunShader!(kernel, src, N, N, extent, 0, sigma, 0, undefined, undefined, ShaderOutputFormat.RGBA32F)
    const b = gpu.compileAndRunShader!(kernel, a!.textureId, N, N, extent, 1, sigma, 0, undefined, undefined, ShaderOutputFormat.RGBA32F)
    gpu.releaseTexture(a!.textureId)
    return b!.textureId
}

interface Diff { max: number; mean: number; slope: number }

/** A float texture's texels; throws where the run has no float readback. */
function floats(gpu: GPU, id: string): Float32Array {
    const read = gpu.readbackTextureFloat
    if (!read) throw new Error("blur-reduced-size: this run has no float readback")
    const rb = read.call(gpu, id)
    if (!rb) throw new Error(`blur-reduced-size: no texture ${id}`)
    return rb.data
}

/** Largest and mean difference over every channel, and the largest
 *  difference in the step from one pixel to the next along a row (a grid
 *  from the resampling would show there first, as lit-height ripple). */
function compare(gpu: GPU, a: string, b: string): Diff {
    const da = floats(gpu, a)
    const db = floats(gpu, b)
    let max = 0, sum = 0, slope = 0
    for (let i = 0; i < da.length; i++) {
        const d = Math.abs(da[i] - db[i])
        if (d > max) max = d
        sum += d
        if ((i >> 2) % N > 0) {
            const s = Math.abs((da[i] - da[i - 4]) - (db[i] - db[i - 4]))
            if (s > slope) slope = s
        }
    }
    return { max, mean: sum / da.length, slope }
}

const fmt = (d: Diff) => `max ${(d.max * 255).toFixed(3)}/255 mean ${(d.mean * 255).toFixed(4)}/255 slope ${(d.slope * 255).toFixed(4)}/255`

describe("Blur past sigma 12 runs at a reduced size and matches the full-size blur", () => {
    test("under one 8-bit level from the full-size Gaussian, clamped and wrapped", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const src = testPicture(gpu)
        try {
            // Radius 33 stays full size: it pins the reference to the native kernel.
            for (const wrap of [false, true]) {
                const nat = gpu.applyBlur(src, 33, 2, wrap)
                const ref = reference(gpu, src, 33, wrap)
                const d = compare(gpu, nat, ref)
                console.log(`[blur-reduced] r33 wrap=${wrap} (full size) ${fmt(d)}`)
                expect(d.max).toBeLessThan(1e-5)
                gpu.releaseTexture(nat)
                gpu.releaseTexture(ref)
            }
            const results: Diff[] = []
            for (const wrap of [false, true]) {
                for (const radius of [36, 60, 100, 300]) {
                    const nat = gpu.applyBlur(src, radius, 2, wrap)
                    const ref = reference(gpu, src, radius, wrap)
                    const d = compare(gpu, nat, ref)
                    console.log(`[blur-reduced] r${radius} wrap=${wrap} ${fmt(d)}`)
                    results.push(d)
                    gpu.releaseTexture(nat)
                    gpu.releaseTexture(ref)
                }
            }
            for (const d of results) {
                // Liveness: the reduced path ran (the full-size one is exact).
                expect(d.mean).toBeGreaterThan(1e-6)
                expect(d.max * 255).toBeLessThan(1)
                expect(d.slope * 255).toBeLessThan(0.05)
            }
        } finally {
            gpu.releaseTexture(src)
        }
    })

    test("an 8-bit picture stays 8-bit and within a level of the full-size blur", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const px = new Uint8Array(N * N * 4)
        for (let i = 0; i < px.length; i += 4) {
            const x = (i >> 2) % N
            px[i] = px[i + 1] = px[i + 2] = x < N / 2 ? 0 : 255
            px[i + 3] = 255
        }
        const src = gpu.createTextureFromRGBA(px, N, N)
        const nat = gpu.applyBlur(src, 100, 2)
        const ref = reference(gpu, src, 100, false)
        try {
            const a = gpu.readbackTexture(nat)!.data
            const b = floats(gpu, ref)
            let max = 0
            for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i] - b[i] * 255))
            console.log(`[blur-reduced] 8-bit step r100 max ${max.toFixed(3)} levels`)
            // Half a level of rounding plus under one of difference.
            expect(max).toBeLessThan(1.5)
            expect(gpu.readbackTexture(nat)!.width).toBe(N)
        } finally {
            gpu.releaseTexture(src)
            gpu.releaseTexture(nat)
            gpu.releaseTexture(ref)
        }
    })
})

// Below radius 36 the blur runs full size through the tiled pass (BlurPlan.h:
// groups staging their strip in threadgroup memory; on Metal the second pass
// runs in place, walking each column in 256-cell chunks). Its edges are the
// risk: a picture that is no multiple of the group, a reach wider than the
// picture itself, a column of several chunks, clamped and wrapped.
describe("Blur's tiled pass matches the per-tap Gaussian at any size and edge rule", () => {
    test("odd sizes, a reach past the picture, clamped and wrapped", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const copy = GAUSSIAN_KERNEL.forPlatform(false)
        let worst = 0
        let runs = 0
        for (const [w, h] of [[77, 45], [5, 130], [200, 64], [40, 530]]) {
            const px = new Uint8Array(w * h * 4)
            for (let i = 0; i < px.length; i++) px[i] = (Math.imul(i + 1, 2654435761) >>> 24) & 255
            const tex8 = gpu.createTextureFromRGBA(px, w, h)
            const src = gpu.compileAndRunShader!(copy, tex8, w, h, 0, 0, 0.5, 0, undefined, undefined, ShaderOutputFormat.RGBA32F)!.textureId
            gpu.releaseTexture(tex8)
            for (const wrap of [false, true]) {
                const kernel = GAUSSIAN_KERNEL.forPlatform(wrap)
                // 1.5: the reference floors sigma at 0.5 (_gaussianBlur.ts), native at 0.1.
                for (const radius of [1.5, 2.5, 8, 33, 35]) {
                    const nat = gpu.applyBlur(src, radius, 2, wrap)
                    const a = gpu.compileAndRunShader!(kernel, src, w, h, Math.ceil(radius), 0, radius / 3, 0, undefined, undefined, ShaderOutputFormat.RGBA32F)!.textureId
                    const ref = gpu.compileAndRunShader!(kernel, a, w, h, Math.ceil(radius), 1, radius / 3, 0, undefined, undefined, ShaderOutputFormat.RGBA32F)!.textureId
                    gpu.releaseTexture(a)
                    const da = floats(gpu, nat)
                    const db = floats(gpu, ref)
                    expect(da.length).toBe(w * h * 4)
                    let max = 0
                    for (let i = 0; i < da.length; i++) max = Math.max(max, Math.abs(da[i] - db[i]))
                    if (max >= 1e-5) console.log(`[blur-tiled] ${w}x${h} r${radius} wrap=${wrap} max ${(max * 255).toFixed(4)}/255`)
                    worst = Math.max(worst, max)
                    runs++
                    gpu.releaseTexture(nat)
                    gpu.releaseTexture(ref)
                }
            }
            gpu.releaseTexture(src)
        }
        console.log(`[blur-tiled] ${runs} runs, worst ${(worst * 255).toFixed(5)}/255`)
        expect(runs).toBe(40)
        expect(worst).toBeLessThan(1e-5)
    })
})
