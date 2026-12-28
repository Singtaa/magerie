// Biome Map: a colour from height (across) and wetness (up) through a 2D chart.
//
// The chart is the three rows (Dry, Damp, Wet) built into a 256 x 3 picture,
// or any picture wired to Chart, stretched over the unit square: height 0 at
// the left, 1 at the right; wetness 0 at the bottom, 1 at the top. The kernel
// and its CPU twin (renderBiomeMapCPU) must paint the same pixels.

import { describe, describeIf, test, expect, readTexture } from "./framework"
import { createMockContext, createGPUImageInput } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext } from "../src/pipeline"
import { biomeMapNode } from "../src/nodes/filters/biomeMap"
import { buildBiomeChart, renderBiomeMapCPU, BIOME_CHART_WIDTH } from "../src/nodes/filters/biomeMap"
import type { BiomeMapParams } from "../src/node-types"

const W = 64
const H = 8

type Px = { r: number; g: number; b: number; a: number }
type Pixels = { data: Uint8Array; width: number; height: number }

/** Height: a grey ramp left to right, the same on every row; the last
 *  column clear, to show a clear height gives a clear pixel. */
function heightPixels(): Pixels {
    const data = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const g = Math.round((x / (W - 2)) * 255)
            data.set(x === W - 1 ? [0, 0, 0, 0] : [g, g, g, 255], (y * W + x) * 4)
        }
    }
    return { data, width: W, height: H }
}

/** Wetness: black at the top row, white at the bottom, any size. */
function wetPixels(w: number, h: number): Pixels {
    const data = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        const g = Math.round((y / (h - 1)) * 255)
        for (let x = 0; x < w; x++) data.set([g, g, g, 255], (y * w + x) * 4)
    }
    return { data, width: w, height: h }
}

async function run(
    gpu: GPUContext, params: Partial<BiomeMapParams>, height: Pixels, wet: Pixels | null, chart: Pixels | null,
): Promise<{ at: (x: number, y: number) => Px; release: () => void }> {
    const tex = (p: Pixels) => gpu.createTextureFromRGBA(p.data, p.width, p.height)
    const ids = [tex(height), wet ? tex(wet) : "", chart ? tex(chart) : ""]
    const inputs: Record<string, ReturnType<typeof createGPUImageInput> | null> = {
        "in-height": createGPUImageInput(ids[0], height.width, height.height),
        "in-wetness": wet ? createGPUImageInput(ids[1], wet.width, wet.height) : null,
        "in-chart": chart ? createGPUImageInput(ids[2], chart.width, chart.height) : null,
    }
    const out = await biomeMapNode.execute({ ...biomeMapNode.getDefaultParams!(), ...params } as BiomeMapParams,
        createMockContext({ nodeId: "biome", gpu, getInput: (id: string) => inputs[id] ?? null }))
    const o = out[0].output
    if (o.type !== "image" || !o.handle.isGPU) throw new Error(`no image: ${JSON.stringify(o)}`)
    const px = readTexture(o.handle.textureId)
    return {
        at: (x, y) => px.at(x, y),
        release: () => { gpu.releaseTexture(o.handle.isGPU ? o.handle.textureId : ""); for (const id of ids) if (id) gpu.releaseTexture(id) },
    }
}

/** Largest channel difference between the GPU output and the CPU twin. */
function worstVsCPU(got: { at: (x: number, y: number) => Px }, cpu: Uint8Array): number {
    let worst = 0
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const p = got.at(x, y), i = (y * W + x) * 4
            worst = Math.max(worst, Math.abs(p.r - cpu[i]), Math.abs(p.g - cpu[i + 1]), Math.abs(p.b - cpu[i + 2]), Math.abs(p.a - cpu[i + 3]))
        }
    }
    return worst
}

describe("Biome Map: registration", () => {
    test("Height, Wetness and Chart in, one Image out; three rows and Borders", () => {
        expect(biomeMapNode.ports.inputs.map(p => p.id)).toEqual(["in-height", "in-wetness", "in-chart"])
        expect(biomeMapNode.ports.outputs.map(p => p.id)).toEqual(["out-image"])
        const d = biomeMapNode.getDefaultParams!()
        expect(d.dry.length).toBeGreaterThan(2)
        expect(d.borders).toBe("blend")
        expect(biomeMapNode.parameters.borders?.type).toBe("select")
    })

    test("the built chart: wet row on top, dry at the bottom, opaque", () => {
        const d = biomeMapNode.getDefaultParams!()
        const chart = buildBiomeChart(d, false)
        expect(chart.length).toBe(BIOME_CHART_WIDTH * 3 * 4)
        // Lowland (height 0.25): the wet row is greener than the dry row.
        const x = Math.round(0.25 * BIOME_CHART_WIDTH)
        const wet = (0 * BIOME_CHART_WIDTH + x) * 4, dry = (2 * BIOME_CHART_WIDTH + x) * 4
        expect(chart[wet + 1] - chart[wet]).toBeGreaterThan(chart[dry + 1] - chart[dry])
        expect(chart[wet + 3]).toBe(255)
    })
})

