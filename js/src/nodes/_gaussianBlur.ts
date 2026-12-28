// Bevel's soft pillow, and normalMap's pre-smooth, so last-bit height noise
// is not differentiated into visible ripple. Format-preserving: a 16F height
// stays 16F. Channel-wise, so colour inputs work too. `wrap` reads round
// the edge (a tiling image, Edges in _edges.ts); the default clamps.

import type { GPUContext } from "../pipeline"
import { defineFilterKernel } from "./_kernel"
import { ShaderOutputFormat } from "./shaderOutputFormat"
import { edgeIndex } from "./_edges"

export const GAUSSIAN_KERNEL = defineFilterKernel({
    name: "gaussianBlurSeparable",
    edges: true,
    body: `
    int w = int(OUT_W);
    int h = int(OUT_H);
    int radius = int(params.x + 0.5);
    int axis = int(params.y + 0.5);        // 0 = horizontal, 1 = vertical
    float sigma = max(params.z, 0.5);
    float4 acc = float4(0.0, 0.0, 0.0, 0.0);
    float wsum = 0.0;
    for (int i = -radius; i <= radius; i++) {
        int2 sp = EDGE_COORD(int2(int(gid.x) + (axis == 0 ? i : 0), int(gid.y) + (axis == 0 ? 0 : i)), w, h);
        float weight = exp(-float(i * i) / (2.0 * sigma * sigma));
        acc += READ_INPUT(uint2(sp)) * weight;
        wsum += weight;
    }
    WRITE_OUTPUT(acc / wsum);`,
})

/** The radius covers ~2 sigma. */
function gaussianSigma(radius: number): number {
    return Math.max(radius / 2, 0.5)
}

/** A new texture the caller owns; the input is NOT released. null on
 *  failure, and for a radius below 1 (the caller keeps its input). format:
 *  both passes' storage (RGBA32F keeps a value a later cut amplifies). */
export function applyGaussianBlur(
    gpu: GPUContext,
    texId: string,
    w: number,
    h: number,
    radius: number,
    wrap = false,
    format: number = ShaderOutputFormat.MatchInput,
): string | null {
    if (radius < 1 || !gpu.compileAndRunShader) return null
    const src = GAUSSIAN_KERNEL.forPlatform(wrap)
    const sigma = gaussianSigma(radius)
    const hPass = gpu.compileAndRunShader(src, texId, w, h, radius, 0, sigma, 0, undefined, undefined, format)
    if (!hPass?.textureId) return null
    const vPass = gpu.compileAndRunShader(src, hPass.textureId, w, h, radius, 1, sigma, 0, undefined, undefined, format)
    gpu.releaseTexture(hPass.textureId)
    return vPass?.textureId ?? null
}

/** RGBA8, the GPU math (clamped, or wrapped round). radius < 1 returns the input. */
export function gaussianBlurCPU(data: Uint8Array, w: number, h: number, radius: number, wrap = false): Uint8Array {
    if (radius < 1) return data
    return gaussianPasses(data, w, h, radius, wrap, v => Math.round(v), Uint8Array)
}

/** The float blur on the CPU: 0..1 values, as applyGaussianBlur with
 *  ShaderOutputFormat.RGBA32F. radius < 1: the input over 255. */
export function gaussianBlurCPUFloat(data: Uint8Array, w: number, h: number, radius: number, wrap = false): Float32Array {
    if (radius < 1) return Float32Array.from(data, v => v / 255)
    const unit = Float32Array.from(data, v => v / 255)
    return gaussianPasses(unit, w, h, radius, wrap, v => v, Float32Array)
}

function gaussianPasses<T extends Uint8Array | Float32Array>(data: Uint8Array | Float32Array, w: number, h: number, radius: number, wrap: boolean,
    store: (v: number) => number, Out: new (n: number) => T): T {
    const sigma = gaussianSigma(radius)
    const r = Math.round(radius)
    const weights: number[] = []
    let wsum = 0
    for (let i = -r; i <= r; i++) {
        const wt = Math.exp(-(i * i) / (2 * sigma * sigma))
        weights.push(wt)
        wsum += wt
    }
    const pass = (srcArr: Uint8Array | Float32Array, axis: 0 | 1): T => {
        const out = new Out(w * h * 4)
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let ar = 0, ag = 0, ab = 0, aa = 0
                for (let i = -r; i <= r; i++) {
                    const sx = axis === 0 ? edgeIndex(x + i, w, wrap) : x
                    const sy = axis === 0 ? y : edgeIndex(y + i, h, wrap)
                    const si = (sy * w + sx) * 4
                    const wt = weights[i + r]
                    ar += srcArr[si] * wt
                    ag += srcArr[si + 1] * wt
                    ab += srcArr[si + 2] * wt
                    aa += srcArr[si + 3] * wt
                }
                const oi = (y * w + x) * 4
                out[oi] = store(ar / wsum)
                out[oi + 1] = store(ag / wsum)
                out[oi + 2] = store(ab / wsum)
                out[oi + 3] = store(aa / wsum)
            }
        }
        return out
    }
    return pass(pass(data, 0), 1)
}
