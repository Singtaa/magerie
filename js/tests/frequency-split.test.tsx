// Frequency Split: a picture split into its broad light (a blur) and its
// detail, put back with each scaled. Pinned here: Base 1 and Detail 1 give the
// picture back; Base 0 flattens the broad light to the mean (a lit gradient
// becomes even while the fine marks stay); Detail 0 leaves only the blur's
// light; the Detail output is mid-grey on a flat picture and carries the
// marks; Base is the Blur node's output; every output pixel matches the CPU
// twin from the read-back blur and mean; Luma keeps each pixel's colour;
// transparent pixels are left; Edges wrap keeps a tiling input tiling.

import { describe, describeIf, test, expect, readTexture } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { NodeOutput, PortOutput } from "../src/pipeline"
import type { FrequencySplitParams } from "../src/node-types"
import { getNodeRegistry } from "../src/nodes"
import { frequencySplitPixel } from "../src/nodes/filters/frequencySplit/core"

const W = 96, H = 64

/** A warm surface lit from the left (a broad ramp) with fine painted marks:
 *  a 4 px checker of +-0.06 on the value. */
function litMarks(): Uint8Array {
    const px = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            const light = 0.25 + 0.5 * (x / (W - 1))
            const mark = ((x >> 2) + (y >> 2)) % 2 === 0 ? 0.06 : -0.06
            const v = light + mark
            px[i] = Math.round(255 * Math.min(1, v * 1.2))
            px[i + 1] = Math.round(255 * v)
            px[i + 2] = Math.round(255 * v * 0.7)
            px[i + 3] = 255
        }
    }
    return px
}

function upload(px: Uint8Array): string {
    return magerie.gpu!.createTextureFromRGBA(px, W, H)
}

function imageInput(textureId: string, tiles = false): NodeOutput {
    return { type: "image", handle: { id: textureId, isGPU: true, textureId, width: W, height: H, refCount: 1, tiles } } as NodeOutput
}

type Outs = { image: Uint8Array; base: Uint8Array; detail: Uint8Array; tiles: boolean }

async function run(src: string, p: Partial<FrequencySplitParams>, tiles = false): Promise<Outs> {
    const def = getNodeRegistry().get("frequencySplit")!
    const gpu = createGPUContext()!
    const ctx = createMockContext({ nodeId: "fs", gpu, getInput: (id: string) => (id === "in-image" ? imageInput(src, tiles) : null) })
    const outs: PortOutput[] = await def.execute({ ...def.getDefaultParams!(), ...p }, ctx)
    const read = (port: string) => {
        const o = outs.find(x => x.portId === port)!.output
        if (o.type !== "image" || !o.handle.isGPU) throw new Error(`${port}: ${JSON.stringify(o)}`)
        const px = new Uint8Array(readTexture(o.handle.textureId).data)
        gpu.releaseTexture(o.handle.textureId)
        return { px, tiles: o.handle.tiles === true }
    }
    const image = read("out-image")
    return { image: image.px, base: read("out-base").px, detail: read("out-detail").px, tiles: image.tiles }
}

