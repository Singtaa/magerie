// Old-vs-new kernel parity harness for the single-source node-shader sweep.
//
// A converted kernel (js/src/nodes/_kernel.ts defineFilterKernel) must render
// byte-identical pixels to the hand-written source it replaced: the emitted
// MSL against the retired MSL on Mac, the emitted HLSL against the retired
// HLSL on Windows. Each sweep batch keeps its retired sources VERBATIM in its
// own test file and drives them through this harness, so the reference can
// never drift with the emitter.
//
// Usage (one describeIf per dialect, platform-gated; see
// js/tests/kernel-single-source.test.tsx for the pilot):
//
//     runKernelParityCases("msl", [{ label, oldSource: OLD_X_MSL, newSource: X_KERNEL.msl, params: [..4], uniforms?, extraInputs?, outputFormat? }])
//
// Every case is liveness-gated (both readbacks non-empty and not all zero,
// and old !== new source text) so a vacuous pass is impossible.

import { expect, test, readTexture } from "../framework"

export const PARITY_W = 32
export const PARITY_H = 32

export interface KernelParityCase {
    label: string
    /** The retired hand-written source, verbatim. */
    oldSource: string
    /** The emitted source (kernel.msl or kernel.hlsl). */
    newSource: string
    params: [number, number, number, number]
    uniforms?: number[]
    /** Extra input textures for slots t3+ as RGBA byte buffers (PARITY_W x
     *  PARITY_H each); built and released per case. */
    extraInputs?: Uint8Array[]
    /** The `outputFormat` argument of compileAndRunShader, when the node
     *  uses one (ShaderOutputFormat.RGBA16F / RGBA32F). */
    outputFormat?: number
    /** Custom input pixels; default is the alpha gradient below. */
    input?: Uint8Array
    /** Output size when the node renders at a size other than the input. */
    width?: number
    height?: number
}

export function gpu(): NonNullable<typeof magerie.gpu> {
    if (!magerie.gpu) throw new Error("magerie.gpu unavailable inside a GPU-gated suite")
    return magerie.gpu
}

/** Deterministic RGBA input: horizontal red ramp, vertical green ramp, blue
 *  checker, alpha ramp with a fully transparent first column and a fully
 *  opaque last row, so premultiply/unpremultiply, edge sampling and
 *  alpha-dependent branches all get exercised. */
export function gradientInput(w = PARITY_W, h = PARITY_H): Uint8Array {
    const data = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4
            data[i] = Math.round((x / (w - 1)) * 255)
            data[i + 1] = Math.round((y / (h - 1)) * 255)
            data[i + 2] = ((x >> 2) + (y >> 2)) % 2 === 0 ? 40 : 220
            data[i + 3] = x === 0 ? 0 : y === h - 1 ? 255 : Math.round(((x + y) / (w + h - 2)) * 255)
        }
    }
    return data
}

/** A second deterministic pattern for extra inputs (t3+): diagonal stripes
 *  with a mid alpha. */
export function stripeInput(w = PARITY_W, h = PARITY_H, phase = 0): Uint8Array {
    const data = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4
            const s = ((x + y + phase) % 8) < 4 ? 200 : 60
            data[i] = s
            data[i + 1] = 255 - s
            data[i + 2] = Math.round((x / (w - 1)) * 255)
            data[i + 3] = 160
        }
    }
    return data
}

export function runKernelSource(source: string, inputId: string, c: KernelParityCase, extraIds: string[]): Uint8Array {
    const w = c.width ?? PARITY_W
    const h = c.height ?? PARITY_H
    const res = gpu().compileAndRunShader!(
        source, inputId, w, h,
        c.params[0], c.params[1], c.params[2], c.params[3],
        extraIds.length ? extraIds : undefined, c.uniforms, c.outputFormat,
    )
    if (!res || !res.textureId) throw new Error(`${c.label}: shader failed: ${res?.error ?? "no result"}`)
    const rb = readTexture(res.textureId)
    gpu().releaseTexture(res.textureId)
    return rb.data
}

export function expectByteIdentical(label: string, a: Uint8Array, b: Uint8Array): void {
    expect(a.length > 0).toBe(true)
    expect(a.length).toBe(b.length)
    expect(a.some(v => v !== 0)).toBe(true)
    expect(b.some(v => v !== 0)).toBe(true)
    let firstDiff = -1
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) { firstDiff = i; break }
    }
    if (firstDiff >= 0) {
        const px = Math.floor(firstDiff / 4)
        throw new Error(
            `${label}: readbacks differ at byte ${firstDiff} (pixel ${px % PARITY_W},${Math.floor(px / PARITY_W)} ` +
            `channel ${firstDiff % 4}): old=${a[firstDiff]} new=${b[firstDiff]}`,
        )
    }
    expect(firstDiff).toBe(-1)
}

/** Register one `test` per case inside the caller's describeIf block. */
export function runKernelParityCases(dialect: "msl" | "hlsl", cases: KernelParityCase[]): void {
    for (const c of cases) {
        test(`${c.label} (${dialect})`, () => {
            expect(c.oldSource !== c.newSource).toBe(true)
            const w = c.width ?? PARITY_W
            const h = c.height ?? PARITY_H
            const inputId = gpu().createTextureFromRGBA(c.input ?? gradientInput(), PARITY_W, PARITY_H)
            const extraIds = (c.extraInputs ?? []).map(px => gpu().createTextureFromRGBA(px, PARITY_W, PARITY_H))
            try {
                const a = runKernelSource(c.oldSource, inputId, c, extraIds)
                const b = runKernelSource(c.newSource, inputId, c, extraIds)
                expect(a.length).toBe(w * h * 4)
                expectByteIdentical(c.label, a, b)
            } finally {
                gpu().releaseTexture(inputId)
                for (const id of extraIds) gpu().releaseTexture(id)
            }
        })
    }
}
