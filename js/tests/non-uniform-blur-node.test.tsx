// NonUniformBlur tests (#173 Phase 3).
//
// Pins:
//   - Registration: node is in the registry; defaults sane; 2 image
//     inputs (source + radius map) + 1 image output.
//   - GPU shader dispatch: source bound primary, radius map bound
//     to slot 3 via additionalTextureIds; output sized to source.
//   - Param flow: maxRadius / intensity reach the shader as params.x / .y.
//   - Param clamping: maxRadius caps at 32 (MAX_RADIUS_HARD_CAP);
//     intensity floors at 0.
//   - Error paths: missing source, missing radius map, missing GPU,
//     CPU input rejected, shader failure.

import { describe, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
    PortOutput,
    ImageHandle,
} from "../src/pipeline"
import { nonUniformBlurNode } from "../src/nodes/filters/nonUniformBlur"
import { nodeRegistry } from "../src/nodes"
import { isWaiting } from "./test-helpers"

interface ShaderCall {
    source: string
    inputTextureId: string
    width: number
    height: number
    paramsX: number
    paramsY: number
    additional: string[] | undefined
}

interface GpuStats {
    shaderCalls: ShaderCall[]
}

function createMockGpu(opts: { shaderReturns?: { textureId: string; error: string } | null } = {}): { gpu: GPUContext; stats: GpuStats } {
    const stats: GpuStats = { shaderCalls: [] }
    let nextId = 1
    const gpu: GPUContext = {
        retainTexture: () => undefined,
        releaseTexture: () => undefined,
        hasTexture: () => true,
        getTextureSize: () => ({ width: 256, height: 256 }),
        compileAndRunShader: (
            source: string,
            inputTextureId: string,
            width: number,
            height: number,
            paramsX: number,
            paramsY: number,
            _paramsZ: number,
            _paramsW: number,
            additional?: string[],
        ) => {
            stats.shaderCalls.push({ source, inputTextureId, width, height, paramsX, paramsY, additional })
            if (opts.shaderReturns === undefined) {
                return { textureId: "nub-out-" + (nextId++), error: "" }
            }
            return opts.shaderReturns
        },
    } as unknown as GPUContext
    return { gpu, stats }
}

function makeGPUHandle(textureId: string, width = 256, height = 256): ImageHandle {
    return {
        id: `handle-${textureId}`,
        width,
        height,
        refCount: 1,
        textureId,
        isGPU: true,
    } as unknown as ImageHandle
}

function makeCPUHandle(width = 256, height = 256): ImageHandle {
    return {
        id: `cpu-${Math.random()}`,
        width,
        height,
        refCount: 1,
        data: new Uint8Array(width * height * 4),
        isGPU: false,
    } as unknown as ImageHandle
}

function makeContext(gpu: GPUContext | undefined, inputs: Record<string, NodeOutput>): ExecutionContext {
    return createMockContext({
        gpu,
        getInput: (id: string) => inputs[id] ?? null,
        outputSize: { width: 256, height: 256 },
    })
}

function getImageOutput(outputs: PortOutput[]): Extract<NodeOutput, { type: "image" }> | undefined {
    const found = outputs.find(o => o.output.type === "image")
    if (!found || found.output.type !== "image") return undefined
    return found.output
}

function makeInputs(srcId = "src-tex", mapId = "map-tex"): Record<string, NodeOutput> {
    return {
        "in-image": { type: "image", handle: makeGPUHandle(srcId) },
        "in-map": { type: "image", handle: makeGPUHandle(mapId) },
    }
}

describe("nonUniformBlur node: registration", () => {
    test("is registered with the node registry", () => {
        const def = nodeRegistry.get("nonUniformBlur")
        expect(def).toBeTruthy()
        expect(def?.type).toBe("nonUniformBlur")
        expect(def?.displayName).toBe("Non-Uniform Blur")
    })

    test("two image inputs (source + radius map) and one image output", () => {
        expect(nonUniformBlurNode.ports.inputs).toHaveLength(2)
        expect(nonUniformBlurNode.ports.inputs[0].id).toBe("in-image")
        expect(nonUniformBlurNode.ports.inputs[1].id).toBe("in-map")
        expect(nonUniformBlurNode.ports.outputs).toHaveLength(1)
        expect(nonUniformBlurNode.ports.outputs[0].id).toBe("out-image")
    })

    test("default params: maxRadius=12, intensity=1", () => {
        const d = nonUniformBlurNode.getDefaultParams()
        expect(d.maxRadius).toBe(12)
        expect(d.intensity).toBe(1)
    })
})