const luma = (px: Uint8Array, i: number) => (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255

/** The mean luma of a column band, away from the top and bottom edges. */
function bandLuma(px: Uint8Array, x0: number, x1: number): number {
    let s = 0, n = 0
    for (let y = 8; y < H - 8; y++) for (let x = x0; x < x1; x++) { s += luma(px, (y * W + x) * 4); n++ }
    return s / n
}

/** How far vertically neighbouring 4 px cells differ: the fine marks'
 *  strength. Vertical, so the left-to-right light does not count. */
function markStrength(px: Uint8Array): number {
    let s = 0, n = 0
    for (let y = 16; y < H - 20; y += 4) {
        for (let x = 16; x < W - 16; x += 4) {
            s += Math.abs(luma(px, ((y + 1) * W + x) * 4) - luma(px, ((y + 5) * W + x) * 4)); n++
        }
    }
    return s / n
}

describe("Frequency Split: registration", () => {
    test("is registered with Image, Base and Detail outputs", () => {
        const def = getNodeRegistry().get("frequencySplit")
        expect(def?.displayName).toBe("Frequency Split")
        expect(def?.ports.outputs.map(p => p.id).join(",")).toBe("out-image,out-base,out-detail")
    })
})

describeIf(isGPUAvailable(), "Frequency Split: the picture", () => {
    test("Base 100% and Detail 100% give the picture back", async () => {
        const src = litMarks()
        const a = upload(src)
        try {
            for (const channels of ["luma", "rgb"] as const) {
                const out = await run(a, { channels })
                let worst = 0
                for (let i = 0; i < src.length; i++) worst = Math.max(worst, Math.abs(out.image[i] - src[i]))
                expect(worst).toBeLessThanOrEqual(2)
            }
        } finally {
            magerie.gpu!.releaseTexture(a)
        }
    })

    test("Base 0% flattens the light to the mean and keeps the marks", async () => {
        const src = litMarks()
        const a = upload(src)
        try {
            const out = await run(a, { base: 0, radius: 12 })
            // Before: the left band is far darker than the right.
            expect(bandLuma(src, W - 24, W - 8) - bandLuma(src, 8, 24)).toBeGreaterThan(0.25)
            // After: within a few percent.
            expect(Math.abs(bandLuma(out.image, W - 24, W - 8) - bandLuma(out.image, 8, 24))).toBeLessThan(0.06)
            // The marks are as strong as they were.
            expect(Math.abs(markStrength(out.image) - markStrength(src))).toBeLessThan(0.02)
            expect(markStrength(src)).toBeGreaterThan(0.08)
        } finally {
            magerie.gpu!.releaseTexture(a)
        }
    })

    test("Detail 0% leaves only the broad light; the Detail output carries the marks about mid-grey", async () => {
        const a = upload(litMarks())
        try {
            const out = await run(a, { detail: 0, radius: 12 })
            expect(markStrength(out.image)).toBeLessThan(0.02)
            const full = await run(a, { radius: 12 })
            expect(Math.abs(bandLuma(full.detail, 16, W - 16) - 0.5)).toBeLessThan(0.03)
            expect(markStrength(full.detail)).toBeGreaterThan(0.08)
            // The Detail output is grey in Luma mode.
            const i = (32 * W + 40) * 4
            expect(Math.abs(full.detail[i] - full.detail[i + 2])).toBeLessThanOrEqual(1)
        } finally {
            magerie.gpu!.releaseTexture(a)
        }
    })

    test("Base is the Blur node's output at the same radius", async () => {
        const a = upload(litMarks())
        const def = getNodeRegistry().get("blur")!
        const gpu = createGPUContext()!
        try {
            const out = await run(a, { radius: 10 })
            const ctx = createMockContext({ nodeId: "b", gpu, getInput: (id: string) => (id === "in-image" ? imageInput(a) : null) })
            const [b] = await def.execute({ ...def.getDefaultParams!(), radius: 10 }, ctx)
            if (b.output.type !== "image" || !b.output.handle.isGPU) throw new Error("blur failed")
            const blur = new Uint8Array(readTexture(b.output.handle.textureId).data)
            gpu.releaseTexture(b.output.handle.textureId)
            let worst = 0
            for (let i = 0; i < blur.length; i++) worst = Math.max(worst, Math.abs(out.base[i] - blur[i]))
            expect(worst).toBeLessThanOrEqual(1)
        } finally {
            gpu.releaseTexture(a)
        }
    })

    test("every pixel of both pictures matches the CPU twin, in both modes", async () => {
        const src = litMarks()
        const a = upload(src)
        try {
            for (const channels of ["luma", "rgb"] as const) {
                const out = await run(a, { channels, base: 0.4, detail: 1.8, radius: 9 })
                // The mean of the blur, as the node's two box steps would give it.
                const m = [0, 1, 2].map(c => { let s = 0; for (let i = c; i < out.base.length; i += 4) s += out.base[i]; return s / (W * H) / 255 }) as [number, number, number]
                let worstImage = 0, worstDetail = 0
                for (let i = 0; i < src.length; i += 4) {
                    const s = [src[i] / 255, src[i + 1] / 255, src[i + 2] / 255] as [number, number, number]
                    const b = [out.base[i] / 255, out.base[i + 1] / 255, out.base[i + 2] / 255] as [number, number, number]
                    const wi = frequencySplitPixel(s, b, m, 0.4, 1.8, channels === "rgb", false)
                    const wd = frequencySplitPixel(s, b, m, 0.4, 1.8, channels === "rgb", true)
                    for (let c = 0; c < 3; c++) {
                        worstImage = Math.max(worstImage, Math.abs(out.image[i + c] / 255 - wi[c]))
                        worstDetail = Math.max(worstDetail, Math.abs(out.detail[i + c] / 255 - wd[c]))
                    }
                }
                // The blur read back is 8-bit, as is the output: a step or two.
                expect(worstImage).toBeLessThan(0.025)
                expect(worstDetail).toBeLessThan(0.025)
            }
        } finally {
            magerie.gpu!.releaseTexture(a)
        }
    })

    test("Luma keeps each pixel's colour; transparent pixels are left", async () => {
        const src = litMarks()
        for (let i = 0; i < 6 * 4; i += 4) { src[i] = 0; src[i + 1] = 0; src[i + 2] = 0; src[i + 3] = 0 }
        const a = upload(src)
        try {
            const out = await run(a, { base: 0, detail: 2 })
            for (let i = 0; i < 6 * 4; i++) expect(out.image[i]).toBe(0)
            // Still warm: red over green over blue, as the source.
            const i = (32 * W + 48) * 4
            expect(out.image[i]).toBeGreaterThan(out.image[i + 1])
            expect(out.image[i + 1]).toBeGreaterThan(out.image[i + 2])
            // Liveness: the picture did change.
            let moved = 0
            for (let k = 0; k < src.length; k++) moved = Math.max(moved, Math.abs(out.image[k] - src[k]))
            expect(moved).toBeGreaterThan(20)
        } finally {
            magerie.gpu!.releaseTexture(a)
        }
    })

    test("Edges: a tiling input stays tiling, and its blur reads round the edge", async () => {
        const a = upload(litMarks())
        try {
            const wrapped = await run(a, { radius: 12 }, true)
            expect(wrapped.tiles).toBe(true)
            const clamped = await run(a, { radius: 12, edges: "clamp" }, true)
            expect(clamped.tiles).toBe(false)
            // Wrapping, the left column's blur sees the bright right edge.
            const left = (H / 2 * W) * 4
            expect(wrapped.base[left]).toBeGreaterThan(clamped.base[left] + 10)
        } finally {
            magerie.gpu!.releaseTexture(a)
        }
    })
})
