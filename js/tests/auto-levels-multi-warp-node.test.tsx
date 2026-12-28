// AutoLevels + MultiDirectionalWarp tests (#173 Phase 3).
//
// AutoLevels is CPU; we verify the remap algorithmically with
// hand-built grayscale inputs of known range.
// MultiDirectionalWarp is GPU-only; we verify dispatch + param flow
// with a mock GPU.

import { describe, test, expect } from "../tests/framework"
import { createMockContext } from "./test-helpers"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
    PortOutput,
    ImageHandle,
} from "../src/pipeline"
import { autoLevelsNode } from "../src/nodes/filters/autoLevels"
import { multiDirectionalWarpNode } from "../src/nodes/filters/multiDirectionalWarp"
import { nodeRegistry } from "../src/nodes"
import { isWaiting } from "./test-helpers"

// Helpers

function cpuContext(inputs: Record<string, NodeOutput>): ExecutionContext {
    const state = new Map<string, unknown>()
    return {
        nodeId: "test",
        getInput: (id: string) => inputs[id] ?? null,
        reportProgress: () => undefined,
        isCancelled: () => false,
        readAsset: () => null,
        outputSize: { width: 32, height: 32 },
        getState: <T,>(key: string) => state.get(key) as T | undefined,
        setState: <T,>(key: string, value: T) => { state.set(key, value) },
        gpu: undefined,
    } as unknown as ExecutionContext
}

function cpuHandle(data: Uint8Array, width: number, height: number): ImageHandle {
    return { id: `cpu-${Math.random()}`, width, height, refCount: 1, data, isGPU: false } as unknown as ImageHandle
}

function gpuHandle(textureId: string, width = 256, height = 256): ImageHandle {
    return { id: `h-${textureId}`, width, height, refCount: 1, textureId, isGPU: true } as unknown as ImageHandle
}

function makeGrayImage(values: number[]): ImageHandle {
    const w = values.length
    const data = new Uint8Array(w * 4)
    for (let i = 0; i < w; i++) {
        const v = values[i]
        data[i * 4] = v
        data[i * 4 + 1] = v
        data[i * 4 + 2] = v
        data[i * 4 + 3] = 255
    }
    return cpuHandle(data, w, 1)
}

function getImage(outs: PortOutput[]): Extract<NodeOutput, { type: "image" }> | undefined {
    const f = outs.find(o => o.output.type === "image")
    if (!f || f.output.type !== "image") return undefined
    return f.output
}

// AutoLevels

describe("autoLevels: registration + defaults", () => {
    test("registered", () => {
        const def = nodeRegistry.get("autoLevels")
        expect(def).toBeTruthy()
        expect(def?.displayName).toBe("Auto Levels")
    })

    test("default mode is 'luminance'", () => {
        expect(autoLevelsNode.getDefaultParams().mode).toBe("luminance")
    })
})

