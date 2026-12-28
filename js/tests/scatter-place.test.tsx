// Scatter for a map: the copies built natively, Count typed past the slider,
// and Mask "Place" (copies land where the Mask is light).
//
// What we pin:
//   - The native layout (gpu.applyScatter with a recipe, ScatterLayout.cpp)
//     draws exactly what the JS twin's list draws: image and ID byte for byte,
//     random and grid, softness, atlas, a centred rotation, a fractional seed.
//   - Count takes up to 65536 typed; the slider still stops at 4096.
//   - Place: no copy on black, the whole Count on white, each copy where the
//     CPU twin (scatterPlaceCentre) puts it, and the CPU path agrees.
//   - Place with Grid layout is Thin: a grid has fixed spots.

import { describe, describeIf, test, expect, readTexture } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext, ImageHandle, NodeOutput, PortOutput } from "../src/pipeline"
import {
    scatterNode, computeScatterPlacements, flattenScatterInstances, instanceColor, scatterLayoutRecipe,
    scatterPlaceCentre, SCATTER_COUNT_ENTRY_MAX, SCATTER_MAX_COUNT,
} from "../src/nodes/generators/scatter"
import type { ScatterPlacementParams } from "../src/nodes/generators/scatter"
import { createGPUImageHandle, createCPUImageHandle } from "../src/nodes/imageHandles"
import { createMockContext } from "./test-helpers/mock-context"

const S = 128

/** A 4x4 stamp of distinct opaque colours, so a moved or turned copy shows. */
function stampBytes(): Uint8Array {
    const d = new Uint8Array(4 * 4 * 4)
    for (let i = 0; i < 16; i++) d.set([(i * 37) & 255, (i * 91) & 255, (i * 53) & 255, 255], i * 4)
    return d
}

/** A mask: white left of `split` (a fraction of the width), black right. */
function maskBytes(w: number, h: number, split: number): Uint8Array {
    const d = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const v = x < split * w ? 255 : 0
            d.set([v, v, v, 255], (y * w + x) * 4)
        }
    }
    return d
}

function idKeys(b: Uint8Array): Set<string> {
    const s = new Set<string>()
    for (let i = 0; i < b.length; i += 4) if (b[i + 3] === 255) s.add(`${b[i]},${b[i + 1]},${b[i + 2]}`)
    return s
}

/** The rightmost column with any ID coverage, -1 for none. */
function rightmostCovered(b: Uint8Array, w: number): number {
    let right = -1
    for (let i = 0; i < b.length; i += 4) if (b[i + 3] > 0) right = Math.max(right, (i / 4) % w)
    return right
}

describe("Scatter place - layout recipe and Count", () => {
    test("Count types past the slider to 65536, and the recipe caps there", () => {
        const count = scatterNode.parameters.count!
        expect(count.type).toBe("slider")
        if (count.type !== "slider") return
        expect(count.max).toBe(SCATTER_MAX_COUNT)
        expect(count.allowUnbounded).toBe("above")
        expect(count.entryMax).toBe(SCATTER_COUNT_ENTRY_MAX)
        expect(SCATTER_COUNT_ENTRY_MAX).toBe(65536)
        expect(scatterLayoutRecipe({ count: 200000 }).count).toBe(65536)
        expect(scatterLayoutRecipe({ count: 0.4 }).count).toBe(1)
    })

    test("Mask Use: Thin by default; Place only with Random layout", () => {
        expect(scatterNode.getDefaultParams!().maskMode).toBe("thin")
        expect(scatterLayoutRecipe({ maskMode: "place" }).place).toBe(true)
        expect(scatterLayoutRecipe({ maskMode: "place", layout: "grid" }).place).toBe(false)
        expect(scatterLayoutRecipe({}).place).toBe(false)
    })

    test("the place twin: never on black, always in the white, its own stream per copy", () => {
        const mask = maskBytes(32, 32, 0.25)
        let placed = 0
        const spots = new Set<string>()
        for (let i = 0; i < 200; i++) {
            const at = scatterPlaceCentre(9, i, mask, 32, 32, S, S)
            if (!at) continue
            placed++
            expect(at.cx).toBeLessThan(S * 0.25)
            expect(at.cy).toBeGreaterThanOrEqual(0)
            expect(at.cy).toBeLessThan(S)
            spots.add(`${at.cx},${at.cy}`)
        }
        // A quarter white, 64 tries: (3/4)^64, so all 200 land.
        expect(placed).toBe(200)
        expect(spots.size).toBe(200)
        expect(scatterPlaceCentre(9, 0, maskBytes(8, 8, 0), 8, 8, S, S)).toBe(null)
    })
})