describe("nonUniformBlur node: GPU dispatch", () => {
    test("source bound as primary input; radius map bound to slot 3 via additionalTextureIds", async () => {
        const { gpu, stats } = createMockGpu()
        await nonUniformBlurNode.execute(
            { maxRadius: 10, intensity: 1 },
            makeContext(gpu, makeInputs("src-A", "map-B")),
        )
        expect(stats.shaderCalls).toHaveLength(1)
        expect(stats.shaderCalls[0].inputTextureId).toBe("src-A")
        expect(stats.shaderCalls[0].additional).toEqual(["map-B"])
    })

    test("output dimensions match the SOURCE's dimensions (not the map's)", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-image": { type: "image", handle: makeGPUHandle("src", 800, 600) },
            "in-map": { type: "image", handle: makeGPUHandle("map", 128, 128) },
        }
        const outputs = await nonUniformBlurNode.execute({ maxRadius: 10, intensity: 1 }, makeContext(gpu, inputs))
        expect(stats.shaderCalls[0].width).toBe(800)
        expect(stats.shaderCalls[0].height).toBe(600)
        const image = getImageOutput(outputs)
        expect(image?.handle.width).toBe(800)
        expect(image?.handle.height).toBe(600)
    })
})

describe("nonUniformBlur node: param flow", () => {
    test("maxRadius reaches shader as params.x", async () => {
        const { gpu, stats } = createMockGpu()
        await nonUniformBlurNode.execute({ maxRadius: 17, intensity: 1 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsX).toBe(17)
    })

    test("intensity reaches shader as params.y", async () => {
        const { gpu, stats } = createMockGpu()
        await nonUniformBlurNode.execute({ maxRadius: 12, intensity: 2.5 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsY).toBe(2.5)
    })

    test("maxRadius clamps to 32 (the in-shader hard cap)", async () => {
        const { gpu, stats } = createMockGpu()
        await nonUniformBlurNode.execute({ maxRadius: 100, intensity: 1 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsX).toBe(32)
    })

    test("maxRadius floors at 0", async () => {
        const { gpu, stats } = createMockGpu()
        await nonUniformBlurNode.execute({ maxRadius: -5, intensity: 1 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsX).toBe(0)
    })

    test("intensity floors at 0", async () => {
        const { gpu, stats } = createMockGpu()
        await nonUniformBlurNode.execute({ maxRadius: 12, intensity: -1 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsY).toBe(0)
    })
})

describe("nonUniformBlur node: error paths", () => {
    test("missing source waits", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-map": { type: "image", handle: makeGPUHandle("map") },
        }
        const outputs = await nonUniformBlurNode.execute({ maxRadius: 12, intensity: 1 }, makeContext(gpu, inputs))
        expect(isWaiting(outputs[0].output)).toBe(true)
        expect(stats.shaderCalls).toHaveLength(0)
    })

    test("missing radius map waits", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-image": { type: "image", handle: makeGPUHandle("src") },
        }
        const outputs = await nonUniformBlurNode.execute({ maxRadius: 12, intensity: 1 }, makeContext(gpu, inputs))
        expect(isWaiting(outputs[0].output)).toBe(true)
        expect(stats.shaderCalls).toHaveLength(0)
    })

    test("no GPU context returns an error (this node is GPU-only)", async () => {
        const outputs = await nonUniformBlurNode.execute({ maxRadius: 12, intensity: 1 }, makeContext(undefined, makeInputs()))
        expect(outputs[0].output.type).toBe("error")
    })

    test("CPU source input is rejected (no CPU fallback)", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-image": { type: "image", handle: makeCPUHandle() },
            "in-map": { type: "image", handle: makeGPUHandle("map") },
        }
        const outputs = await nonUniformBlurNode.execute({ maxRadius: 12, intensity: 1 }, makeContext(gpu, inputs))
        expect(outputs[0].output.type).toBe("error")
        expect(stats.shaderCalls).toHaveLength(0)
    })

    test("CPU radius map input is rejected (no CPU fallback)", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-image": { type: "image", handle: makeGPUHandle("src") },
            "in-map": { type: "image", handle: makeCPUHandle() },
        }
        const outputs = await nonUniformBlurNode.execute({ maxRadius: 12, intensity: 1 }, makeContext(gpu, inputs))
        expect(outputs[0].output.type).toBe("error")
        expect(stats.shaderCalls).toHaveLength(0)
    })

    test("shader failure surfaces as a node error", async () => {
        const { gpu } = createMockGpu({ shaderReturns: null })
        const outputs = await nonUniformBlurNode.execute({ maxRadius: 12, intensity: 1 }, makeContext(gpu, makeInputs()))
        expect(outputs[0].output.type).toBe("error")
    })
})