describe("autoLevels: algorithm", () => {
    test("input range [50, 200] -> output range [0, 255] (luminance mode)", async () => {
        // Three-pixel grayscale: 50, 100, 200. After auto-levels:
        // min=50, max=200, range=150. Each remaps to (v-50)*255/150.
        const handle = makeGrayImage([50, 100, 200])
        const outputs = await autoLevelsNode.execute(
            { mode: "luminance" },
            cpuContext({ "in-image": { type: "image", handle } }),
        )
        const d = getImage(outputs)!.handle.data!
        expect(d[0]).toBe(0)                                  // 50 -> 0
        expect(Math.abs(d[4] - Math.round(50 * 255 / 150))).toBeLessThan(2)  // 100 -> ~85
        expect(d[8]).toBe(255)                                // 200 -> 255
    })

    test("flat input -> mid-gray output (divide-by-zero guard)", async () => {
        const handle = makeGrayImage([128, 128, 128])
        const outputs = await autoLevelsNode.execute(
            { mode: "luminance" },
            cpuContext({ "in-image": { type: "image", handle } }),
        )
        const d = getImage(outputs)!.handle.data!
        // All three pixels collapsed to the safety mid-gray.
        expect(d[0]).toBe(128)
        expect(d[4]).toBe(128)
        expect(d[8]).toBe(128)
    })

    test("luminance mode preserves hue (R/G/B remap by same scale)", async () => {
        // Single coloured pixel: r=100, g=150, b=200.
        // luma = 100 * 0.299 + 150 * 0.587 + 200 * 0.114 = 138.55
        // Single-pixel input -> lmin == lmax == 138.55 -> divide-by-zero
        // guard fires -> mid-gray. So use two pixels with different luma
        // to get a real remap.
        const data = new Uint8Array(2 * 4)
        // Pixel 0: dark blue (luma ~ 30)
        data[0] = 10; data[1] = 20; data[2] = 100; data[3] = 255
        // Pixel 1: bright red (luma ~ 90)
        data[4] = 240; data[5] = 50; data[6] = 50; data[7] = 255
        const outputs = await autoLevelsNode.execute(
            { mode: "luminance" },
            cpuContext({ "in-image": { type: "image", handle: cpuHandle(data, 2, 1) } }),
        )
        const d = getImage(outputs)!.handle.data!
        // The per-channel relationship should be preserved (channel ratios
        // change, but the scale factor is the same per pixel for all
        // channels -- so the per-pixel min/max channels stay in the
        // same order they were in the input).
        expect(d[0]).toBeLessThan(d[2])     // pixel 0 R < pixel 0 B (blue dominant)
        expect(d[4]).toBeGreaterThan(d[6])  // pixel 1 R > pixel 1 B (red dominant)
    })

    test("perChannel mode remaps R / G / B independently", async () => {
        // Two pixels: R varies, G constant, B varies inversely.
        const data = new Uint8Array(2 * 4)
        data[0] = 50; data[1] = 100; data[2] = 200; data[3] = 255
        data[4] = 150; data[5] = 100; data[6] = 100; data[7] = 255
        const outputs = await autoLevelsNode.execute(
            { mode: "perChannel" },
            cpuContext({ "in-image": { type: "image", handle: cpuHandle(data, 2, 1) } }),
        )
        const d = getImage(outputs)!.handle.data!
        // R: 50..150 -> 0..255 (both endpoints stretched).
        expect(d[0]).toBe(0)
        expect(d[4]).toBe(255)
        // B: 100..200 -> 0..255 (note B was 200 in pixel 0 and 100 in pixel 1).
        expect(d[2]).toBe(255)
        expect(d[6]).toBe(0)
    })

    test("missing input waits", async () => {
        const outputs = await autoLevelsNode.execute({ mode: "luminance" }, cpuContext({}))
        expect(isWaiting(outputs[0].output)).toBe(true)
    })
})

// MultiDirectionalWarp

interface ShaderCall {
    inputTextureId: string
    width: number
    height: number
    paramsX: number
    paramsY: number
    paramsZ: number
    additional: string[] | undefined
}

function createMockGpu(opts: { shaderReturns?: { textureId: string; error: string } | null } = {}): { gpu: GPUContext; calls: ShaderCall[] } {
    const calls: ShaderCall[] = []
    let n = 1
    const gpu: GPUContext = {
        retainTexture: () => undefined,
        releaseTexture: () => undefined,
        hasTexture: () => true,
        getTextureSize: () => ({ width: 256, height: 256 }),
        compileAndRunShader: (
            _src: string,
            inputTextureId: string,
            width: number,
            height: number,
            paramsX: number,
            paramsY: number,
            paramsZ: number,
            _w: number,
            additional?: string[],
        ) => {
            calls.push({ inputTextureId, width, height, paramsX, paramsY, paramsZ, additional })
            if (opts.shaderReturns === undefined) return { textureId: "mdw-" + (n++), error: "" }
            return opts.shaderReturns
        },
    } as unknown as GPUContext
    return { gpu, calls }
}

function gpuContext(gpu: GPUContext | undefined, inputs: Record<string, NodeOutput>): ExecutionContext {
    return createMockContext({
        nodeId: "test",
        gpu,
        getInput: (id: string) => inputs[id] ?? null,
        outputSize: { width: 256, height: 256 },
    })
}

