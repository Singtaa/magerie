// NormalCombine tests (#173 Phase 3).
//
// Pins:
//   - Registration: node in registry; defaults sane; 2 image inputs
//     (in-a base + in-b detail) + 1 image output.
//   - GPU shader dispatch: base bound primary, detail bound via
//     additionalTextureIds; output sized to base.
//   - Param flow: weight reaches shader as params.x, clamped [0, 1].
//   - Error paths: missing base, missing detail, no GPU, shader fail.

import { describe, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
    PortOutput,
    ImageHandle,
} from "../src/pipeline"
import { normalCombineNode } from "../src/nodes/filters/normalCombine"
import { nodeRegistry } from "../src/nodes"
import { isWaiting } from "./test-helpers"

interface ShaderCall {
    inputTextureId: string
    width: number
    height: number
    paramsX: number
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
            _y: number,
            _z: number,
            _w: number,
            additional?: string[],
        ) => {
            calls.push({ inputTextureId, width, height, paramsX, additional })
            if (opts.shaderReturns === undefined) return { textureId: "nc-" + (n++), error: "" }
            return opts.shaderReturns
        },
    } as unknown as GPUContext
    return { gpu, calls }
}

function gpuHandle(textureId: string, width = 256, height = 256): ImageHandle {
    return { id: `h-${textureId}`, width, height, refCount: 1, textureId, isGPU: true } as unknown as ImageHandle
}

function makeContext(gpu: GPUContext | undefined, inputs: Record<string, NodeOutput>): ExecutionContext {
    return createMockContext({
        nodeId: "test",
        gpu,
        getInput: (id: string) => inputs[id] ?? null,
        outputSize: { width: 256, height: 256 },
    })
}

function makeInputs(baseId = "base", detailId = "det"): Record<string, NodeOutput> {
    return {
        "in-a": { type: "image", handle: gpuHandle(baseId) },
        "in-b": { type: "image", handle: gpuHandle(detailId) },
    }
}

function getImage(outs: PortOutput[]): Extract<NodeOutput, { type: "image" }> | undefined {
    const f = outs.find(o => o.output.type === "image")
    if (!f || f.output.type !== "image") return undefined
    return f.output
}

describe("normalCombine node: registration", () => {
    test("registered", () => {
        const def = nodeRegistry.get("normalCombine")
        expect(def).toBeTruthy()
        expect(def?.displayName).toBe("Normal Combine")
    })

    test("two image inputs (in-a base + in-b detail) and one output", () => {
        expect(normalCombineNode.ports.inputs).toHaveLength(2)
        expect(normalCombineNode.ports.inputs[0].id).toBe("in-a")
        expect(normalCombineNode.ports.inputs[1].id).toBe("in-b")
        expect(normalCombineNode.ports.outputs).toHaveLength(1)
        expect(normalCombineNode.ports.outputs[0].id).toBe("out-image")
    })

    test("default params: weight=1", () => {
        expect(normalCombineNode.getDefaultParams().weight).toBe(1)
    })
})

describe("normalCombine node: GPU dispatch + param flow", () => {
    test("base bound primary; detail in additionalTextureIds", async () => {
        const { gpu, calls } = createMockGpu()
        await normalCombineNode.execute({ weight: 1 }, makeContext(gpu, makeInputs("base-X", "det-Y")))
        expect(calls).toHaveLength(1)
        expect(calls[0].inputTextureId).toBe("base-X")
        expect(calls[0].additional).toEqual(["det-Y"])
    })

    test("output sized to BASE dimensions (not detail)", async () => {
        const { gpu, calls } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-a": { type: "image", handle: gpuHandle("base", 800, 600) },
            "in-b": { type: "image", handle: gpuHandle("det", 128, 128) },
        }
        const outs = await normalCombineNode.execute({ weight: 1 }, makeContext(gpu, inputs))
        expect(calls[0].width).toBe(800)
        expect(calls[0].height).toBe(600)
        expect(getImage(outs)?.handle.width).toBe(800)
    })

    test("weight reaches shader as params.x", async () => {
        const { gpu, calls } = createMockGpu()
        await normalCombineNode.execute({ weight: 0.3 }, makeContext(gpu, makeInputs()))
        expect(calls[0].paramsX).toBe(0.3)
    })

    test("weight clamps to [0, 1]", async () => {
        const { gpu, calls } = createMockGpu()
        await normalCombineNode.execute({ weight: -0.5 }, makeContext(gpu, makeInputs()))
        expect(calls[0].paramsX).toBe(0)
        await normalCombineNode.execute({ weight: 2.5 }, makeContext(gpu, makeInputs()))
        expect(calls[1].paramsX).toBe(1)
    })
})

describe("normalCombine node: error paths", () => {
    test("missing base waits", async () => {
        const { gpu, calls } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-b": { type: "image", handle: gpuHandle("det") },
        }
        const outs = await normalCombineNode.execute({ weight: 1 }, makeContext(gpu, inputs))
        expect(isWaiting(outs[0].output)).toBe(true)
        expect(calls).toHaveLength(0)
    })

    test("missing detail waits", async () => {
        const { gpu, calls } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-a": { type: "image", handle: gpuHandle("base") },
        }
        const outs = await normalCombineNode.execute({ weight: 1 }, makeContext(gpu, inputs))
        expect(isWaiting(outs[0].output)).toBe(true)
        expect(calls).toHaveLength(0)
    })

    test("no GPU returns an error", async () => {
        const outs = await normalCombineNode.execute({ weight: 1 }, makeContext(undefined, makeInputs()))
        expect(outs[0].output.type).toBe("error")
    })

    test("shader failure surfaces as a node error", async () => {
        const { gpu } = createMockGpu({ shaderReturns: null })
        const outs = await normalCombineNode.execute({ weight: 1 }, makeContext(gpu, makeInputs()))
        expect(outs[0].output.type).toBe("error")
    })
})
