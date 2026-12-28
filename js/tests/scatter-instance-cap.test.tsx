// #1146: Scatter drew at most 256 instances on the GPU while Grid X and
// Grid Y each go to 64, so a 32 x 32 grid silently kept only its top 8 rows.
// The kernel now reads the instances from a buffer and culls them per 16 x 16
// tile (the Particles pattern), so every placement draws, in order.
//
// Pinned through the kernel (every instance's own ID at its centre, the
// last-on-top order across a tile's list flushes, a rotated stamp that
// straddles four tiles) and through the node (the bottom row of a 32 x 32
// grid renders).

import { describe, test, expect, describeIf, readTexture } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { computeScatterPlacements, flattenScatterInstances, getNodeRegistry, SCATTER_INSTANCE_FLOATS } from "../src/nodes"
import { createMockContext } from "./test-helpers"

type Gpu = NonNullable<ReturnType<typeof createGPUContext>>

/** An opaque white square stamp, `size` px a side. */
function whiteStamp(size: number): string {
    const bytes = new Uint8Array(size * size * 4).fill(255)
    const id = magerie.gpu!.createTextureFromRGBA(bytes, size, size)
    if (!id) throw new Error("createTextureFromRGBA failed")
    return id
}

/** One instance row: centre, uniform scale, rotation, opacity 1, an ID colour
 *  and a tint. */
function row(cx: number, cy: number, rotation: number, id: [number, number, number], tint: [number, number, number] = [1, 1, 1]): number[] {
    const r = new Array<number>(SCATTER_INSTANCE_FLOATS).fill(0)
    r[0] = cx; r[1] = cy; r[2] = 1; r[3] = rotation; r[4] = 1
    r[5] = id[0] / 255; r[6] = id[1] / 255; r[7] = id[2] / 255
    r[8] = 1; r[9] = tint[0]; r[10] = tint[1]; r[11] = tint[2]
    return r
}

/** Instance i's ID colour: low byte, high byte, and a 1 so index 0 is not
 *  the background's transparent black. */
function idFor(i: number): [number, number, number] {
    return [i & 255, (i >> 8) & 255, 1]
}

describeIf(isGPUAvailable(), "#1146 scatter - every instance draws, past 256", () => {
    test("a 32 x 32 grid of instances: each cell's centre carries its own ID", () => {
        const gpu = createGPUContext() as Gpu
        const stamp = whiteStamp(4)
        const N = 32, S = N * 4
        const flat: number[] = []
        for (let i = 0; i < N * N; i++) flat.push(...row((i % N) * 4 + 2, Math.floor(i / N) * 4 + 2, 0, idFor(i)))
        const res = gpu.applyScatter(stamp, S, S, flat, 0, 0, 0, 0)
        if (!res) throw new Error("applyScatter failed")
        const id = readTexture(res.idId)
        const img = readTexture(res.imageId)
        let wrong = 0
        let firstWrong = -1
        for (let i = 0; i < N * N; i++) {
            const x = (i % N) * 4 + 2, y = Math.floor(i / N) * 4 + 2
            const [r, g, b] = idFor(i)
            const got = id.at(x, y)
            const ok = got.r === r && got.g === g && got.b === b && got.a === 255 && img.at(x, y).a === 255
            if (!ok) { wrong++; if (firstWrong < 0) firstWrong = i }
        }
        expect({ wrong, firstWrong }).toEqual({ wrong: 0, firstWrong: -1 })
        gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId); gpu.releaseTexture(stamp)
    })

    test("4096 instances stacked on one tile: the last one is on top", () => {
        // More than one list flush per tile (the list holds 1024): order must
        // survive the chunking, so the topmost colour and ID are the last
        // instance's, and an instance midway can never win.
        const gpu = createGPUContext() as Gpu
        const stamp = whiteStamp(8)
        const S = 16, COUNT = 4096
        const flat: number[] = []
        for (let i = 0; i < COUNT; i++) {
            const last = i === COUNT - 1
            flat.push(...row(8, 8, 0, idFor(i), last ? [0, 1, 0] : [1, 0, 0]))
        }
        const res = gpu.applyScatter(stamp, S, S, flat, 0, 0, 0, 0)
        if (!res) throw new Error("applyScatter failed")
        const [ir, ig, ib] = idFor(COUNT - 1)
        expect(readTexture(res.idId).at(8, 8)).toEqual({ r: ir, g: ig, b: ib, a: 255 })
        const img = readTexture(res.imageId)
        expect(img.at(8, 8)).toEqual({ r: 0, g: 255, b: 0, a: 255 })
        // Outside the stamp nothing drew (liveness of the bounds above).
        expect(img.at(0, 0)).toEqual({ r: 0, g: 0, b: 0, a: 0 })
        gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId); gpu.releaseTexture(stamp)
    })

    test("a rotated stamp across a tile corner draws in all four tiles", () => {
        // An 8 px square at 45 degrees centred on (16, 16), the corner of four
        // 16 px tiles: the per-tile cull must keep it in each.
        const gpu = createGPUContext() as Gpu
        const stamp = whiteStamp(8)
        const S = 32
        const res = gpu.applyScatter(stamp, S, S, row(16, 16, Math.PI / 4, [9, 9, 9]), 0, 0, 0, 0)
        if (!res) throw new Error("applyScatter failed")
        const img = readTexture(res.imageId)
        const alphaAt = (x: number, y: number) => img.at(x, y).a
        // One covered pixel per tile, each inside the rotated square.
        expect([alphaAt(13, 13), alphaAt(20, 16), alphaAt(16, 11), alphaAt(11, 16)]).toEqual([255, 255, 255, 255])
        // The rotated square's bounding box corner is outside the square.
        expect(alphaAt(11, 11)).toBe(0)
        gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId); gpu.releaseTexture(stamp)
    })
})

