// Gradient Map's Luma option: where the output's light and dark come from.
//
// "gradient" is the ramp as painted, unchanged. "stops" moves each stop to
// its colour's own luma, so between the first and last stop the output's
// luma is the input's (luma is linear in RGB): a measured palette keeps the
// picture's values. "keep" puts the input's luma back on the ramp's colour
// exactly, the ramp giving only the hue and saturation; Alpha From Input
// rides in the same pass and transparent pixels stay transparent.

import { describe, describeIf, test, expect, readTexture } from "./framework"
import { createMockContext, createGPUImageInput } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext } from "../src/pipeline"
import { gradientMapNode } from "../src/nodes/filters/gradientMap"
import type { GradientMapParams } from "../src/node-types"

const W = 32
const H = 2

/** Row 0: an opaque grey ramp, 0..255. Row 1: a warm colour ramp at alpha
 *  160, premultiplied, the first pixel fully transparent. */
function rampTexture(gpu: GPUContext): string {
    const bytes = new Uint8Array(W * H * 4)
    for (let x = 0; x < W; x++) {
        const v = x / (W - 1)
        const g = Math.round(v * 255)
        bytes.set([g, g, g, 255], x * 4)
        const a = x === 0 ? 0 : 160
        const rgb = [Math.min(1, v * 1.15), v, v * 0.6]
        bytes.set([...rgb.map(c => Math.round(c * a)), a], (W + x) * 4)
    }
    return gpu.createTextureFromRGBA(bytes, W, H)
}

type Px = { r: number; g: number; b: number; a: number }

async function mapRamp(gpu: GPUContext, params: Partial<GradientMapParams>): Promise<Px[]> {
    const input = rampTexture(gpu)
    const src = createGPUImageInput(input, W, H)
    const out = await gradientMapNode.execute({ ...gradientMapNode.getDefaultParams!(), ...params } as GradientMapParams,
        createMockContext({ nodeId: "gm-luma", gpu, getInput: (id: string) => id === "in-image" ? src : null }))
    const o = out[0].output
    if (o.type !== "image" || !o.handle.isGPU) throw new Error(`no image: ${JSON.stringify(o)}`)
    const px = readTexture(o.handle.textureId)
    const got: Px[] = []
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) got.push(px.at(x, y))
    gpu.releaseTexture(o.handle.textureId)
    gpu.releaseTexture(input)
    return got
}

/** Straight luma of a premultiplied pixel, 0..1. */
const lumaOf = (p: Px) => p.a === 0 ? 0 : (0.299 * p.r + 0.587 * p.g + 0.114 * p.b) / p.a
/** Hue-ish: which channel leads. */
const leads = (p: Px) => (p.r >= p.g && p.r >= p.b ? "r" : p.g >= p.b ? "g" : "b")

// A palette whose stops sit at positions far from their own lumas: a dark
// blue at 0.5 and a pale yellow at 0.6, with deep red and light cyan at the ends.
const PALETTE = [
    { position: 0, color: "#5a0f0f" },
    { position: 0.5, color: "#1e2a78" },
    { position: 0.6, color: "#e8d878" },
    { position: 1, color: "#c8f0f0" },
]
// Two colours, blue to orange: a duotone that changes the hue.
const DUO = [{ position: 0, color: "#2040c0" }, { position: 1, color: "#ff9020" }]

describe("Gradient Map: Luma registration", () => {
    test("the Luma select, its default the ramp as painted", () => {
        const p = gradientMapNode.parameters.luma
        expect(p?.type).toBe("select")
        expect(gradientMapNode.getDefaultParams!().luma).toBe("gradient")
    })
})

