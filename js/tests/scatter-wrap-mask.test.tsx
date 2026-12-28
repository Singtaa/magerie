// Scatter wrap, keep mask, Random output and the lifted instance cap
// (8 Nov 2026, for tiling ground textures: grass clumps and dirt stones).
//
// What we pin:
//   - Edges Wrap draws a copy at its nearest periodic image: one placed near a
//     corner is the centred copy rolled, byte for byte (kernel), and a copy
//     keeps its whole area wherever it lands (node, GPU and CPU paths). Auto
//     wraps only when the Mask tiles, so a board saved before the param keeps
//     its pixels.
//   - The Mask keeps a copy where its luma at the copy's centre beats the
//     copy's keepRand (slot 13), a stream of its own: the placements never move.
//   - Random is the ID map's red byte as grey, on the ID's coverage.
//   - Count reaches 4096 (the kernel itself has no cap since #1146:
//     scatter-instance-cap.test.tsx).

import { describe, test, expect, describeIf } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext, ImageHandle, NodeOutput, PortOutput } from "../src/pipeline"
import {
    computeScatterPlacements, flattenScatterInstances, scatterKeepRand, instanceColor,
    SCATTER_MAX_COUNT, SCATTER_INSTANCE_FLOATS, getNodeRegistry,
} from "../src/nodes"
import { createGPUImageHandle, createCPUImageHandle } from "../src/nodes/imageHandles"
import { scatterNode } from "../src/nodes/generators/scatter"
import { readTexture } from "./framework"
import { createMockContext } from "./test-helpers/mock-context"

const S = 64

function bytes(id: string): Uint8Array {
    return readTexture(id).data
}

/** Count of pixels with alpha 255. */
function opaqueCount(b: Uint8Array): number {
    let n = 0
    for (let i = 3; i < b.length; i += 4) if (b[i] === 255) n++
    return n
}

/** One instance row: scale 1, rotation 0, opacity 1, ID colour (r,g,b). */
function row(cx: number, cy: number, r = 1, g = 0, b = 0, keepRand = 0): number[] {
    const o = new Array<number>(SCATTER_INSTANCE_FLOATS).fill(0)
    o[0] = cx; o[1] = cy; o[2] = 1; o[3] = 0; o[4] = 1
    o[5] = r; o[6] = g; o[7] = b; o[8] = 1; o[9] = 1; o[10] = 1; o[11] = 1
    o[13] = keepRand
    return o
}

function solidCPU(w: number, h: number, v: number): ImageHandle {
    const hd = createCPUImageHandle("solid", w, h)
    const d = hd.data!
    for (let i = 0; i < d.length; i += 4) { d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255 }
    return hd
}

/** The pixels of an output port, from either path. */
function portBytes(outs: PortOutput[], port: string, gpu: GPUContext | undefined): Uint8Array {
    const o = outs.find(x => x.portId === port)?.output
    if (!o || o.type !== "image") throw new Error(`no image on ${port}`)
    if (o.handle.isGPU) {
        if (!gpu) throw new Error("GPU handle without a GPU")
        return bytes(o.handle.textureId)
    }
    return o.handle.data!
}

function portHandle(outs: PortOutput[], port: string): ImageHandle {
    const o = outs.find(x => x.portId === port)?.output
    if (!o || o.type !== "image") throw new Error(`no image on ${port}`)
    return o.handle
}

function releaseAll(outs: PortOutput[], gpu: GPUContext | undefined): void {
    if (!gpu) return
    for (const p of outs) if (p.output.type === "image" && p.output.handle.isGPU) gpu.releaseTexture(p.output.handle.textureId)
}

/** Runs the node on `gpu` (undefined = the CPU path) with a white square
 *  stamp of side `stamp` and an optional mask. */
