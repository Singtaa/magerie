// Scatter atlas (2 Dec 2026, texture nodes): Atlas Columns x Rows cut the
// Stamp into a sheet of equal cells, and each copy draws one at random, so a
// sheet of leaves scatters in one node with no Crop per cell.
//
// What we pin:
//   - The cell is its own stream: cutting the stamp never moves a copy, and
//     1 x 1 leaves the placements exactly as they were (no `cell` at all).
//   - The kernel draws the cell float 14 names, one cell's size, clamped to
//     the grid; a soft copy's mip read never bleeds into the next cell.
//   - The node draws the same cells on the GPU and the CPU path.
// The byte pin is the kernel-parity fixture "scatter/atlas-*".

import { describe, test, expect, describeIf } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext, NodeOutput, PortOutput } from "../src/pipeline"
import { computeScatterPlacements, flattenScatterInstances, SCATTER_INSTANCE_FLOATS } from "../src/nodes"
import { createGPUImageHandle, createCPUImageHandle } from "../src/nodes/imageHandles"
import { scatterNode, scatterAtlasGrid } from "../src/nodes/generators/scatter"
import { readTexture } from "./framework"
import { createMockContext } from "./test-helpers/mock-context"

const RED = [255, 0, 0], GREEN = [0, 255, 0], BLUE = [0, 0, 255], WHITE = [255, 255, 255]

/** A 2 x 2 sheet of opaque 16 px cells: red, green / blue, white. */
function sheetBytes(): Uint8Array {
    const b = new Uint8Array(32 * 32 * 4)
    for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
            const c = y < 16 ? (x < 16 ? RED : GREEN) : (x < 16 ? BLUE : WHITE)
            const i = (y * 32 + x) * 4
            b[i] = c[0]; b[i + 1] = c[1]; b[i + 2] = c[2]; b[i + 3] = 255
        }
    }
    return b
}

/** One instance row: scale 1, upright, opaque, drawing `cell`. */
function row(cx: number, cy: number, cell: number, softness = 0): number[] {
    const o = new Array<number>(SCATTER_INSTANCE_FLOATS).fill(0)
    o[0] = cx; o[1] = cy; o[2] = 1; o[4] = 1
    o[5] = 1; o[8] = 1; o[9] = 1; o[10] = 1; o[11] = 1
    o[12] = softness
    o[14] = cell
    return o
}

function px(b: Uint8Array, w: number, x: number, y: number): number[] {
    const i = (y * w + x) * 4
    return [b[i], b[i + 1], b[i + 2], b[i + 3]]
}

describe("scatter atlas - placements", () => {
    test("the grid is whole cells, 1 to 16 a side", () => {
        expect(scatterAtlasGrid({})).toEqual([1, 1])
        expect(scatterAtlasGrid({ atlasCols: 4.4, atlasRows: 2 })).toEqual([4, 2])
        expect(scatterAtlasGrid({ atlasCols: 0, atlasRows: 99 })).toEqual([1, 16])
    })

    test("cutting the stamp never moves a copy, and every cell is drawn", () => {
        const base = computeScatterPlacements({ seed: 9, count: 200 }, 256, 256)
        const cut = computeScatterPlacements({ seed: 9, count: 200, atlasCols: 4, atlasRows: 2 }, 256, 256)
        expect(cut.length).toBe(base.length)
        for (let i = 0; i < base.length; i++) {
            const { cell, ...rest } = cut[i]
            expect(rest).toEqual(base[i])
            expect(Number.isInteger(cell)).toBe(true)
            expect(cell!).toBeGreaterThanOrEqual(0)
            expect(cell!).toBeLessThan(8)
        }
        // Liveness: all 8 cells come up in 200 copies, and 1 x 1 adds no field.
        expect(new Set(cut.map(p => p.cell)).size).toBe(8)
        expect(base.every(p => p.cell === undefined)).toBe(true)
        const grid = computeScatterPlacements({ seed: 9, layout: "grid", gridX: 8, gridY: 8, atlasCols: 2, atlasRows: 2 }, 256, 256)
        expect(new Set(grid.map(p => p.cell)).size).toBe(4)
    })

    test("the cell rides float 14", () => {
        const pl = computeScatterPlacements({ seed: 3, count: 20, atlasCols: 3, atlasRows: 3 }, 128, 128)
        const flat = flattenScatterInstances(pl, 3)
        for (let i = 0; i < pl.length; i++) expect(flat[i * SCATTER_INSTANCE_FLOATS + 14]).toBe(pl[i].cell!)
        const plain = flattenScatterInstances(computeScatterPlacements({ seed: 3, count: 20 }, 128, 128), 3)
        for (let i = 0; i < 20; i++) expect(plain[i * SCATTER_INSTANCE_FLOATS + 14]).toBe(0)
    })

    test("the controls: Atlas Columns and Rows, folded under Atlas, 1 by default", () => {
        const params = scatterNode.parameters as Record<string, { label?: string; group?: string; default?: unknown }>
        expect(params.atlasCols.label).toBe("Atlas Columns")
        expect(params.atlasRows.label).toBe("Atlas Rows")
        expect(params.atlasCols.group).toBe("Atlas")
        expect(scatterNode.parameterGroups?.Atlas?.collapsed).toBe(true)
        const d = scatterNode.getDefaultParams()
        expect(d.atlasCols).toBe(1)
        expect(d.atlasRows).toBe(1)
    })
})

