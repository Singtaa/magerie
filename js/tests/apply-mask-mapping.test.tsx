// applyMask and applyComposite read the mask / overlay pixel that sits under
// each output pixel (#1076).
//
// Both kernels map an output pixel g to the second texture as
// uint(g / W * w2) in float. With the same size (w2 = W), g / W * W can round
// just below g, and the truncation reads g - 1: one column (or row) to the
// left at some widths and not others. On the Mac GPU it hit 7 columns at
// W = 49 and 39 at W = 97, and none at 22, 160, 333, 1000 or 1920, which
// stay here as guards. A mask or overlay of 1-pixel stripes makes every
// shifted read visible.
//
// Inputs are built the way a canvas's are (createBlankTexture, then a normal
// blit of the bytes), so D2D runs the compute kernel, not the CPU fallback a
// createTextureFromRGBA input could send it to (#801).

import { describeIf, test, expect } from "./framework"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"

const SIZES = [22, 49, 97, 160, 333, 1000, 1920]

/** A compute-capable texture holding `bytes` (straight RGBA, opaque here). */
function gpuTexture(gpu: GPUContext, bytes: Uint8Array, w: number, h: number): string {
    const src = gpu.createTextureFromRGBA(bytes, w, h)
    const dest = gpu.createBlankTexture(w, h, 0, 0, 0, 0)
    gpu.blitTexture(dest, src, 0, 0, 0, 0, w, h, 0, 1)
    gpu.releaseTexture(src)
    return dest
}

/** `n` stripes along x (`alongX`) or y: white at odd indices, black at even. */
function stripes(w: number, h: number, alongX: boolean, alpha: (on: boolean) => number): Uint8Array {
    const bytes = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const on = (alongX ? x : y) % 2 === 1
            const i = (y * w + x) * 4
            const v = on ? 255 : 0
            bytes[i] = v; bytes[i + 1] = v; bytes[i + 2] = v; bytes[i + 3] = alpha(on)
        }
    }
    return bytes
}

/** The stripe indices whose output does not match its own stripe. */
function offStripes(data: Uint8Array, w: number, h: number, alongX: boolean, onValue: (i: number) => number, offValue: (i: number) => number): number[] {
    const off: number[] = []
    const n = alongX ? w : h
    for (let k = 0; k < n; k++) {
        const i = (alongX ? k : k * w) * 4
        const want = k % 2 === 1 ? onValue(i) : offValue(i)
        if (Math.abs(data[i + 3] - want) > 1) off.push(k)
    }
    return off
}

function report(rows: { size: number; axis: string; off: number[] }[]): string {
    const bad = rows.filter(r => r.off.length > 0)
    return bad.length === 0 ? "none"
        : bad.map(r => `${r.axis}=${r.size}: ${r.off.length} (first ${r.off.slice(0, 4).join(", ")})`).join("; ")
}

describeIf(isGPUAvailable(), "applyMask / applyComposite: each pixel reads its own mask or overlay pixel (#1076)", () => {
    test("applyMask with a same-size mask", () => {
        const gpu = createGPUContext()!
        const rows: { size: number; axis: string; off: number[] }[] = []
        for (const size of SIZES) {
            for (const alongX of [true, false]) {
                const w = alongX ? size : 2, h = alongX ? 2 : size
                const input = gpu.createBlankTexture(w, h, 1, 1, 1, 1)
                const mask = gpuTexture(gpu, stripes(w, h, alongX, () => 255), w, h)
                const out = gpu.applyMask(input, mask, false)
                const rb = gpu.readbackTexture(out)!
                // White input times the mask's luminance: alpha 255 on a white
                // stripe, 0 on a black one.
                rows.push({ size, axis: alongX ? "W" : "H", off: offStripes(rb.data, w, h, alongX, () => 255, () => 0) })
                for (const t of [input, mask, out]) gpu.releaseTexture(t)
            }
        }
        expect(`mask stripes read off: ${report(rows)}`).toBe("mask stripes read off: none")
    })

    test("applyComposite with a same-size overlay", () => {
        const gpu = createGPUContext()!
        const rows: { size: number; axis: string; off: number[] }[] = []
        for (const size of SIZES) {
            for (const alongX of [true, false]) {
                const w = alongX ? size : 2, h = alongX ? 2 : size
                // A half-transparent base under an overlay that is opaque on odd
                // stripes and clear on even ones: alpha 255 where the overlay
                // covers, the base's 128 where it does not.
                const base = gpu.createBlankTexture(w, h, 0.2, 0.4, 0.6, 128 / 255)
                const overlay = gpuTexture(gpu, stripes(w, h, alongX, on => on ? 255 : 0), w, h)
                const out = gpu.applyComposite(base, overlay)
                const rb = gpu.readbackTexture(out)!
                rows.push({ size, axis: alongX ? "W" : "H", off: offStripes(rb.data, w, h, alongX, () => 255, () => 128) })
                for (const t of [base, overlay, out]) gpu.releaseTexture(t)
            }
        }
        expect(`overlay stripes read off: ${report(rows)}`).toBe("overlay stripes read off: none")
    })
})
