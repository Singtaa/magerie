// #589 - ambientOcclusion's direction set must not be identical for every pixel.
//
// It traced N horizon directions at fixed angles, the same N for every pixel,
// so the sample pattern became visible IN the image: rounded SDF corners fanned
// into spokes on completely smooth, noise-free geometry.
//
// The probe is a CONE - radially symmetric by construction. Correct AO of a
// radially symmetric height field is also radially symmetric, so any variation
// around a ring at constant radius is the sampling pattern leaking through and
// nothing else. A rectangular or noisy probe could not make that distinction.

import { describe, test, expect, skip, missing } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { ambientOcclusionNode } from "../src/nodes/filters/ambientOcclusion"

declare const magerie: { gpu?: unknown }

/** A radially symmetric cone: bright at the centre, falling to black at the rim. */
function cone(gpu: NonNullable<ReturnType<typeof createGPUContext>>, n: number): string {
    const px = new Uint8Array(n * n * 4)
    const c = (n - 1) / 2
    const maxR = n / 2
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            const i = (y * n + x) * 4
            const r = Math.hypot(x - c, y - c)
            const v = Math.round(255 * Math.max(0, 1 - r / maxR))
            px[i] = v; px[i + 1] = v; px[i + 2] = v; px[i + 3] = 255
        }
    }
    return gpu.createTextureFromRGBA(px, n, n)
}

/**
 * Strength of the N-fold periodic component around a ring, relative to the
 * ring's total variation.
 *
 * Spokes from a FIXED direction set are periodic at exactly `numSamples` cycles
 * per revolution; per-pixel rotation replaces them with broadband noise. Raw
 * spread cannot tell those apart - both are "variation" - so this pulls out the
 * one DFT bin that only structured spokes can fill. Returns 0..1, where a high
 * value means the sample pattern is visible in the output.
 */
function foldStrength(
    gpu: NonNullable<ReturnType<typeof createGPUContext>>,
    texId: string, n: number, radius: number, fold: number, taps = 360,
): number {
    const rb = gpu.readbackTexture(texId)!
    const c = (n - 1) / 2
    const vals: number[] = []
    for (let i = 0; i < taps; i++) {
        const a = (i / taps) * Math.PI * 2
        const x = Math.round(c + Math.cos(a) * radius)
        const y = Math.round(c + Math.sin(a) * radius)
        vals.push(rb.data[(y * rb.width + x) * 4])
    }
    const mean = vals.reduce((p, v) => p + v, 0) / taps
    let re = 0, im = 0, energy = 0
    for (let i = 0; i < taps; i++) {
        const a = (i / taps) * Math.PI * 2
        const d = vals[i] - mean
        re += d * Math.cos(fold * a)
        im += d * Math.sin(fold * a)
        energy += d * d
    }
    if (energy < 1e-6) return 0
    // Amplitude of the fold-th harmonic against total ring energy.
    return Math.sqrt(re * re + im * im) / Math.sqrt(energy * taps / 2)
}

/** Mean around a ring - used only as a liveness gate. */
function ringMean(
    gpu: NonNullable<ReturnType<typeof createGPUContext>>,
    texId: string, n: number, radius: number, taps = 180,
): number {
    const rb = gpu.readbackTexture(texId)!
    const c = (n - 1) / 2
    let sum = 0
    for (let i = 0; i < taps; i++) {
        const a = (i / taps) * Math.PI * 2
        const x = Math.round(c + Math.cos(a) * radius)
        const y = Math.round(c + Math.sin(a) * radius)
        sum += rb.data[(y * rb.width + x) * 4]
    }
    return sum / taps
}

/** Run the AO node's real executor and return its output texture id. */
async function runAO(
    gpu: NonNullable<ReturnType<typeof createGPUContext>>,
    srcId: string, n: number, samples: number,
): Promise<string> {
    const outputs = await ambientOcclusionNode.execute(
        { radius: 20, intensity: 1.0, samples },
        {
            nodeId: "ao",
            getInput: () => ({
                type: "image" as const,
                handle: { id: "h", width: n, height: n, refCount: 1, textureId: srcId, isGPU: true as const },
            }),
            isCancelled: () => false,
            gpu,
            outputSize: { width: n, height: n },
        } as never,
    )
    const out = outputs[0].output
    if (out.type !== "image" || !out.handle.isGPU) throw new Error("AO produced no GPU output")
    return out.handle.textureId
}

describe("ambientOcclusion sampling (#589)", () => {
    test("a radially symmetric height gives radially symmetric occlusion", async () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const N = 256
        const src = cone(gpu, N)
        try {
            // Low sample count on purpose: 8 directions is where a fixed set
            // produces its most obvious 8-fold ripple. If the rotation works,
            // even this is smooth.
            const out = await runAO(gpu, src, N, 8)
            // Liveness gate: AO actually occluded something, so the harmonic
            // below is measured on a real signal and not a blank frame.
            expect(ringMean(gpu, out, N, 40)).toBeLessThan(250)

            for (const radius of [30, 50, 70]) {
                // The 8-fold component is what an 8-direction fixed set writes
                // into the image. Per-pixel rotation should leave it in the
                // noise floor.
                expect(foldStrength(gpu, out, N, radius, 8)).toBeLessThan(0.25)
            }
            gpu.releaseTexture(out)
        } finally {
            gpu.releaseTexture(src)
        }
    })

    test("raising the sample count does not have to rescue the pattern", async () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const N = 256
        const src = cone(gpu, N)
        try {
            // The old workaround was to push samples up. With per-pixel
            // rotation, 8 and 32 should land close together - if 8 is still
            // markedly worse, the rotation is not doing its job.
            const low = await runAO(gpu, src, N, 8)
            const high = await runAO(gpu, src, N, 32)
            // Neither should carry its own fold signature.
            expect(foldStrength(gpu, low, N, 50, 8)).toBeLessThan(0.25)
            expect(foldStrength(gpu, high, N, 50, 32)).toBeLessThan(0.25)
            gpu.releaseTexture(low); gpu.releaseTexture(high)
        } finally {
            gpu.releaseTexture(src)
        }
    })
})