describe("#1146 scatter - the node draws its whole grid", () => {
    test("the packing keeps every placement of the largest grid", () => {
        const def = getNodeRegistry().get("scatter")!
        const gx = (def.parameters!.gridX as { max: number }).max
        const gy = (def.parameters!.gridY as { max: number }).max
        const placements = computeScatterPlacements({ layout: "grid", gridX: gx, gridY: gy }, 256, 256)
        expect(placements.length).toBe(gx * gy)
        expect(flattenScatterInstances(placements, 42).length).toBe(gx * gy * SCATTER_INSTANCE_FLOATS)
    })
})

describeIf(isGPUAvailable(), "#1146 scatter - the node through the GPU", () => {
    test("Grid 32 x 32: the bottom-right cell renders", async () => {
        const gpu = createGPUContext() as Gpu
        const stamp = whiteStamp(2)
        const S = 128
        const def = getNodeRegistry().get("scatter")!
        const params = {
            ...def.getDefaultParams(), layout: "grid", gridX: 32, gridY: 32, positionJitter: 0,
            scaleMin: 1, scaleMax: 1, rotationRange: 0, opacityMin: 1, opacityMax: 1,
            width: S, height: S,
        }
        const ctx = createMockContext({
            gpu,
            outputSize: { width: S, height: S },
            getInput: (port: string) => (port === "in-image"
                ? { type: "image", handle: { id: "stamp", width: 2, height: 2, refCount: 1, textureId: stamp, isGPU: true as const } }
                : null),
        })
        const outs = await def.execute(params as never, ctx)
        const image = outs.find(o => o.portId === "out-image")!.output
        if (image.type !== "image" || !image.handle.isGPU) throw new Error("scatter emitted no GPU image")
        const img = readTexture(image.handle.textureId)
        // Cell (31, 31) is centred on (126, 126); cell (0, 0) on (2, 2).
        const alphaAt = (x: number, y: number) => img.at(x, y).a
        expect(alphaAt(2, 2)).toBe(255)
        expect(alphaAt(126, 126)).toBe(255)
        // Between cells stays clear: the grid is cells, not a fill.
        expect(alphaAt(0, 0)).toBe(0)
        for (const o of outs) if (o.output.type === "image" && o.output.handle.isGPU) gpu.releaseTexture(o.output.handle.textureId)
        gpu.releaseTexture(stamp)
    })
})
