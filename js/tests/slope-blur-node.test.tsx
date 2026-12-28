// SlopeBlur node tests (#146).
//
// Covers:
//   - Registry registration + port shape + default params.
//   - GPU shader dispatch: source bound as primary input, slope bound
//     in additionalTextureIds, output sized to source dimensions.
//   - Param translation: each mode ("blur" / "max" / "min") maps to
//     the expected modeInt the shader switches on. Locks the
//     SLOPE_BLUR_MODE_INT table to the shader's branch keys.
//   - Sample clamping: out-of-range `samples` get clamped before
//     reaching the shader (preserves the [1, 64] contract).
//   - Error paths: missing source, missing slope, shader failure.

import { describe, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
    PortOutput,
    ImageHandle,
} from "../src/pipeline"
import { slopeBlurNode, SLOPE_BLUR_MODE_INT } from "../src/nodes/filters/slopeBlur"
import { nodeRegistry } from "../src/nodes"
import { isWaiting } from "./test-helpers"

interface ShaderCall {
    source: string
    inputTextureId: string
    width: number
    height: number
    paramsX: number
    paramsY: number
    paramsZ: number
    paramsW: number
    additional: string[]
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
        createBlankTexture: () => "blank-" + (nextId++),
        compileAndRunShader: (
            source: string,
            inputTextureId: string,
            width: number,
            height: number,
            paramsX: number,
            paramsY: number,
            paramsZ: number,
            paramsW: number,
            additional?: string[],
        ) => {
            stats.shaderCalls.push({
                source,
                inputTextureId,
                width, height,
                paramsX, paramsY, paramsZ, paramsW,
                additional: additional ? [...additional] : [],
            })
            if (opts.shaderReturns === undefined) {
                return { textureId: "slope-blur-out-" + (nextId++), error: "" }
            }
            return opts.shaderReturns
        },
    } as unknown as GPUContext
    return { gpu, stats }
}

function makeImageHandle(textureId: string, width = 256, height = 256): ImageHandle {
    return {
        id: `handle-${textureId}`,
        width,
        height,
        refCount: 1,
        textureId,
        isGPU: true,
    }
}

function makeContext(gpu: GPUContext, inputs: Record<string, NodeOutput>): ExecutionContext {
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

const PARAMS_DEFAULT = { intensity: 20, samples: 16, mode: "blur" as const }

function makeInputs(srcId = "src-tex", slopeId = "slope-tex"): Record<string, NodeOutput> {
    return {
        "in-image": { type: "image", handle: makeImageHandle(srcId) },
        "in-slope": { type: "image", handle: makeImageHandle(slopeId) },
    }
}

// Registration

describe("slopeBlur node: registration", () => {
    test("is registered with the node registry", () => {
        const def = nodeRegistry.get("slopeBlur")
        expect(def).toBeTruthy()
        expect(def?.type).toBe("slopeBlur")
        expect(def?.displayName).toBe("Slope Blur")
    })

    test("has source + slope inputs and one image output", () => {
        expect(slopeBlurNode.ports.inputs).toHaveLength(2)
        expect(slopeBlurNode.ports.inputs[0].id).toBe("in-image")
        expect(slopeBlurNode.ports.inputs[0].type).toBe("image")
        expect(slopeBlurNode.ports.inputs[1].id).toBe("in-slope")
        expect(slopeBlurNode.ports.inputs[1].type).toBe("image")
        expect(slopeBlurNode.ports.outputs).toHaveLength(1)
        expect(slopeBlurNode.ports.outputs[0].id).toBe("out-image")
        expect(slopeBlurNode.ports.outputs[0].type).toBe("image")
    })

    test("default params: intensity=20, samples=16, mode=blur", () => {
        const defaults = slopeBlurNode.getDefaultParams()
        expect(defaults.intensity).toBe(20)
        expect(defaults.samples).toBe(16)
        expect(defaults.mode).toBe("blur")
    })
})

// Dispatch + output shape

describe("slopeBlur node: dispatch", () => {
    test("invokes the shader once with source primary + slope additional", async () => {
        const { gpu, stats } = createMockGpu()
        const outputs = await slopeBlurNode.execute(PARAMS_DEFAULT, makeContext(gpu, makeInputs()))

        expect(stats.shaderCalls).toHaveLength(1)
        const call = stats.shaderCalls[0]
        // Source is the primary inputTextureId (slots 0 + 1 in the shader).
        expect(call.inputTextureId).toBe("src-tex")
        // Slope binds at additional[0] (slot 3 in the shader).
        expect(call.additional).toEqual(["slope-tex"])

        const image = getImageOutput(outputs)
        expect(image).toBeTruthy()
        expect(image!.handle.isGPU).toBe(true)
        expect(image!.handle.textureId).toBeTruthy()
    })

    test("output dimensions match the source's dimensions, not the slope's", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-image": { type: "image", handle: makeImageHandle("src", 1280, 720) },
            "in-slope": { type: "image", handle: makeImageHandle("slp", 4096, 4096) },
        }
        await slopeBlurNode.execute(PARAMS_DEFAULT, makeContext(gpu, inputs))

        expect(stats.shaderCalls[0].width).toBe(1280)
        expect(stats.shaderCalls[0].height).toBe(720)
    })
})