async function runNode(
    gpu: GPUContext | undefined,
    params: Record<string, unknown>,
    stamp: number,
    mask?: { value: number; tiles?: boolean },
): Promise<{ outs: PortOutput[]; release: () => void }> {
    const owned: string[] = []
    const handle = (w: number, h: number, v: number, tiles?: boolean): ImageHandle => {
        let hd: ImageHandle
        if (gpu) {
            const t = gpu.createBlankTexture(w, h, v / 255, v / 255, v / 255, 1)
            owned.push(t)
            hd = createGPUImageHandle("in", t, w, h)
        } else {
            hd = solidCPU(w, h, v)
        }
        if (tiles) hd.tiles = true
        return hd
    }
    const inputs: Record<string, NodeOutput> = { "in-image": { type: "image", handle: handle(stamp, stamp, 255) } }
    if (mask) inputs["in-mask"] = { type: "image", handle: handle(16, 16, mask.value, mask.tiles) }
    const ctx = createMockContext({
        getInput: (port: string) => inputs[port] ?? null,
        outputSize: { width: S, height: S },
        gpu,
    })
    const p = { ...scatterNode.getDefaultParams(), width: S, height: S, ...params }
    const outs = await scatterNode.execute(p as never, ctx)
    return { outs, release: () => { releaseAll(outs, gpu); for (const t of owned) gpu!.releaseTexture(t) } }
}

/** One copy, scale 1, no rotation: its whole area is stamp^2 when it wraps. */
const ONE = { layout: "random", count: 1, scaleMin: 1, scaleMax: 1, rotationRange: 0, opacityMin: 1, opacityMax: 1 }

/** A 4x4 grid on cell centres: 16 copies of an 8 px stamp that never touch. */
const GRID = { layout: "grid", gridX: 4, gridY: 4, positionJitter: 0, scaleMin: 1, scaleMax: 1, rotationRange: 0, opacityMin: 1, opacityMax: 1, seed: 11 }

/** The ID colours present (alpha 255) as "r,g,b" keys. */
function idKeys(b: Uint8Array): Set<string> {
    const s = new Set<string>()
    for (let i = 0; i < b.length; i += 4) if (b[i + 3] === 255) s.add(`${b[i]},${b[i + 1]},${b[i + 2]}`)
    return s
}

function expectedKept(seed: number, n: number, luma: number): Set<string> {
    const s = new Set<string>()
    for (let idx = 0; idx < n; idx++) {
        if (luma > scatterKeepRand(seed, idx)) s.add(instanceColor(seed, idx).join(","))
    }
    return s
}

describe("scatter wrap + mask - layout and node shape", () => {
    test("keepRand rides slot 13 in a Float32Array; the placements are untouched", () => {
        const pl = computeScatterPlacements({ seed: 5, count: 30 }, 256, 256)
        const flat = flattenScatterInstances(pl, 5)
        expect(flat instanceof Float32Array).toBe(true)
        expect(flat.length).toBe(30 * SCATTER_INSTANCE_FLOATS)
        const keep: number[] = []
        for (let i = 0; i < pl.length; i++) {
            const k = flat[i * SCATTER_INSTANCE_FLOATS + 13]
            expect(k).toBe(Math.fround(scatterKeepRand(5, pl[i].idx)))
            expect(k).toBeGreaterThanOrEqual(0)
            expect(k).toBeLessThan(1)
            keep.push(k)
            expect(flat[i * SCATTER_INSTANCE_FLOATS]).toBe(Math.fround(pl[i].cx))
        }
        // Liveness: a real spread, not a constant.
        expect(new Set(keep).size).toBe(30)
        expect(Math.min(...keep)).toBeLessThan(0.3)
        expect(Math.max(...keep)).toBeGreaterThan(0.7)
    })

    test("the Count slider reaches 4096, and every placement is packed", () => {
        expect(SCATTER_MAX_COUNT).toBe(4096)
        const pl = computeScatterPlacements({ seed: 1, layout: "grid", gridX: 64, gridY: 64 }, 512, 512)
        expect(flattenScatterInstances(pl, 1).length).toBe(4096 * SCATTER_INSTANCE_FLOATS)
        const count = scatterNode.parameters!.count as { max: number }
        expect(count.max).toBe(4096)
    })

    test("ports: Mask in, Random out; Edges defaults to Auto", () => {
        const def = getNodeRegistry().get("scatter")!
        expect(def.ports.inputs.filter(p => p.type === "image").map(p => p.id)).toEqual(["in-image", "in-mask", "in-angle"])
        expect(def.ports.outputs.map(p => p.id)).toEqual(["out-image", "out-id", "out-random"])
        expect(def.ports.outputs[2].name).toBe("Random")
        expect((def.getDefaultParams() as { edges?: string }).edges).toBe("auto")
        const e = def.parameters!.edges as { type: string; options: Array<{ value: string }> }
        expect(e.options.map(o => o.value)).toEqual(["auto", "clamp", "wrap"])
    })
})