describeIf(isGPUAvailable(), "Scatter place - native layout and the place pass", () => {
    const draw = (gpu: GPUContext, stamp: string, list: Parameters<GPUContext["applyScatter"]>[3], maskId?: string, atlas?: { cols: number; rows: number }) => {
        const res = gpu.applyScatter(stamp, S, S, list, 0, 0, 0, 0, 0, false, maskId, undefined, atlas)
        if (!res) throw new Error("applyScatter failed")
        const out = { image: readTexture(res.imageId).data, id: readTexture(res.idId).data }
        gpu.releaseTexture(res.imageId)
        gpu.releaseTexture(res.idId)
        return out
    }

    test("the native layout draws what the JS twin's list draws, byte for byte", () => {
        const gpu = createGPUContext()!
        const stamp = gpu.createTextureFromRGBA(stampBytes(), 4, 4)
        const cases: ScatterPlacementParams[] = [
            { seed: 7, count: 300, scaleMin: 0.8, scaleMax: 2.5 },
            { seed: 3.7, count: 5000, scaleMin: 0.5, scaleMax: 1, rotationRange: 90, rotationCentred: true },
            { seed: -12, count: 64, softnessMin: 0.2, softnessMax: 0.9, opacityMin: 0.3, opacityMax: 1 },
            { seed: 42, count: 120, atlasCols: 2, atlasRows: 2 },
            { layout: "grid", seed: 5, gridX: 13, gridY: 9, positionJitter: 0.7, scaleMin: 1, scaleMax: 3 },
        ]
        for (const params of cases) {
            const recipe = scatterLayoutRecipe(params)
            const atlas = { cols: recipe.atlasCols, rows: recipe.atlasRows }
            const native = draw(gpu, stamp, recipe, undefined, atlas)
            const flat = flattenScatterInstances(computeScatterPlacements(params, S, S), recipe.seed)
            const twin = draw(gpu, stamp, flat, undefined, atlas)
            expect(native.image).toEqual(twin.image)
            expect(native.id).toEqual(twin.id)
            // Liveness: copies were drawn.
            expect(idKeys(native.id).size).toBeGreaterThan(10)
        }
        gpu.releaseTexture(stamp)
    })

    test("Place: none on black, the whole Count on white; Thin keeps about the white share", () => {
        const gpu = createGPUContext()!
        const stamp = gpu.createBlankTexture(2, 2, 1, 1, 1, 1)
        const mask = gpu.createTextureFromRGBA(maskBytes(64, 64, 0.5), 64, 64)
        const base = { seed: 21, count: 300, scaleMin: 1, scaleMax: 1, rotationRange: 0, opacityMin: 1, opacityMax: 1 }
        const placed = draw(gpu, stamp, scatterLayoutRecipe({ ...base, maskMode: "place" }), mask)
        const thinned = draw(gpu, stamp, scatterLayoutRecipe(base), mask)
        // A 2 px copy centred left of the split reaches at most 1 px past it.
        expect(rightmostCovered(placed.id, S)).toBeLessThanOrEqual(S / 2)
        const p = idKeys(placed.id).size, t = idKeys(thinned.id).size
        // 300 placed (a few may hide under a later copy); Thin keeps about half.
        expect(p).toBeGreaterThan(285)
        expect(t).toBeGreaterThan(110)
        expect(t).toBeLessThan(190)
        // An all-black mask places nothing.
        const black = gpu.createBlankTexture(16, 16, 0, 0, 0, 1)
        expect(idKeys(draw(gpu, stamp, scatterLayoutRecipe({ ...base, maskMode: "place" }), black).id).size).toBe(0)
        for (const t2 of [stamp, mask, black]) gpu.releaseTexture(t2)
    })

    test("Place: each copy lands where the CPU twin puts it", () => {
        const gpu = createGPUContext()!
        const stamp = gpu.createBlankTexture(1, 1, 1, 1, 1, 1)
        const maskW = 50, maskH = 40   // not the canvas size: the texel pick scales
        const maskData = maskBytes(maskW, maskH, 0.6)
        const mask = gpu.createTextureFromRGBA(maskData, maskW, maskH)
        const seed = 77, count = 40
        const recipe = scatterLayoutRecipe({ seed, count, maskMode: "place", scaleMin: 1, scaleMax: 1, rotationRange: 0, opacityMin: 1, opacityMax: 1 })
        const { id } = draw(gpu, stamp, recipe, mask)
        // Later copies win a shared pixel: walk from the last.
        const claimed = new Set<number>()
        let checked = 0
        for (let i = count - 1; i >= 0; i--) {
            const at = scatterPlaceCentre(seed, i, maskData, maskW, maskH, S, S)
            expect(at).not.toBe(null)
            const px = Math.floor(at!.cx), py = Math.floor(at!.cy)
            const k = py * S + px
            if (claimed.has(k)) continue
            claimed.add(k)
            expect(Array.from(id.slice(k * 4, k * 4 + 4))).toEqual([...instanceColor(seed, i), 255])
            checked++
        }
        expect(checked).toBeGreaterThan(35)
        gpu.releaseTexture(stamp)
        gpu.releaseTexture(mask)
    })

    test("65536 copies at 1024 in one run, Place on a mask", () => {
        const gpu = createGPUContext()!
        const stamp = gpu.createBlankTexture(3, 3, 0.2, 0.5, 0.2, 1)
        const mask = gpu.createTextureFromRGBA(maskBytes(64, 64, 0.5), 64, 64)
        const recipe = scatterLayoutRecipe({ seed: 4, count: 65536, maskMode: "place", scaleMin: 1, scaleMax: 1 })
        const res = gpu.applyScatter(stamp, 1024, 1024, recipe, 0, 0, 0, 0, 0, false, mask)
        expect(res).toBeDefined()
        const img = readTexture(res!.imageId)
        // Dense on the white half, empty on the black.
        let left = 0, right = 0
        for (let y = 0; y < 1024; y += 8) {
            for (let x = 0; x < 1024; x += 8) {
                const a = img.data[(y * 1024 + x) * 4 + 3]
                if (a > 0) { if (x < 510) left++; else if (x > 514) right++ }
            }
        }
        expect(right).toBe(0)
        // 65536 3 px copies on 512 x 1024: about 2/3 of the half covered.
        expect(left).toBeGreaterThan(64 * 128 * 0.5)
        gpu.releaseTexture(res!.imageId)
        gpu.releaseTexture(res!.idId)
        gpu.releaseTexture(stamp)
        gpu.releaseTexture(mask)
    })
})