describeIf(isGPUAvailable(), "scatter atlas - kernel", () => {
    test("each copy draws its own cell, at one cell's size, clamped to the grid", () => {
        const gpu = createGPUContext()!
        const sheet = gpu.createTextureFromRGBA(sheetBytes(), 32, 32)
        // Four copies on a 64 x 32 canvas, 16 px apart; the last asks for
        // cell 9 of 4 and gets the last cell (white).
        const inst = [...row(8, 8, 0), ...row(24, 8, 1), ...row(40, 8, 2), ...row(56, 8, 9)]
        const res = gpu.applyScatter(sheet, 64, 32, inst, 0, 0, 0, 0, 0, false, undefined, undefined, { cols: 2, rows: 2 })
        if (!res) throw new Error("applyScatter returned undefined")
        const b = readTexture(res.imageId).data
        expect(px(b, 64, 8, 8)).toEqual([...RED, 255])
        expect(px(b, 64, 24, 8)).toEqual([...GREEN, 255])
        expect(px(b, 64, 40, 8)).toEqual([...BLUE, 255])
        expect(px(b, 64, 56, 8)).toEqual([...WHITE, 255])
        // One cell's size: 16 px tall, so row 20 is empty (the whole sheet would reach it).
        for (const x of [8, 24, 40, 56]) expect(px(b, 64, x, 20)[3]).toBe(0)
        // And each copy is one colour edge to edge (no neighbour cell inside it).
        for (let x = 1; x < 15; x++) expect(px(b, 64, x, 8)).toEqual([...RED, 255])
        gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId); gpu.releaseTexture(sheet)
    })

    test("a soft copy never reads the neighbouring cell", () => {
        const gpu = createGPUContext()!
        const sheet = gpu.createTextureFromRGBA(sheetBytes(), 32, 32)
        const res = gpu.applyScatter(sheet, 32, 32, row(16, 16, 0, 0.9), 0, 0, 0, 0, 0, false, undefined, undefined, { cols: 2, rows: 2 })
        if (!res) throw new Error("applyScatter returned undefined")
        const b = readTexture(res.imageId).data
        let maxGB = 0, maxR = 0
        for (let i = 0; i < b.length; i += 4) {
            maxGB = Math.max(maxGB, b[i + 1], b[i + 2])
            maxR = Math.max(maxR, b[i])
        }
        expect(maxR).toBeGreaterThan(100)   // liveness: the copy drew
        expect(maxGB).toBeLessThanOrEqual(1)
        gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId); gpu.releaseTexture(sheet)
    })

    test("no atlas argument is the whole stamp, as before", () => {
        const gpu = createGPUContext()!
        const sheet = gpu.createTextureFromRGBA(sheetBytes(), 32, 32)
        const res = gpu.applyScatter(sheet, 64, 64, row(32, 32, 3), 0, 0, 0, 0)
        if (!res) throw new Error("applyScatter returned undefined")
        const b = readTexture(res.imageId).data
        // The whole 32 px sheet centred: its four quadrants, float 14 ignored.
        expect(px(b, 64, 20, 20)).toEqual([...RED, 255])
        expect(px(b, 64, 44, 20)).toEqual([...GREEN, 255])
        expect(px(b, 64, 20, 44)).toEqual([...BLUE, 255])
        expect(px(b, 64, 44, 44)).toEqual([...WHITE, 255])
        gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId); gpu.releaseTexture(sheet)
    })
})