// Mode translation

describe("slopeBlur node: mode translation", () => {
    // The shader's branch keys must stay in step with SLOPE_BLUR_MODE_INT.
    // If anyone tweaks the int values in one place and not the other, this
    // fires before users notice the wrong-mode visual.
    test("blur -> 0", async () => {
        const { gpu, stats } = createMockGpu()
        await slopeBlurNode.execute({ ...PARAMS_DEFAULT, mode: "blur" }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsZ).toBe(SLOPE_BLUR_MODE_INT.blur)
        expect(stats.shaderCalls[0].paramsZ).toBe(0)
    })

    test("max -> 1", async () => {
        const { gpu, stats } = createMockGpu()
        await slopeBlurNode.execute({ ...PARAMS_DEFAULT, mode: "max" }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsZ).toBe(SLOPE_BLUR_MODE_INT.max)
        expect(stats.shaderCalls[0].paramsZ).toBe(1)
    })

    test("min -> 2", async () => {
        const { gpu, stats } = createMockGpu()
        await slopeBlurNode.execute({ ...PARAMS_DEFAULT, mode: "min" }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsZ).toBe(SLOPE_BLUR_MODE_INT.min)
        expect(stats.shaderCalls[0].paramsZ).toBe(2)
    })
})

// Sample / intensity clamping

describe("slopeBlur node: param clamping", () => {
    test("samples below 1 round up to 1", async () => {
        const { gpu, stats } = createMockGpu()
        await slopeBlurNode.execute({ ...PARAMS_DEFAULT, samples: 0 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsY).toBe(1)
    })

    test("samples above 64 clamp to 64", async () => {
        const { gpu, stats } = createMockGpu()
        await slopeBlurNode.execute({ ...PARAMS_DEFAULT, samples: 999 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsY).toBe(64)
    })

    test("negative intensity floors to 0", async () => {
        const { gpu, stats } = createMockGpu()
        await slopeBlurNode.execute({ ...PARAMS_DEFAULT, intensity: -5 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsX).toBe(0)
    })
})

// Error paths

describe("slopeBlur node: errors", () => {
    test("missing source input waits (slope alone is meaningless)", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-slope": { type: "image", handle: makeImageHandle("slp") },
        }
        const outputs = await slopeBlurNode.execute(PARAMS_DEFAULT, makeContext(gpu, inputs))
        expect(isWaiting(outputs[0].output)).toBe(true)
        expect(stats.shaderCalls).toHaveLength(0)
    })

    test("missing slope input waits (source alone has nothing to direct the blur)", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-image": { type: "image", handle: makeImageHandle("src") },
        }
        const outputs = await slopeBlurNode.execute(PARAMS_DEFAULT, makeContext(gpu, inputs))
        expect(isWaiting(outputs[0].output)).toBe(true)
        expect(stats.shaderCalls).toHaveLength(0)
    })

    test("shader compile / dispatch failure surfaces as a node error", async () => {
        const { gpu } = createMockGpu({ shaderReturns: null })
        const outputs = await slopeBlurNode.execute(PARAMS_DEFAULT, makeContext(gpu, makeInputs()))
        expect(outputs[0].output.type).toBe("error")
    })
})
