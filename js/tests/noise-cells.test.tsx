// Voronoi Cells variants tests (#173 Phase 2).
//
// Pins three things:
//   - Backwards compat: voronoiMode undefined -> F1 (original behaviour).
//   - JS pass-through: voronoiMode reaches gpu.createNoiseTexture as the
//     11th arg in the correct integer encoding.
//   - CPU fallback correctness: F1 / F2 / F2-F1 single-octave impls
//     return different values at the same coordinate, and the F2-F1
//     pattern has the canonical "cracks" property (smaller average
//     value than F1 because most pixels are well inside a cell where
//     d2 - d1 is small).

import { describe, describeIf, test, expect } from "./framework"
import type { ExecutionContext, NodeOutput } from "../src/pipeline"
import { noiseNode } from "../src/nodes"
import { voronoi2D, voronoi2DF2, voronoi2DEdges } from "../src/pipeline-core/noise/voronoi"
import { isGPUAvailable } from "../src/pipeline"

const VORONOI = 2

// CPU: per-mode impls return different values

describe("voronoi: CPU impls per mode", () => {
    test("F1 / F2 / F2-F1 return different values at the same coordinate", () => {
        const f1 = voronoi2D(0.3, 0.7, 42)
        const f2 = voronoi2DF2(0.3, 0.7, 42)
        const edges = voronoi2DEdges(0.3, 0.7, 42)
        // F2 should always be >= F1 (second-nearest >= nearest), often
        // strictly greater.
        expect(f2).toBeGreaterThan(f1)
        // F2-F1 is the gap; for this coordinate it should be > 0.
        expect(edges).toBeGreaterThan(0)
        // All three should differ -- if two are equal something has
        // collapsed.
        expect(f1).not.toBe(f2)
        expect(f1).not.toBe(edges)
    })

    test("F2-F1 averages lower than F1 across a sample grid (cracks pattern)", () => {
        // F2-F1 is small everywhere except at cell boundaries; F1 fills
        // each cell from edge to centre. So the field average for
        // F2-F1 should be lower than F1's.
        let sumF1 = 0, sumEdges = 0, count = 0
        const seed = 11
        for (let y = 0; y < 10; y += 0.5) {
            for (let x = 0; x < 10; x += 0.5) {
                sumF1 += voronoi2D(x, y, seed)
                sumEdges += voronoi2DEdges(x, y, seed)
                count++
            }
        }
        const avgF1 = sumF1 / count
        const avgEdges = sumEdges / count
        expect(avgEdges).toBeLessThan(avgF1)
    })
})

// noise node: voronoiMode pass-through (mock GPU)

interface NoiseCall {
    voronoiMode?: number
}

function createMockGpu(): { gpu: NonNullable<ExecutionContext["gpu"]>; lastCall: NoiseCall } {
    const lastCall: NoiseCall = {}
    const gpu = {
        createNoiseTexture(
            _w: number,
            _h: number,
            _noiseType: number,
            _scale: number,
            _seed: number,
            _octaves: number,
            _persistence: number,
            _offsetX?: number,
            _offsetY?: number,
            _scaleY?: number,
            voronoiMode?: number,
        ): string {
            lastCall.voronoiMode = voronoiMode
            return "mock-tex"
        },
        retainTexture: () => undefined,
        releaseTexture: () => undefined,
        hasTexture: () => true,
        getTextureSize: () => ({ width: 256, height: 256 }),
    } as unknown as NonNullable<ExecutionContext["gpu"]>
    return { gpu, lastCall }
}

function makeContext(gpu: ExecutionContext["gpu"]): ExecutionContext {
    const state = new Map<string, unknown>()
    return {
        nodeId: "test-node",
        getInput: () => null,
        reportProgress: () => undefined,
        isCancelled: () => false,
        readAsset: () => null,
        outputSize: { width: 32, height: 32 },
        getState: <T,>(key: string) => state.get(key) as T | undefined,
        setState: <T,>(key: string, value: T) => { state.set(key, value) },
        gpu,
    } as unknown as ExecutionContext
}