/** Runs the node with the 2 x 2 sheet on `gpu` (undefined = the CPU path). */
async function runNode(gpu: GPUContext | undefined, params: Record<string, unknown>): Promise<{ outs: PortOutput[]; release: () => void }> {
    const owned: string[] = []
    let handle
    if (gpu) {
        const t = gpu.createTextureFromRGBA(sheetBytes(), 32, 32)
        owned.push(t)
        handle = createGPUImageHandle("sheet", t, 32, 32)
    } else {
        handle = createCPUImageHandle("sheet", 32, 32)
        handle.data!.set(sheetBytes())
    }
    const inputs: Record<string, NodeOutput> = { "in-image": { type: "image", handle } }
    const ctx = createMockContext({ getInput: (port: string) => inputs[port] ?? null, outputSize: { width: 64, height: 64 }, gpu })
    const p = { ...scatterNode.getDefaultParams(), width: 64, height: 64, ...params }
    const outs = await scatterNode.execute(p as never, ctx)
    return {
        outs,
        release: () => {
            if (!gpu) return
            for (const o of outs) if (o.output.type === "image" && o.output.handle.isGPU) gpu.releaseTexture(o.output.handle.textureId)
            for (const t of owned) gpu.releaseTexture(t)
        },
    }
}

function imageBytes(outs: PortOutput[]): Uint8Array {
    const o = outs.find(x => x.portId === "out-image")?.output
    if (!o || o.type !== "image") throw new Error("no image")
    return o.handle.isGPU ? readTexture(o.handle.textureId).data : o.handle.data!
}

/** A 4 x 4 grid on cell centres, upright, scale 1: 16 copies that never touch. */
const GRID = { layout: "grid", gridX: 4, gridY: 4, positionJitter: 0, scaleMin: 1, scaleMax: 1, rotationRange: 0, opacityMin: 1, opacityMax: 1, seed: 21, atlasCols: 2, atlasRows: 2 }

describeIf(isGPUAvailable(), "scatter atlas - the node, GPU and CPU", () => {
    test("each copy is the cell its placement names, on both paths", async () => {
        const gpu = createGPUContext()!
        const cells = computeScatterPlacements(GRID as never, 64, 64)
        const colours = [RED, GREEN, BLUE, WHITE]
        for (const g of [gpu, undefined]) {
            const run = await runNode(g, GRID)
            const b = imageBytes(run.outs)
            for (const p of cells) {
                // The copy's centre and a pixel 6 in: both its cell's colour.
                for (const [dx, dy] of [[0, 0], [-6, -6], [6, 6]]) {
                    expect(px(b, 64, Math.floor(p.cx) + dx, Math.floor(p.cy) + dy)).toEqual([...colours[p.cell!], 255])
                }
            }
            // One cell's size: 16 px copies on 16 px pitch tile the canvas exactly.
            let opaque = 0
            for (let i = 3; i < b.length; i += 4) if (b[i] === 255) opaque++
            expect(opaque).toBe(64 * 64)
            run.release()
        }
        // Liveness: the grid drew more than one cell.
        expect(new Set(cells.map(p => p.cell)).size).toBeGreaterThan(2)
    })
})
