// DirectionalWarp node tests (#173).
//
// Covers:
//   - Registry registration + port shape + default params.
//   - GPU shader dispatch: source bound primary, intensity bound in
//     additionalTextureIds, output sized to source dimensions.
//   - Param flow: angle in degrees and intensity in pixels reach the
//     shader unchanged (no conversion, no clamping); negative intensity
//     reverses direction so it MUST pass through.
//   - Error paths: missing source, missing intensity, shader failure.

import { describe, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
    PortOutput,
    ImageHandle,
} from "../src/pipeline"
import { directionalWarpNode } from "../src/nodes/filters/directionalWarp"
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
                return { textureId: "directional-warp-out-" + (nextId++), error: "" }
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

const PARAMS_DEFAULT = { angle: 0, intensity: 20 }

function makeInputs(srcId = "src-tex", intensityId = "intensity-tex"): Record<string, NodeOutput> {
    return {
        "in-image": { type: "image", handle: makeImageHandle(srcId) },
        "in-intensity": { type: "image", handle: makeImageHandle(intensityId) },
    }
}

// Registration

describe("directionalWarp node: registration", () => {
    test("is registered with the node registry", () => {
        const def = nodeRegistry.get("directionalWarp")
        expect(def).toBeTruthy()
        expect(def?.type).toBe("directionalWarp")
        expect(def?.displayName).toBe("Directional Warp")
    })

    test("has source + intensity inputs and one image output", () => {
        expect(directionalWarpNode.ports.inputs).toHaveLength(2)
        expect(directionalWarpNode.ports.inputs[0].id).toBe("in-image")
        expect(directionalWarpNode.ports.inputs[0].type).toBe("image")
        expect(directionalWarpNode.ports.inputs[1].id).toBe("in-intensity")
        expect(directionalWarpNode.ports.inputs[1].type).toBe("image")
        expect(directionalWarpNode.ports.outputs).toHaveLength(1)
        expect(directionalWarpNode.ports.outputs[0].id).toBe("out-image")
        expect(directionalWarpNode.ports.outputs[0].type).toBe("image")
    })

    test("default params: angle=0, intensity=20, Both ways off", () => {
        const defaults = directionalWarpNode.getDefaultParams()
        expect(defaults.angle).toBe(0)
        expect(defaults.intensity).toBe(20)
        expect(defaults.bothWays).toBe(false)
    })

    test("Intensity's slider spans -200..200 and a typed value may go past either end", () => {
        const schema = directionalWarpNode.parameters.intensity
        expect(schema.type).toBe("slider")
        if (schema.type !== "slider") return
        expect(schema.min).toBe(-200)
        expect(schema.max).toBe(200)
        expect(schema.allowUnbounded).toBe(true)
    })
})

// Dispatch + output shape

describe("directionalWarp node: dispatch", () => {
    test("invokes the shader once with source primary + intensity additional", async () => {
        const { gpu, stats } = createMockGpu()
        const outputs = await directionalWarpNode.execute(PARAMS_DEFAULT, makeContext(gpu, makeInputs()))

        expect(stats.shaderCalls).toHaveLength(1)
        const call = stats.shaderCalls[0]
        expect(call.inputTextureId).toBe("src-tex")
        expect(call.additional).toEqual(["intensity-tex"])

        const image = getImageOutput(outputs)
        expect(image).toBeTruthy()
        expect(image!.handle.isGPU).toBe(true)
        expect(image!.handle.textureId).toBeTruthy()
    })

    test("output dimensions match the source's dimensions, not the intensity map's", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-image": { type: "image", handle: makeImageHandle("src", 1280, 720) },
            "in-intensity": { type: "image", handle: makeImageHandle("intensity", 4096, 4096) },
        }
        await directionalWarpNode.execute(PARAMS_DEFAULT, makeContext(gpu, inputs))

        expect(stats.shaderCalls[0].width).toBe(1280)
        expect(stats.shaderCalls[0].height).toBe(720)
    })
})

// Param flow (no conversion, no clamping for angle / intensity)

describe("directionalWarp node: param flow", () => {
    test("angle reaches the shader in degrees, unchanged", async () => {
        const { gpu, stats } = createMockGpu()
        await directionalWarpNode.execute({ angle: 137.5, intensity: 20 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsX).toBe(137.5)
    })

    test("angle wraps not clamped: 540 stays 540 (shader takes cos / sin)", async () => {
        // The shader uses cos / sin which wrap naturally; the node has no
        // business clamping angle to [0, 360). Document the contract here so
        // a future "helpfully clamp angle" change fires this test.
        const { gpu, stats } = createMockGpu()
        await directionalWarpNode.execute({ angle: 540, intensity: 20 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsX).toBe(540)
    })

    test("intensity reaches the shader in pixels, unchanged", async () => {
        const { gpu, stats } = createMockGpu()
        await directionalWarpNode.execute({ angle: 0, intensity: 73.5 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsY).toBe(73.5)
    })

    test("negative intensity passes through (reverses direction in the shader)", async () => {
        // SD-parity: negative intensity is the documented way to reverse the
        // direction without flipping the angle by 180. Must NOT clamp.
        const { gpu, stats } = createMockGpu()
        await directionalWarpNode.execute({ angle: 45, intensity: -30 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsY).toBe(-30)
    })

    test("Both ways reaches the shader as params.z: 1 on, 0 off", async () => {
        const { gpu, stats } = createMockGpu()
        await directionalWarpNode.execute({ angle: 0, intensity: 20, bothWays: true }, makeContext(gpu, makeInputs()))
        await directionalWarpNode.execute({ angle: 0, intensity: 20, bothWays: false }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls.map(c => c.paramsZ)).toEqual([1, 0])
    })

    test("a board saved before Both ways (no key) runs with it off", async () => {
        const { gpu, stats } = createMockGpu()
        await directionalWarpNode.execute({ angle: 0, intensity: 20 } as never, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsZ).toBe(0)
    })

    test("zero intensity still dispatches (no early-out)", async () => {
        // The shader cost at intensity=0 is negligible; the node shouldn't
        // bypass dispatch. Locks behavior so a future "optimize" doesn't
        // create a visible discontinuity at intensity=0 (e.g. caching wrong
        // result when intensity transitions from 0 to non-zero).
        const { gpu, stats } = createMockGpu()
        await directionalWarpNode.execute({ angle: 0, intensity: 0 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls).toHaveLength(1)
        expect(stats.shaderCalls[0].paramsY).toBe(0)
    })
})

// Error paths

describe("directionalWarp node: errors", () => {
    test("missing source input waits", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-intensity": { type: "image", handle: makeImageHandle("intensity") },
        }
        const outputs = await directionalWarpNode.execute(PARAMS_DEFAULT, makeContext(gpu, inputs))
        expect(isWaiting(outputs[0].output)).toBe(true)
        expect(stats.shaderCalls).toHaveLength(0)
    })

    test("missing intensity input waits", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-image": { type: "image", handle: makeImageHandle("src") },
        }
        const outputs = await directionalWarpNode.execute(PARAMS_DEFAULT, makeContext(gpu, inputs))
        expect(isWaiting(outputs[0].output)).toBe(true)
        expect(stats.shaderCalls).toHaveLength(0)
    })

    test("shader compile / dispatch failure surfaces as a node error", async () => {
        const { gpu } = createMockGpu({ shaderReturns: null })
        const outputs = await directionalWarpNode.execute(PARAMS_DEFAULT, makeContext(gpu, makeInputs()))
        expect(outputs[0].output.type).toBe("error")
    })
})
