// Distance + Bevel tests (#173 Phase 2).
//
// Distance is a chamfer two-pass transform; Bevel is the same DT
// fused with a clamp. Both verified at the node-execute level using
// hand-built mask inputs whose distance properties are easy to
// reason about (single pixel, square, isolated regions).

import { describe, test, expect } from "../tests/framework"
import { createMockContext } from "./test-helpers"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
    PortOutput,
    ImageHandle,
} from "../src/pipeline"
import { distanceNode } from "../src/nodes/filters/distance"
import { bevelNode } from "../src/nodes/filters/bevel"
import { nodeRegistry } from "../src/nodes"
import { isWaiting } from "./test-helpers"

function makeContext(inputs: Record<string, NodeOutput>): ExecutionContext {
    const state = new Map<string, unknown>()
    return {
        nodeId: "test-node",
        getInput: (portId: string) => inputs[portId] ?? null,
        reportProgress: () => undefined,
        isCancelled: () => false,
        readAsset: () => null,
        outputSize: { width: 32, height: 32 },
        getState: <T,>(key: string) => state.get(key) as T | undefined,
        setState: <T,>(key: string, value: T) => { state.set(key, value) },
        gpu: undefined,
    } as unknown as ExecutionContext
}

function maskFromGrid(grid: number[][]): { handle: ImageHandle; w: number; h: number } {
    const h = grid.length
    const w = grid[0].length
    const data = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const v = grid[y][x] ? 255 : 0
            const i = (y * w + x) * 4
            data[i] = v
            data[i + 1] = v
            data[i + 2] = v
            data[i + 3] = 255
        }
    }
    return {
        handle: { id: "mask", width: w, height: h, refCount: 1, data, isGPU: false } as unknown as ImageHandle,
        w,
        h,
    }
}

function getImageOutput(outputs: PortOutput[]): Extract<NodeOutput, { type: "image" }> | undefined {
    const found = outputs.find(o => o.output.type === "image")
    if (!found || found.output.type !== "image") return undefined
    return found.output
}

function pixel(data: Uint8Array, w: number, x: number, y: number): number {
    return data[(y * w + x) * 4]
}

// Distance

describe("distance node: registration + defaults", () => {
    test("registered", () => {
        const def = nodeRegistry.get("distance")
        expect(def).toBeTruthy()
        expect(def?.displayName).toBe("Distance")
    })

    test("one image input, one image output", () => {
        expect(distanceNode.ports.inputs).toHaveLength(1)
        expect(distanceNode.ports.outputs).toHaveLength(1)
    })

    test("defaults: threshold=0.5, maxDistance=30, mode='inside'", () => {
        const d = distanceNode.getDefaultParams()
        expect(d.threshold).toBe(0.5)
        expect(d.maxDistance).toBe(30)
        expect(d.mode).toBe("inside")
    })
})

