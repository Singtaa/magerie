// Scatter Spacing: the least room between two copies' centres (Random
// layout, Mask Use Thin), for a wood whose trees never stand in each other.
//
// What we pin:
//   - Spacing 0, or absent, is the layout without it: every copy as before.
//   - Every two kept copies are at least the spacing apart, across the edges
//     when the copies wrap; an uncrowded copy keeps its own place.
//   - A big Spacing leaves copies out, never adds any.
//   - The native layout (ScatterLayout.cpp) draws what the JS twin's list
//     draws, byte for byte, plain and wrapped.
//   - The node: the dial reaches both paths, and they place the same copies.
//   - Grid and Mask Use Place keep no spacing.

import { describe, describeIf, test, expect, readTexture } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext, ImageHandle, NodeOutput, PortOutput } from "../src/pipeline"
import {
    scatterNode, computeScatterPlacements, flattenScatterInstances, scatterLayoutRecipe,
} from "../src/nodes/generators/scatter"
import type { ScatterPlacement, ScatterPlacementParams } from "../src/nodes/generators/scatter"
import { createGPUImageHandle, createCPUImageHandle } from "../src/nodes/imageHandles"
import { createMockContext } from "./test-helpers/mock-context"

const S = 128

/** The least distance between two copies, wrapped when `wraps`. */
function closest(pl: ScatterPlacement[], wraps: boolean): number {
    let best = Infinity
    for (let i = 0; i < pl.length; i++) {
        for (let j = i + 1; j < pl.length; j++) {
            let dx = Math.abs(pl[i].cx - pl[j].cx), dy = Math.abs(pl[i].cy - pl[j].cy)
            if (wraps) {
                dx = Math.min(dx, S - dx)
                dy = Math.min(dy, S - dy)
            }
            best = Math.min(best, Math.hypot(dx, dy))
        }
    }
    return best
}

function idKeys(b: Uint8Array): Set<string> {
    const s = new Set<string>()
    for (let i = 0; i < b.length; i += 4) if (b[i + 3] === 255) s.add(`${b[i]},${b[i + 1]},${b[i + 2]}`)
    return s
}

describe("Scatter Spacing - the layout", () => {
    test("Spacing 0, or absent, is the layout without it", () => {
        const base = { seed: 21, count: 400 }
        const plain = computeScatterPlacements(base, S, S)
        expect(computeScatterPlacements({ ...base, spacing: 0 }, S, S)).toEqual(plain)
        expect(computeScatterPlacements({ ...base, spacing: 0, spacingWraps: true }, S, S)).toEqual(plain)
        expect(scatterNode.getDefaultParams!().spacing).toBe(0)
    })

    test("every two copies stand at least the spacing apart, and an uncrowded copy keeps its place", () => {
        const base = { seed: 5, count: 120 }
        const plain = computeScatterPlacements(base, S, S)
        const spaced = computeScatterPlacements({ ...base, spacing: 0.03 }, S, S)
        const minPx = 0.03 * S
        expect(closest(plain, false)).toBeLessThan(minPx)
        expect(closest(spaced, false)).toBeGreaterThanOrEqual(minPx)
        // The first copy has nothing to crowd it: where it was, and its size,
        // turn and opacity are the same draws.
        expect(spaced[0]).toEqual(plain[0])
        // Sparse enough that most copies keep their own place: only the
        // crowded ones move.
        const at = new Map(plain.map(p => [p.idx, p]))
        let kept = 0
        for (const p of spaced) {
            const q = at.get(p.idx)!
            expect(p.scale).toBe(q.scale)
            expect(p.rotation).toBe(q.rotation)
            if (p.cx === q.cx && p.cy === q.cy) kept++
        }
        expect(kept).toBeGreaterThan(spaced.length / 2)
    })

    test("wrapped copies keep the spacing across the edges", () => {
        const params = { seed: 8, count: 600, spacing: 0.06 }
        const wrapped = computeScatterPlacements({ ...params, spacingWraps: true }, S, S)
        expect(closest(wrapped, true)).toBeGreaterThanOrEqual(0.06 * S)
        // Unwrapped, some pair sits close across an edge: the wrap is real.
        expect(closest(computeScatterPlacements(params, S, S), true)).toBeLessThan(0.06 * S)
    })

    test("a big Spacing leaves copies out, never adds one", () => {
        const spaced = computeScatterPlacements({ seed: 2, count: 2000, spacing: 0.1 }, S, S)
        // A 12.8 px spacing fits well under 200 in a 128 square.
        expect(spaced.length).toBeGreaterThan(20)
        expect(spaced.length).toBeLessThan(200)
        const idxs = spaced.map(p => p.idx)
        expect(new Set(idxs).size).toBe(idxs.length)
        expect(Math.max(...idxs)).toBeLessThan(2000)
    })

    test("Grid and Mask Use Place keep no spacing", () => {
        expect(scatterLayoutRecipe({ spacing: 0.05 }).spacing).toBe(0.05)
        expect(scatterLayoutRecipe({ spacing: 0.05, layout: "grid" }).spacing).toBe(0)
        expect(scatterLayoutRecipe({ spacing: 0.05, maskMode: "place" }).spacing).toBe(0)
        const grid = { layout: "grid", seed: 4, gridX: 9, gridY: 9, positionJitter: 0.8 }
        expect(computeScatterPlacements({ ...grid, spacing: 0.2 }, S, S)).toEqual(computeScatterPlacements(grid, S, S))
    })
})