describe("noise node: voronoiMode threading to GPU", () => {
    test("default params -> voronoiMode 0 (F1)", async () => {
        const { gpu, lastCall } = createMockGpu()
        await noiseNode.execute({ ...noiseNode.getDefaultParams(), type: "voronoi" }, makeContext(gpu))
        expect(lastCall.voronoiMode).toBe(0)
    })

    test("voronoiMode='f2' -> integer 1", async () => {
        const { gpu, lastCall } = createMockGpu()
        await noiseNode.execute({ ...noiseNode.getDefaultParams(), type: "voronoi", voronoiMode: "f2" }, makeContext(gpu))
        expect(lastCall.voronoiMode).toBe(1)
    })

    test("voronoiMode='f2-f1' -> integer 2 (the cracks mode)", async () => {
        const { gpu, lastCall } = createMockGpu()
        await noiseNode.execute({ ...noiseNode.getDefaultParams(), type: "voronoi", voronoiMode: "f2-f1" }, makeContext(gpu))
        expect(lastCall.voronoiMode).toBe(2)
    })

    test("undefined voronoiMode (backwards compat) -> integer 0", async () => {
        const { gpu, lastCall } = createMockGpu()
        // Simulate a saved doc that pre-dates voronoiMode.
        const params = { ...noiseNode.getDefaultParams(), type: "voronoi" as const }
        delete (params as Record<string, unknown>).voronoiMode
        await noiseNode.execute(params, makeContext(gpu))
        expect(lastCall.voronoiMode).toBe(0)
    })
})

// End-to-end pixel verification (skip when no GPU)

describeIf(isGPUAvailable(), "voronoi cells: end-to-end pixel verification", () => {
    test("F2-F1 pixels average darker than F1 pixels (cracks dark, cells light)", () => {
        const W = 128, H = 128
        // 9-arg call = isotropic, 10th = scaleY, 11th = voronoiMode.
        const f1 = magerie.gpu.createNoiseTexture(W, H, VORONOI, 8, 7, 1, 0.5, 0, 0, 8, 0)
        const cracks = magerie.gpu.createNoiseTexture(W, H, VORONOI, 8, 7, 1, 0.5, 0, 0, 8, 2)
        expect(f1).toBeTruthy()
        expect(cracks).toBeTruthy()
        if (!f1 || !cracks) return

        try {
            const f1Data = magerie.gpu.readbackTexture?.(f1)
            const cracksData = magerie.gpu.readbackTexture?.(cracks)
            expect(f1Data).toBeTruthy()
            expect(cracksData).toBeTruthy()
            if (!f1Data || !cracksData) return

            let sumF1 = 0, sumCracks = 0
            for (let i = 0; i < f1Data.data.length; i += 4) {
                sumF1 += f1Data.data[i]
                sumCracks += cracksData.data[i]
            }
            // F2-F1 should be darker on average (cells are mostly low-d2-d1
            // interior; only thin cell boundaries are bright).
            expect(sumCracks).toBeLessThan(sumF1)
        } finally {
            magerie.gpu.releaseTexture?.(f1)
            magerie.gpu.releaseTexture?.(cracks)
        }
    })

    test("F2 pixels average BRIGHTER than F1 pixels (second-nearest > nearest)", () => {
        const W = 128, H = 128
        const f1 = magerie.gpu.createNoiseTexture(W, H, VORONOI, 8, 11, 1, 0.5, 0, 0, 8, 0)
        const f2 = magerie.gpu.createNoiseTexture(W, H, VORONOI, 8, 11, 1, 0.5, 0, 0, 8, 1)
        expect(f1).toBeTruthy()
        expect(f2).toBeTruthy()
        if (!f1 || !f2) return

        try {
            const f1Data = magerie.gpu.readbackTexture?.(f1)
            const f2Data = magerie.gpu.readbackTexture?.(f2)
            if (!f1Data || !f2Data) throw new Error("readbackTexture returned nothing for a noise texture")

            let sumF1 = 0, sumF2 = 0
            for (let i = 0; i < f1Data.data.length; i += 4) {
                sumF1 += f1Data.data[i]
                sumF2 += f2Data.data[i]
            }
            expect(sumF2).toBeGreaterThan(sumF1)
        } finally {
            magerie.gpu.releaseTexture?.(f1)
            magerie.gpu.releaseTexture?.(f2)
        }
    })
})