function mdwInputs(srcId = "src", mapId = "map"): Record<string, NodeOutput> {
    return {
        "in-image": { type: "image", handle: gpuHandle(srcId) },
        "in-map": { type: "image", handle: gpuHandle(mapId) },
    }
}

describe("multiDirectionalWarp: registration + defaults", () => {
    test("registered", () => {
        const def = nodeRegistry.get("multiDirectionalWarp")
        expect(def).toBeTruthy()
        expect(def?.displayName).toBe("Multi-Directional Warp")
    })

    test("two image inputs and one output", () => {
        expect(multiDirectionalWarpNode.ports.inputs).toHaveLength(2)
        expect(multiDirectionalWarpNode.ports.outputs).toHaveLength(1)
    })

    test("defaults: count=4, intensity=8, angleOffset=0", () => {
        const d = multiDirectionalWarpNode.getDefaultParams()
        expect(d.count).toBe(4)
        expect(d.intensity).toBe(8)
        expect(d.angleOffset).toBe(0)
    })
})

describe("multiDirectionalWarp: dispatch + param flow", () => {
    test("source primary, map in additionalTextureIds", async () => {
        const { gpu, calls } = createMockGpu()
        await multiDirectionalWarpNode.execute(
            { count: 4, intensity: 8, angleOffset: 0 },
            gpuContext(gpu, mdwInputs("src-A", "map-B")),
        )
        expect(calls).toHaveLength(1)
        expect(calls[0].inputTextureId).toBe("src-A")
        expect(calls[0].additional).toEqual(["map-B"])
    })

    test("count clamps to [1, 12]", async () => {
        const { gpu, calls } = createMockGpu()
        await multiDirectionalWarpNode.execute({ count: 0, intensity: 8, angleOffset: 0 }, gpuContext(gpu, mdwInputs()))
        expect(calls[0].paramsX).toBe(1)
        await multiDirectionalWarpNode.execute({ count: 50, intensity: 8, angleOffset: 0 }, gpuContext(gpu, mdwInputs()))
        expect(calls[1].paramsX).toBe(12)
    })

    test("angleOffset converted to radians", async () => {
        const { gpu, calls } = createMockGpu()
        await multiDirectionalWarpNode.execute({ count: 4, intensity: 8, angleOffset: 180 }, gpuContext(gpu, mdwInputs()))
        expect(Math.abs(calls[0].paramsZ - Math.PI)).toBeLessThan(1e-6)
    })

    test("intensity reaches shader as params.y", async () => {
        const { gpu, calls } = createMockGpu()
        await multiDirectionalWarpNode.execute({ count: 4, intensity: 13.5, angleOffset: 0 }, gpuContext(gpu, mdwInputs()))
        expect(calls[0].paramsY).toBe(13.5)
    })
})

describe("multiDirectionalWarp: error paths", () => {
    test("missing source waits", async () => {
        const { gpu } = createMockGpu()
        const outs = await multiDirectionalWarpNode.execute(
            { count: 4, intensity: 8, angleOffset: 0 },
            gpuContext(gpu, { "in-map": { type: "image", handle: gpuHandle("map") } }),
        )
        expect(isWaiting(outs[0].output)).toBe(true)
    })

    test("missing intensity map waits", async () => {
        const { gpu } = createMockGpu()
        const outs = await multiDirectionalWarpNode.execute(
            { count: 4, intensity: 8, angleOffset: 0 },
            gpuContext(gpu, { "in-image": { type: "image", handle: gpuHandle("src") } }),
        )
        expect(isWaiting(outs[0].output)).toBe(true)
    })

    test("no GPU returns an error", async () => {
        const outs = await multiDirectionalWarpNode.execute(
            { count: 4, intensity: 8, angleOffset: 0 },
            gpuContext(undefined, mdwInputs()),
        )
        expect(outs[0].output.type).toBe("error")
    })

    test("shader failure surfaces as a node error", async () => {
        const { gpu } = createMockGpu({ shaderReturns: null })
        const outs = await multiDirectionalWarpNode.execute(
            { count: 4, intensity: 8, angleOffset: 0 },
            gpuContext(gpu, mdwInputs()),
        )
        expect(outs[0].output.type).toBe("error")
    })
})