function nodeSuite(name: string, makeGPU: () => GPUContext | undefined): void {
    describe(`scatter wrap + mask - node, ${name}`, () => {
        test("Wrap keeps every copy whole; Clamp cuts the ones at the edge", async () => {
            const gpu = makeGPU()
            let cut = 0
            for (let seed = 1; seed <= 12; seed++) {
                const w = await runNode(gpu, { ...ONE, seed, edges: "wrap" }, 24)
                expect(opaqueCount(portBytes(w.outs, "out-image", gpu))).toBe(576)
                expect(opaqueCount(portBytes(w.outs, "out-id", gpu))).toBe(576)
                expect(portHandle(w.outs, "out-image").tiles).toBe(true)
                w.release()
                const c = await runNode(gpu, { ...ONE, seed, edges: "clamp" }, 24)
                const n = opaqueCount(portBytes(c.outs, "out-image", gpu))
                expect(n).toBeLessThanOrEqual(576)
                if (n < 576) cut++
                expect(portHandle(c.outs, "out-image").tiles).toBeFalsy()
                c.release()
            }
            // Liveness: some seeds put the copy across an edge, so the Wrap
            // assertions above saw real wrapping.
            expect(cut).toBeGreaterThan(2)
        })

        test("Auto clamps with no mask (old boards unchanged) and wraps on a tiling mask", async () => {
            const gpu = makeGPU()
            const auto = await runNode(gpu, { ...ONE, seed: 3 }, 24)
            const clamp = await runNode(gpu, { ...ONE, seed: 3, edges: "clamp" }, 24)
            expect(Array.from(portBytes(auto.outs, "out-image", gpu))).toEqual(Array.from(portBytes(clamp.outs, "out-image", gpu)))
            expect(portHandle(auto.outs, "out-image").tiles).toBeFalsy()
            auto.release(); clamp.release()
            const tiled = await runNode(gpu, { ...ONE, seed: 3 }, 24, { value: 255, tiles: true })
            expect(portHandle(tiled.outs, "out-image").tiles).toBe(true)
            expect(portHandle(tiled.outs, "out-random").tiles).toBe(true)
            tiled.release()
        })

        test("the mask keeps exactly the copies whose keepRand its luma beats", async () => {
            const gpu = makeGPU()
            const all = expectedKept(11, 16, 2)
            expect(all.size).toBe(16)
            for (const v of [0, 128, 255]) {
                const r = await runNode(gpu, GRID, 8, { value: v })
                const got = idKeys(portBytes(r.outs, "out-id", gpu))
                const want = expectedKept(11, 16, v / 255)
                expect([...got].sort()).toEqual([...want].sort())
                if (v === 128) {
                    // Liveness: grey thins the set, it neither keeps all nor none.
                    expect(want.size).toBeGreaterThan(2)
                    expect(want.size).toBeLessThan(14)
                }
                r.release()
            }
            // No mask keeps all 16.
            const none = await runNode(gpu, GRID, 8)
            expect(idKeys(portBytes(none.outs, "out-id", gpu)).size).toBe(16)
            none.release()
        })

        test("Random is the ID's red byte as grey, on the ID's coverage", async () => {
            const gpu = makeGPU()
            const r = await runNode(gpu, { ...GRID, edges: "wrap" }, 8)
            const id = portBytes(r.outs, "out-id", gpu)
            const rnd = portBytes(r.outs, "out-random", gpu)
            let covered = 0
            const greys = new Set<number>()
            for (let i = 0; i < id.length; i += 4) {
                expect(rnd[i + 3]).toBe(id[i + 3])
                if (id[i + 3] === 0) continue
                covered++
                expect([rnd[i], rnd[i + 1], rnd[i + 2]]).toEqual([id[i], id[i], id[i]])
                greys.add(rnd[i])
            }
            expect(covered).toBe(16 * 64)
            expect(greys.size).toBeGreaterThan(10)
            r.release()
        })
    })
}