// The kernel held to its CPU twin on both platforms: one oracle.
// @js-twin filters/biomeMap
describeIf(isGPUAvailable(), "Biome Map: GPU", () => {
    test("same height, wet ground and dry ground get different colours", async () => {
        const gpu = createGPUContext()!
        const got = await run(gpu, {}, heightPixels(), wetPixels(W, H), null)
        const x = Math.round(0.25 * (W - 2))
        const dry = got.at(x, 0), wet = got.at(x, H - 1)
        // Dry lowland is tan (red leads), wet lowland is forest (green leads).
        expect(dry.r).toBeGreaterThan(dry.g - 10)
        expect(wet.g).toBeGreaterThan(wet.r + 20)
        expect(Math.abs(dry.r - wet.r) + Math.abs(dry.g - wet.g)).toBeGreaterThan(60)
        // The sea (height 0) is the same blue at every wetness.
        expect(got.at(0, 0)).toEqual(got.at(0, H - 1))
        // A clear height pixel stays clear.
        expect(got.at(W - 1, 3).a).toBe(0)
        got.release()
    })

    test("Blend and Sharp match the CPU twin", async () => {
        const gpu = createGPUContext()!
        const height = heightPixels(), wet = wetPixels(W, H)
        const d = biomeMapNode.getDefaultParams!()
        for (const borders of ["blend", "sharp"] as const) {
            const got = await run(gpu, { borders }, height, wet, null)
            const chart = { data: buildBiomeChart(d, borders === "sharp"), width: BIOME_CHART_WIDTH, height: 3 }
            expect(worstVsCPU(got, renderBiomeMapCPU(height, wet, chart, borders === "sharp"))).toBeLessThanOrEqual(1)
            got.release()
        }
    })

    test("Sharp: each wetness band is one row of the chart, no blend between", async () => {
        const gpu = createGPUContext()!
        const got = await run(gpu, { borders: "sharp" }, heightPixels(), wetPixels(W, H), null)
        const x = Math.round(0.25 * (W - 2))
        // Rows 0 and 1 (wetness 0, 1/7) both fall in the dry third.
        expect(got.at(x, 0)).toEqual(got.at(x, 1))
        got.release()
    })

    test("no Wetness wired: the Dry row, as a Gradient Map would", async () => {
        const gpu = createGPUContext()!
        const height = heightPixels()
        const got = await run(gpu, {}, height, null, null)
        const chart = { data: buildBiomeChart(biomeMapNode.getDefaultParams!(), false), width: BIOME_CHART_WIDTH, height: 3 }
        expect(worstVsCPU(got, renderBiomeMapCPU(height, null, chart, false))).toBeLessThanOrEqual(1)
        got.release()
    })

    test("a Chart picture replaces the rows: its corners are low-wet, high-wet, low-dry, high-dry", async () => {
        const gpu = createGPUContext()!
        // 2 x 2: top row red (low), green (high); bottom row blue (low), yellow (high).
        const chart = { data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]), width: 2, height: 2 }
        const got = await run(gpu, { borders: "sharp" }, heightPixels(), wetPixels(W, H), chart)
        const rgb = (p: Px) => [p.r, p.g, p.b]
        expect(rgb(got.at(0, H - 1))).toEqual([255, 0, 0])        // low and wet
        expect(rgb(got.at(W - 2, H - 1))).toEqual([0, 255, 0])    // high and wet
        expect(rgb(got.at(0, 0))).toEqual([0, 0, 255])            // low and dry
        expect(rgb(got.at(W - 2, 0))).toEqual([255, 255, 0])      // high and dry
        got.release()
    })

    test("a Wetness of another size is read where each pixel falls", async () => {
        const gpu = createGPUContext()!
        const height = heightPixels(), wet = wetPixels(4, 4)
        const got = await run(gpu, {}, height, wet, null)
        const chart = { data: buildBiomeChart(biomeMapNode.getDefaultParams!(), false), width: BIOME_CHART_WIDTH, height: 3 }
        expect(worstVsCPU(got, renderBiomeMapCPU(height, wet, chart, false))).toBeLessThanOrEqual(1)
        got.release()
    })
})