/** Runs the node on `gpu` (undefined = the CPU path): a white 2 px stamp and
 *  a mask white on its left `split`. */
async function runNode(gpu: GPUContext | undefined, params: Record<string, unknown>, split: number): Promise<{ id: Uint8Array; release: () => void }> {
    const owned: string[] = []
    const handle = (w: number, h: number, data: Uint8Array): ImageHandle => {
        if (gpu) {
            const t = gpu.createTextureFromRGBA(data, w, h)
            owned.push(t)
            return createGPUImageHandle("in", t, w, h)
        }
        const hd = createCPUImageHandle("in", w, h)
        hd.data!.set(data)
        return hd
    }
    const inputs: Record<string, NodeOutput> = {
        "in-image": { type: "image", handle: handle(2, 2, new Uint8Array(16).fill(255)) },
        "in-mask": { type: "image", handle: handle(32, 32, maskBytes(32, 32, split)) },
    }
    const ctx = createMockContext({ getInput: (port: string) => inputs[port] ?? null, outputSize: { width: S, height: S }, gpu })
    const p = { ...scatterNode.getDefaultParams!(), width: S, height: S, ...params }
    const outs: PortOutput[] = await scatterNode.execute(p as never, ctx)
    const o = outs.find(x => x.portId === "out-id")!.output
    if (o.type !== "image") throw new Error("no ID map")
    const id = o.handle.isGPU ? readTexture(o.handle.textureId).data : o.handle.data!
    return {
        id,
        release: () => {
            if (!gpu) return
            for (const x of outs) if (x.output.type === "image" && x.output.handle.isGPU) gpu.releaseTexture(x.output.handle.textureId)
            for (const t of owned) gpu.releaseTexture(t)
        },
    }
}

const NODE = { seed: 13, count: 200, scaleMin: 1, scaleMax: 1, rotationRange: 0, opacityMin: 1, opacityMax: 1 }

describe("Scatter place - the node, CPU path", () => {
    test("Place lands every copy on the white; the CPU path draws the twin's spots", async () => {
        const { id } = await runNode(undefined, { ...NODE, maskMode: "place" }, 0.25)
        expect(rightmostCovered(id, S)).toBeLessThanOrEqual(S / 4)
        expect(idKeys(id).size).toBeGreaterThan(185)
    })

    test("Place with Grid layout thins as Thin does", async () => {
        const grid = { ...NODE, layout: "grid", gridX: 8, gridY: 8, positionJitter: 0 }
        const a = await runNode(undefined, { ...grid, maskMode: "place" }, 0.5)
        const b = await runNode(undefined, { ...grid, maskMode: "thin" }, 0.5)
        expect(a.id).toEqual(b.id)
    })
})

describeIf(isGPUAvailable(), "Scatter place - the node, GPU path", () => {
    test("GPU and CPU paths place the same copies", async () => {
        const gpu = createGPUContext()!
        const g = await runNode(gpu, { ...NODE, maskMode: "place" }, 0.25)
        const c = await runNode(undefined, { ...NODE, maskMode: "place" }, 0.25)
        // The same copies; the two compositors are not bit-identical, so
        // which copy hides under a later one can differ by a copy or two.
        const gk = idKeys(g.id), ck = idKeys(c.id)
        const shared = [...gk].filter(k => ck.has(k)).length
        expect(gk.size).toBeGreaterThan(185)
        expect(shared).toBeGreaterThanOrEqual(Math.max(gk.size, ck.size) - 3)
        expect(rightmostCovered(g.id, S)).toBeLessThanOrEqual(S / 4)
        g.release()
    })
})