nodeSuite("CPU path", () => undefined)

describeIf(isGPUAvailable(), "scatter wrap + mask - GPU", () => {
    nodeSuite("GPU path", () => createGPUContext()!)

    test("kernel: a corner copy with Wrap is the centred copy rolled, byte for byte", () => {
        const gpu = createGPUContext()!
        const stamp = gpu.createBlankTexture(16, 16, 1, 1, 1, 1)
        const corner = gpu.applyScatter(stamp, S, S, row(4, 4), 0, 0, 0, 0, 0, true)!
        const centre = gpu.applyScatter(stamp, S, S, row(36, 36), 0, 0, 0, 0, 0, false)!
        const cut = gpu.applyScatter(stamp, S, S, row(4, 4), 0, 0, 0, 0, 0, false)!
        const a = bytes(corner.imageId), b = bytes(centre.imageId)
        const ai = bytes(corner.idId), bi = bytes(centre.idId)
        for (let y = 0; y < S; y++) {
            for (let x = 0; x < S; x++) {
                const i = (y * S + x) * 4
                const j = (((y + 32) % S) * S + ((x + 32) % S)) * 4
                for (let c = 0; c < 4; c++) {
                    expect(a[i + c]).toBe(b[j + c])
                    expect(ai[i + c]).toBe(bi[j + c])
                }
            }
        }
        expect(opaqueCount(a)).toBe(256)
        expect(a[((S - 1) * S + (S - 1)) * 4 + 3]).toBe(255)
        // Without wrap the same copy is cut to its 12 x 12 on-canvas corner.
        const c = bytes(cut.imageId)
        expect(opaqueCount(c)).toBe(144)
        expect(c[((S - 1) * S + (S - 1)) * 4 + 3]).toBe(0)
        for (const r of [corner, centre, cut]) { gpu.releaseTexture(r.imageId); gpu.releaseTexture(r.idId) }
        gpu.releaseTexture(stamp)
    })

    test("kernel: the mask test reads the copy's wrapped centre, scaled to the mask", () => {
        const gpu = createGPUContext()!
        const stamp = gpu.createBlankTexture(8, 8, 1, 1, 1, 1)
        // A 4x1 mask: black, black, white, white. A copy kept iff its centre
        // falls in the right half, its keepRand 0.5 below white's luma.
        const m = new Uint8Array(16)
        for (let x = 0; x < 4; x++) { const v = x >= 2 ? 255 : 0; m.set([v, v, v, 255], x * 4) }
        const mask = gpu.createTextureFromRGBA(m, 4, 1)
        const flat = [
            ...row(10, 32, 1, 0, 0, 0.5),       // left: dropped
            ...row(48, 32, 0, 1, 0, 0.5),       // right: kept
            ...row(-10, 32, 0, 0, 1, 0.5),      // wraps to 54: kept
            ...row(70, 32, 1, 1, 0, 0.5),       // wraps to 6: dropped
        ]
        const res = gpu.applyScatter(stamp, S, S, flat, 0, 0, 0, 0, 0, true, mask)!
        const keys = idKeys(bytes(res.idId))
        expect([...keys].sort()).toEqual(["0,0,255", "0,255,0"])
        gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId)
        gpu.releaseTexture(mask); gpu.releaseTexture(stamp)
    })
})