describeIf(isGPUAvailable(), "Gradient Map: Luma", () => {
    test("From the gradient: the ramp as painted moves the value (the liveness for the two below)", async () => {
        const gpu = createGPUContext()!
        const got = await mapRamp(gpu, { colors: PALETTE, luma: "gradient" })
        let worst = 0
        for (let x = 0; x < W; x++) worst = Math.max(worst, Math.abs(lumaOf(got[x]) - x / (W - 1)))
        expect(worst).toBeGreaterThan(0.2)
    })

    test("Stops at their luma: between the darkest and lightest stop, the output's luma is the input's", async () => {
        const gpu = createGPUContext()!
        const got = await mapRamp(gpu, { colors: PALETTE, luma: "stops" })
        const lo = (0.299 * 0x5a + 0.587 * 0x0f + 0.114 * 0x0f) / 255
        const hi = (0.299 * 0xc8 + 0.587 * 0xf0 + 0.114 * 0xf0) / 255
        let checked = 0, worst = 0
        for (let x = 0; x < W; x++) {
            const v = x / (W - 1)
            if (v <= lo || v >= hi) continue
            worst = Math.max(worst, Math.abs(lumaOf(got[x]) - v)); checked++
        }
        expect(checked).toBeGreaterThan(15)
        expect(worst).toBeLessThan(0.012)
        // Outside the stops, the end colours.
        expect(got[0].r).toBe(0x5a)
        expect(got[W - 1].g).toBe(0xf0)
    })

    test("Keep the input's: every pixel's luma is the input's, and the duotone still sets the hue", async () => {
        const gpu = createGPUContext()!
        const kept = await mapRamp(gpu, { colors: DUO, luma: "keep" })
        const painted = await mapRamp(gpu, { colors: DUO, luma: "gradient" })
        let worst = 0
        for (let x = 0; x < W; x++) worst = Math.max(worst, Math.abs(lumaOf(kept[x]) - x / (W - 1)))
        expect(worst).toBeLessThan(0.012)
        // Dark end blue, light end orange, as the ramp: the hue is the ramp's.
        expect(leads(kept[6])).toBe("b")
        expect(leads(kept[W - 8])).toBe("r")
        expect(leads(painted[6])).toBe("b")
        // Liveness: the painted ramp's values differ from the input's.
        let moved = 0
        for (let x = 0; x < W; x++) moved = Math.max(moved, Math.abs(lumaOf(painted[x]) - x / (W - 1)))
        expect(moved).toBeGreaterThan(0.1)
    })

    test("Keep the input's on a semi-transparent picture: straight luma kept, alpha kept, a clear pixel stays clear", async () => {
        const gpu = createGPUContext()!
        const got = await mapRamp(gpu, { colors: DUO, luma: "keep" })
        const row = got.slice(W)
        expect(row[0].a).toBe(0)
        expect(row[0].r + row[0].g + row[0].b).toBe(0)
        let worst = 0
        for (let x = 4; x < W; x++) {
            const v = x / (W - 1)
            const want = 0.299 * Math.min(1, v * 1.15) + 0.587 * v + 0.114 * v * 0.6
            expect(row[x].a).toBe(160)
            worst = Math.max(worst, Math.abs(lumaOf(row[x]) - want))
        }
        expect(worst).toBeLessThan(0.02)
    })

    test("Keep the input's with Alpha From Input: the key in the same pass, as without Luma", async () => {
        const gpu = createGPUContext()!
        const keyed = await mapRamp(gpu, { colors: DUO, luma: "keep", alphaFromInput: "luma" })
        const plain = await mapRamp(gpu, { colors: DUO, luma: "gradient", alphaFromInput: "luma" })
        for (let x = 0; x < W; x += 5) expect(Math.abs(keyed[x].a - plain[x].a)).toBeLessThanOrEqual(1)
        expect(keyed[0].a).toBe(0)
        expect(keyed[W - 1].a).toBe(255)
        const alpha = await mapRamp(gpu, { colors: DUO, luma: "keep", alphaFromInput: "alpha" })
        expect(alpha[W + 0].a).toBe(0)
        expect(alpha[W + 9].a).toBe(160)
    })
})
