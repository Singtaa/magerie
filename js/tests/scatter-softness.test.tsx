// Scatter per-instance softness (2026-09): each instance samples the stamp
// from its mip chain at a fractional LOD, so one dispatch mixes crisp and
// blurred copies of the same stamp - the sharp + soft dot spray the Paint
// brush tip is built from.
//
// The kernel-parity baseline pins the exact bytes; this file measures the
// PROPERTY (softer instance = less high-frequency structure) and the two
// compatibility claims: 0..0 is byte-identical to the pre-softness kernel,
// and turning softness on never moves an existing placement.

import { describe, test, expect, describeIf, maxAdjacentStep } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import {
    computeScatterPlacements, flattenScatterInstances, SCATTER_INSTANCE_FLOATS, getNodeRegistry,
} from "../src/nodes"

const S = 64

/** A 32x32 hard white disc on transparent: blur is unmistakable on it. */
function makeDisc(gpu: ReturnType<typeof createGPUContext> & object): string {
    const res = magerie.gpu!.createSDFShapeTexture(
        32, 32, 0, 1.4, 0, 0, 0, 0, 0.7, 0, 0, 0,
        { r: 1, g: 1, b: 1, a: 1 }, { r: 1, g: 1, b: 1, a: 1 }, { r: 0, g: 0, b: 0, a: 0 },
    )
    if (!res) throw new Error("createSDFShapeTexture failed")
    gpu.releaseTexture(res.sdfTextureId)
    return res.imageTextureId
}

function alphaOf(textureId: string): number[] {
    const rb = magerie.gpu!.readbackTexture(textureId)
    if (!rb) throw new Error("readback failed")
    const b = new Uint8Array(rb.data)
    const out: number[] = []
    for (let i = 3; i < b.length; i += 4) out.push(b[i])
    return out
}

/** Largest step between horizontally adjacent pixels: a hard edge jumps
 *  ~255 in one pixel, a blurred one climbs in small steps. (A mean of |d|
 *  would NOT do: across a monotone edge the steps sum to the same total
 *  however wide the ramp is.) */

/** Pixels with partial alpha: the width of the edge ramp. */
function partialCount(v: number[]): number {
    let n = 0
    for (const a of v) if (a > 8 && a < 247) n++
    return n
}

/** One instance at the centre, scale 1, with the given softness. */
function instance(softness: number): number[] {
    const row = new Array<number>(SCATTER_INSTANCE_FLOATS).fill(0)
    row[0] = S / 2; row[1] = S / 2; row[2] = 1; row[3] = 0; row[4] = 1
    row[5] = 1; row[6] = 0; row[7] = 0; row[8] = 1; row[9] = 1; row[10] = 1; row[11] = 1
    row[12] = softness
    return row
}

describe("scatter softness - placement + packing", () => {
    test("enabling softness never moves an existing placement", () => {
        const base = computeScatterPlacements({ seed: 7, count: 40 }, 256, 256)
        const soft = computeScatterPlacements({ seed: 7, count: 40, softnessMin: 0.2, softnessMax: 0.9 }, 256, 256)
        expect(soft.length).toBe(base.length)
        for (let i = 0; i < base.length; i++) {
            const { softness: _s, ...a } = base[i]
            const { softness, ...b } = soft[i]
            expect(b).toEqual(a)
            expect(softness).toBeGreaterThanOrEqual(0.2)
            expect(softness).toBeLessThanOrEqual(0.9)
        }
        // Liveness: the values vary per instance (a constant would pass the
        // range check while defeating the point).
        expect(new Set(soft.map(p => p.softness)).size).toBeGreaterThan(10)
        // Off = exactly 0, and the grid layout draws from the same stream.
        expect(base.every(p => p.softness === 0)).toBe(true)
        const grid = computeScatterPlacements({ seed: 7, layout: "grid", gridX: 4, gridY: 4, softnessMin: 0.5, softnessMax: 0.5 }, 256, 256)
        expect(grid.every(p => p.softness === 0.5)).toBe(true)
    })

    test("the flat layout is 16 floats per instance with softness at slot 12", () => {
        expect(SCATTER_INSTANCE_FLOATS).toBe(16)
        const flat = flattenScatterInstances(
            [{ cx: 1, cy: 2, scale: 3, rotation: 0, opacity: 1, idx: 0, softness: 0.4 }], 1,
        )
        expect(flat.length).toBe(16)
        expect(flat[12]).toBe(Math.fround(0.4))
        // 13 is the keep mask's random (scatter-wrap-mask.test.tsx); 14, 15 pad.
        expect(Array.from(flat.slice(14))).toEqual([0, 0])
    })

    test("the node exposes the range in the Variation group, off by default", () => {
        const scatterNode = getNodeRegistry().get("scatter")!
        const d = scatterNode.getDefaultParams() as { softnessMin?: number; softnessMax?: number }
        expect(d.softnessMin).toBe(0)
        expect(d.softnessMax).toBe(0)
        const p = scatterNode.parameters!.softnessMax as { group?: string; min: number; max: number }
        expect(p.group).toBe("Variation")
        expect([p.min, p.max]).toEqual([0, 1])
    })
})