/** A 4x4 stamp of distinct opaque colours, so a moved or turned copy shows. */
function stampBytes(): Uint8Array {
    const d = new Uint8Array(4 * 4 * 4)
    for (let i = 0; i < 16; i++) d.set([(i * 37) & 255, (i * 91) & 255, (i * 53) & 255, 255], i * 4)
    return d
}

describeIf(isGPUAvailable(), "Scatter Spacing - native layout", () => {
    test("the native layout draws what the JS twin's list draws, byte for byte", () => {
        const gpu = createGPUContext()!
        const stamp = gpu.createTextureFromRGBA(stampBytes(), 4, 4)
        const draw = (list: Parameters<GPUContext["applyScatter"]>[3]) => {
            const res = gpu.applyScatter(stamp, S, S, list, 0, 0, 0, 0, 0, false, undefined, undefined, { cols: 1, rows: 1 })
            if (!res) throw new Error("applyScatter failed")
            const out = { image: readTexture(res.imageId).data, id: readTexture(res.idId).data }
            gpu.releaseTexture(res.imageId)
            gpu.releaseTexture(res.idId)
            return out
        }
        const cases: ScatterPlacementParams[] = [
            { seed: 7, count: 1500, spacing: 0.03, scaleMin: 0.8, scaleMax: 2 },
            { seed: 3.7, count: 3000, spacing: 0.05, spacingWraps: true, rotationRange: 90 },
            { seed: -12, count: 64, spacing: 0.001 },
        ]
        try {
            for (const params of cases) {
                const recipe = scatterLayoutRecipe(params)
                const native = draw(recipe)
                const twin = draw(flattenScatterInstances(computeScatterPlacements(params, S, S), recipe.seed))
                expect(native.image).toEqual(twin.image)
                expect(native.id).toEqual(twin.id)
                // Liveness: copies were drawn.
                expect(idKeys(native.id).size).toBeGreaterThan(10)
            }
        } finally { gpu.releaseTexture(stamp) }
    })
})

/** Runs the node on `gpu` (undefined = the CPU path) with a white 2 px stamp. */
async function runNode(gpu: GPUContext | undefined, params: Record<string, unknown>): Promise<{ id: Uint8Array; release: () => void }> {
    const owned: string[] = []
    let stamp: ImageHandle
    const white = new Uint8Array(16).fill(255)
    if (gpu) {
        const t = gpu.createTextureFromRGBA(white, 2, 2)
        owned.push(t)
        stamp = createGPUImageHandle("in", t, 2, 2)
    } else {
        stamp = createCPUImageHandle("in", 2, 2)
        stamp.data!.set(white)
    }
    const inputs: Record<string, NodeOutput> = { "in-image": { type: "image", handle: stamp } }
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

const NODE = { seed: 31, count: 1500, scaleMin: 1, scaleMax: 1, rotationRange: 0, opacityMin: 1, opacityMax: 1 }

describe("Scatter Spacing - the node, CPU path", () => {
    test("the dial leaves the twin's copies, each one whole", async () => {
        const { id } = await runNode(undefined, { ...NODE, spacing: 0.05 })
        // 6.4 px apart, a 2 px stamp: no copy covers another, so every kept
        // copy shows its own ID.
        const kept = computeScatterPlacements({ ...NODE, spacing: 0.05 }, S, S).length
        expect(kept).toBeLessThan(NODE.count)
        expect(idKeys(id).size).toBe(kept)
    })
})

describeIf(isGPUAvailable(), "Scatter Spacing - the node, GPU path", () => {
    test("the dial reaches the native layout, and GPU and CPU paths place the same copies", async () => {
        const gpu = createGPUContext()!
        const g = await runNode(gpu, { ...NODE, spacing: 0.05 })
        const c = await runNode(undefined, { ...NODE, spacing: 0.05 })
        const plain = await runNode(gpu, NODE)
        try {
            expect(idKeys(g.id)).toEqual(idKeys(c.id))
            expect(idKeys(g.id).size).toBeLessThan(idKeys(plain.id).size)
        } finally {
            g.release()
            c.release()
            plain.release()
        }
    })
})