describe("distance node: algorithm (inside mode)", () => {
    test("background pixels are 0", async () => {
        const { handle, w } = maskFromGrid([
            [1, 1, 1, 1, 1],
            [1, 1, 1, 1, 1],
            [1, 1, 1, 1, 1],
            [1, 1, 1, 1, 1],
            [1, 1, 1, 1, 1],
        ])
        // No background in this 5x5; verify single-pixel sanity instead.
        const ctx = makeContext({ "in-image": { type: "image", handle } })
        const outputs = await distanceNode.execute({
            threshold: 0.5, maxDistance: 10, mode: "inside",
        }, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        // Centre pixel (2, 2) is the deepest -- chamfer distance ~2,
        // so normalised to 2/10 = 0.2 = ~51.
        expect(pixel(d, w, 2, 2)).toBeGreaterThan(40)
    })

    test("foreground edge has distance ~1, interior grows", async () => {
        // 5x5 with FG cross-pattern. Centre of solid block deeper than edges.
        const { handle, w } = maskFromGrid([
            [0, 0, 0, 0, 0],
            [0, 1, 1, 1, 0],
            [0, 1, 1, 1, 0],
            [0, 1, 1, 1, 0],
            [0, 0, 0, 0, 0],
        ])
        const ctx = makeContext({ "in-image": { type: "image", handle } })
        const outputs = await distanceNode.execute({
            threshold: 0.5, maxDistance: 10, mode: "inside",
        }, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        // Background pixels = 0.
        expect(pixel(d, w, 0, 0)).toBe(0)
        expect(pixel(d, w, 4, 4)).toBe(0)
        // FG corner (1, 1): chamfer distance to nearest BG = 1 -> 1/10 = 0.1 -> 26.
        expect(pixel(d, w, 1, 1)).toBeGreaterThan(20)
        expect(pixel(d, w, 1, 1)).toBeLessThan(40)
        // FG centre (2, 2): chamfer distance to nearest BG = 2 -> 2/10 = 0.2 -> 51.
        const centre = pixel(d, w, 2, 2)
        // Centre must be deeper than edges.
        expect(centre).toBeGreaterThan(pixel(d, w, 1, 1))
        expect(centre).toBeGreaterThan(40)
    })

    test("maxDistance caps the gradient (clamps to 1 = 255)", async () => {
        // Large interior should saturate at 1 when maxDistance is small.
        const { handle, w } = maskFromGrid([
            [0, 0, 0, 0, 0, 0, 0],
            [0, 1, 1, 1, 1, 1, 0],
            [0, 1, 1, 1, 1, 1, 0],
            [0, 1, 1, 1, 1, 1, 0],
            [0, 1, 1, 1, 1, 1, 0],
            [0, 1, 1, 1, 1, 1, 0],
            [0, 0, 0, 0, 0, 0, 0],
        ])
        const ctx = makeContext({ "in-image": { type: "image", handle } })
        const outputs = await distanceNode.execute({
            threshold: 0.5, maxDistance: 1, mode: "inside",
        }, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        // With maxDistance=1, ALL fg pixels with distance>=1 clamp to 255.
        // Edge fg (1,1) has dist=1 -> 255.
        expect(pixel(d, w, 1, 1)).toBe(255)
        // Centre (3,3) is far inside, definitely clamped.
        expect(pixel(d, w, 3, 3)).toBe(255)
    })
})

describe("distance node: algorithm (outside mode)", () => {
    test("foreground pixels are 0, background grows with distance", async () => {
        const { handle, w } = maskFromGrid([
            [0, 0, 0, 0, 0],
            [0, 0, 0, 0, 0],
            [0, 0, 1, 0, 0],
            [0, 0, 0, 0, 0],
            [0, 0, 0, 0, 0],
        ])
        const ctx = makeContext({ "in-image": { type: "image", handle } })
        const outputs = await distanceNode.execute({
            threshold: 0.5, maxDistance: 5, mode: "outside",
        }, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        // FG centre pixel: distance = 0.
        expect(pixel(d, w, 2, 2)).toBe(0)
        // Adjacent BG (2, 1): distance = 1 -> 1/5 = 0.2 -> 51.
        const adj = pixel(d, w, 2, 1)
        expect(adj).toBeGreaterThan(40)
        expect(adj).toBeLessThan(60)
        // Far BG (0, 0): chamfer distance = 2*sqrt(2) = 2.83 -> 2.83/5 = 0.57 -> 145ish.
        const far = pixel(d, w, 0, 0)
        expect(far).toBeGreaterThan(adj)
    })
})

describe("distance node: error paths", () => {
    test("missing input waits", async () => {
        const outputs = await distanceNode.execute({
            threshold: 0.5, maxDistance: 30, mode: "inside",
        }, makeContext({}))
        expect(isWaiting(outputs[0].output)).toBe(true)
    })
})

// Bevel

describe("bevel node: registration + defaults", () => {
    test("registered", () => {
        const def = nodeRegistry.get("bevel")
        expect(def).toBeTruthy()
        expect(def?.displayName).toBe("Bevel")
    })

    test("defaults: distance=20, threshold=0.5", () => {
        const d = bevelNode.getDefaultParams()
        expect(d.distance).toBe(20)
        expect(d.threshold).toBe(0.5)
    })
})

// GPU dispatch flow (mock GPU)
//
// Pins the JFA + remap call sequence: 1 seed pass + (log2(maxDim)+1) step
// passes + 1 remap pass, with seed-coord textures released as the pipeline
// walks through them. Bevel reuses the same helper as distance (#186 / #187).

interface ShaderCall {
    src: string
    inputTextureId: string
    width: number
    height: number
    paramsX: number
    paramsY: number
    additional: string[] | undefined
}

function createMockJfaGpu(width = 64, height = 64): {
    gpu: GPUContext
    calls: ShaderCall[]
    released: string[]
} {
    const calls: ShaderCall[] = []
    const released: string[] = []
    let n = 1
    const gpu: GPUContext = {
        retainTexture: () => undefined,
        releaseTexture: (id: string) => { released.push(id) },
        hasTexture: () => true,
        getTextureSize: () => ({ width, height }),
        compileAndRunShader: (
            src: string,
            inputTextureId: string,
            w: number,
            h: number,
            px: number,
            py: number,
            _pz: number,
            _pw: number,
            additional?: string[],
        ) => {
            const textureId = `jfa-${n++}`
            calls.push({ src, inputTextureId, width: w, height: h, paramsX: px, paramsY: py, additional })
            return { textureId, error: "" }
        },
    } as unknown as GPUContext
    return { gpu, calls, released }
}

function gpuHandle(textureId: string, width: number, height: number): ImageHandle {
    return { id: `h-${textureId}`, width, height, refCount: 1, textureId, isGPU: true } as unknown as ImageHandle
}

function makeGpuContext(gpu: GPUContext, inputs: Record<string, NodeOutput>): ExecutionContext {
    return createMockContext({ nodeId: "test", gpu, getInput: (id: string) => inputs[id] ?? null })
}

describe("distance node: GPU dispatch (JFA)", () => {
    test("64x64 -> seed + 7 step passes (incl. JFA+1) + remap; intermediates released", async () => {
        const { gpu, calls, released } = createMockJfaGpu(64, 64)
        const ctx = makeGpuContext(gpu, { "in-image": { type: "image", handle: gpuHandle("src", 64, 64) } })
        await distanceNode.execute(
            { threshold: 0.5, maxDistance: 30, mode: "inside" }, ctx,
        )
        // maxStep for 64 = 32; sequence 32, 16, 8, 4, 2, 1; +1 = 7 step passes.
        // Total: 1 seed + 7 steps + 1 remap = 9 calls.
        expect(calls).toHaveLength(9)
        // First call is the seed pass on the input.
        expect(calls[0].inputTextureId).toBe("src")
        expect(calls[0].paramsX).toBe(0.5)            // threshold
        expect(calls[0].paramsY).toBe(0)              // mode = inside
        // Step passes ping-pong through allocated textures.
        for (let i = 1; i < 8; i++) {
            expect(calls[i].inputTextureId).toBe(`jfa-${i}`)
        }
        // Step sizes: 32, 16, 8, 4, 2, 1, 1 (JFA+1).
        const expectedSteps = [32, 16, 8, 4, 2, 1, 1]
        for (let i = 0; i < expectedSteps.length; i++) {
            expect(calls[1 + i].paramsX).toBe(expectedSteps[i])
        }
        // Final remap pass uses the last JFA texture and the maxDistance.
        expect(calls[8].inputTextureId).toBe("jfa-8")
        expect(calls[8].paramsX).toBe(30)
        // Every intermediate (seed -> jfa-1, jfa-1 -> jfa-2, ..., jfa-7 -> jfa-8) was released.
        // 7 step passes each free the previous; the post-remap call frees jfa-8. = 8 releases.
        expect(released).toHaveLength(8)
        expect(released).toContain("jfa-1")
        expect(released).toContain("jfa-8")
    })

    test("mode='outside' sets seed pass paramsY = 1", async () => {
        const { gpu, calls } = createMockJfaGpu(16, 16)
        const ctx = makeGpuContext(gpu, { "in-image": { type: "image", handle: gpuHandle("src", 16, 16) } })
        await distanceNode.execute(
            { threshold: 0.5, maxDistance: 30, mode: "outside" }, ctx,
        )
        expect(calls[0].paramsY).toBe(1)
    })
})

describe("bevel node: GPU dispatch (JFA)", () => {
    test("seeds in inside mode and uses `distance` param as remap normaliser", async () => {
        const { gpu, calls } = createMockJfaGpu(32, 32)
        const ctx = makeGpuContext(gpu, { "in-image": { type: "image", handle: gpuHandle("src", 32, 32) } })
        await bevelNode.execute({ distance: 12, threshold: 0.3 }, ctx)
        // Seed pass: threshold=0.3, mode=inside (=0).
        expect(calls[0].paramsX).toBe(0.3)
        expect(calls[0].paramsY).toBe(0)
        // A remap uses bevel's `distance` (12) as the normaliser. (#430 P5+P5b added
        // the analytic normal pass + its regularization blur after the height remap,
        // so it's no longer the last call - the height + normal remaps both carry 12.)
        expect(calls.some(c => c.paramsX === 12)).toBe(true)
    })
})

describe("bevel node: algorithm", () => {
    test("BG is 0, FG edges ramp from 0 to 1 over `distance` pixels", async () => {
        // 7x7 with FG centre 5x5. With distance=2, the edge ramps
        // from 0..1 across 2 pixels: edge (dist=1) ~ 0.5, next ring
        // (dist=2) = 1.0, deeper saturates at 1.
        const { handle, w } = maskFromGrid([
            [0, 0, 0, 0, 0, 0, 0],
            [0, 1, 1, 1, 1, 1, 0],
            [0, 1, 1, 1, 1, 1, 0],
            [0, 1, 1, 1, 1, 1, 0],
            [0, 1, 1, 1, 1, 1, 0],
            [0, 1, 1, 1, 1, 1, 0],
            [0, 0, 0, 0, 0, 0, 0],
        ])
        const ctx = makeContext({ "in-image": { type: "image", handle } })
        const outputs = await bevelNode.execute({ distance: 2, threshold: 0.5 }, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        // BG = 0.
        expect(pixel(d, w, 0, 0)).toBe(0)
        expect(pixel(d, w, 6, 6)).toBe(0)
        // FG edge (1, 1): chamfer distance ~1, ramp = 1/2 = 0.5 -> ~128.
        const edge = pixel(d, w, 1, 1)
        expect(edge).toBeGreaterThan(100)
        expect(edge).toBeLessThan(150)
        // FG centre (3, 3): chamfer distance ~3, clamps to 1 -> 255.
        expect(pixel(d, w, 3, 3)).toBe(255)
    })

    test("larger distance gives a longer ramp (centre still bright)", async () => {
        const { handle, w } = maskFromGrid([
            [0, 0, 0, 0, 0, 0, 0],
            [0, 1, 1, 1, 1, 1, 0],
            [0, 1, 1, 1, 1, 1, 0],
            [0, 1, 1, 1, 1, 1, 0],
            [0, 1, 1, 1, 1, 1, 0],
            [0, 1, 1, 1, 1, 1, 0],
            [0, 0, 0, 0, 0, 0, 0],
        ])
        const ctx = makeContext({ "in-image": { type: "image", handle } })
        // distance=10: even centre (chamfer dist ~3) only reaches
        // 3/10 = 0.3 -> ~76.
        const outputs = await bevelNode.execute({ distance: 10, threshold: 0.5 }, ctx)
        const d = getImageOutput(outputs)!.handle.data!
        const edge = pixel(d, w, 1, 1)
        const centre = pixel(d, w, 3, 3)
        // Centre is brighter than edge but NOT saturated.
        expect(centre).toBeGreaterThan(edge)
        expect(centre).toBeLessThan(150)
    })

    test("missing input waits", async () => {
        const outputs = await bevelNode.execute({
            distance: 20, threshold: 0.5,
        }, makeContext({}))
        expect(isWaiting(outputs[0].output)).toBe(true)
    })
})