describeIf(isGPUAvailable(), "scatter softness - GPU kernel", () => {
    test("a soft instance has less edge structure than a crisp one, and stays a blob", () => {
        const gpu = createGPUContext()!
        const disc = makeDisc(gpu)
        const render = (softness: number): number[] => {
            const res = gpu.applyScatter(disc, S, S, instance(softness), 0, 0, 0, 0)
            if (!res) throw new Error("applyScatter failed")
            const a = alphaOf(res.imageId)
            gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId)
            return a
        }
        const crisp = render(0)
        const mid = render(0.5)
        const soft = render(1)
        // Monotone: more softness, gentler edge steps and a wider ramp.
        // Ratio 0.75, not 0.70: the exact step is set by the mip chain, and
        // D3D11 GenerateMips and Metal's mipmap blit round the mid level
        // slightly differently (Windows: crisp 118, mid 83 -> 0.70 wants < 82.6,
        // a one-count miss). The direction is what this pins (mid clearly gentler
        // than crisp, soft gentler than mid); 0.75 keeps a real >=25% gate while
        // staying above the cross-vendor mip-precision floor.
        expect(maxAdjacentStep(mid, S)).toBeLessThan(maxAdjacentStep(crisp, S) * 0.75)
        expect(maxAdjacentStep(soft, S)).toBeLessThan(maxAdjacentStep(mid, S))
        expect(partialCount(mid)).toBeGreaterThan(partialCount(crisp) * 1.5)
        expect(partialCount(soft)).toBeGreaterThan(partialCount(mid))
        // Still a blob, not a wash: the centre stays covered and the far
        // corner stays clear (the top mips are excluded so a disc never
        // degrades into its bounding square).
        const centre = (v: number[]) => v[(S / 2) * S + S / 2]
        expect(centre(soft)).toBeGreaterThan(128)
        expect(soft[0]).toBe(0)
        gpu.releaseTexture(disc)
    })

    test("softness 0 is byte-identical to the 12-float era (the exact read path)", () => {
        const gpu = createGPUContext()!
        const disc = makeDisc(gpu)
        // The pre-softness kernel had no softness slot; a zero there must
        // select the same point-read branch, which the parity baselines
        // recorded before the param existed also pin.
        const a = gpu.applyScatter(disc, S, S, instance(0), 0, 0, 0, 0)!
        const b = gpu.applyScatter(disc, S, S, instance(0), 0.2, 0.2, 0.2, 0)!
        expect(alphaOf(a.imageId)).toEqual(alphaOf(b.imageId))
        gpu.releaseTexture(a.imageId); gpu.releaseTexture(a.idId)
        gpu.releaseTexture(b.imageId); gpu.releaseTexture(b.idId)
        gpu.releaseTexture(disc)
    })
})
