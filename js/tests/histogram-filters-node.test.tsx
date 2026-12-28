// Histogram Scan + Histogram Range node tests (#173).
//
// Covers:
//   - Registry registration + port shape + default params for both.
//   - GPU shader dispatch: input bound primary, output sized to input dimensions.
//   - Param flow: position / contrast / range reach the shader as params.x / .y.
//   - Param clamping: out-of-range inputs clamp to 0..1.
//   - Error paths: missing input, shader failure.

import { describe, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
    PortOutput,
    ImageHandle,
} from "../src/pipeline"
import { histogramScanNode } from "../src/nodes/filters/histogramScan"
import { histogramRangeNode } from "../src/nodes/filters/histogramRange"
import { nodeRegistry } from "../src/nodes"
import { isWaiting } from "./test-helpers"

interface ShaderCall {
    source: string
    inputTextureId: string
    width: number
    height: number
    paramsX: number
    paramsY: number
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
        ) => {
            stats.shaderCalls.push({ source, inputTextureId, width, height, paramsX, paramsY })
            if (opts.shaderReturns === undefined) {
                return { textureId: "histogram-out-" + (nextId++), error: "" }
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

function makeInputs(srcId = "src-tex"): Record<string, NodeOutput> {
    return {
        "in-image": { type: "image", handle: makeImageHandle(srcId) },
    }
}

// Histogram Scan

describe("histogramScan node: registration", () => {
    test("is registered with the node registry", () => {
        const def = nodeRegistry.get("histogramScan")
        expect(def).toBeTruthy()
        expect(def?.type).toBe("histogramScan")
        expect(def?.displayName).toBe("Histogram Scan")
    })

    test("has one image input and one image output", () => {
        expect(histogramScanNode.ports.inputs).toHaveLength(1)
        expect(histogramScanNode.ports.inputs[0].id).toBe("in-image")
        expect(histogramScanNode.ports.outputs).toHaveLength(1)
        expect(histogramScanNode.ports.outputs[0].id).toBe("out-image")
    })

    test("default params: position=0.5, contrast=1 (hard threshold at midpoint)", () => {
        const defaults = histogramScanNode.getDefaultParams()
        expect(defaults.position).toBe(0.5)
        expect(defaults.contrast).toBe(1)
    })
})

describe("histogramScan node: param flow", () => {
    test("position reaches the shader as params.x", async () => {
        const { gpu, stats } = createMockGpu()
        await histogramScanNode.execute({ position: 0.7, contrast: 0.4 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsX).toBe(0.7)
    })

    test("contrast reaches the shader as params.y", async () => {
        const { gpu, stats } = createMockGpu()
        await histogramScanNode.execute({ position: 0.5, contrast: 0.85 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsY).toBe(0.85)
    })

    test("position clamps to [0, 1] before reaching the shader", async () => {
        const { gpu, stats } = createMockGpu()
        await histogramScanNode.execute({ position: 1.5, contrast: 1 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsX).toBe(1)
        await histogramScanNode.execute({ position: -0.3, contrast: 1 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[1].paramsX).toBe(0)
    })

    test("contrast clamps to [0, 1] before reaching the shader", async () => {
        const { gpu, stats } = createMockGpu()
        await histogramScanNode.execute({ position: 0.5, contrast: 2.0 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsY).toBe(1)
        await histogramScanNode.execute({ position: 0.5, contrast: -0.5 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[1].paramsY).toBe(0)
    })
})

describe("histogramScan node: dispatch + errors", () => {
    test("output dimensions match the input's dimensions", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-image": { type: "image", handle: makeImageHandle("src", 1024, 512) },
        }
        await histogramScanNode.execute({ position: 0.5, contrast: 1 }, makeContext(gpu, inputs))
        expect(stats.shaderCalls[0].width).toBe(1024)
        expect(stats.shaderCalls[0].height).toBe(512)

        const outputs = await histogramScanNode.execute({ position: 0.5, contrast: 1 }, makeContext(gpu, inputs))
        const image = getImageOutput(outputs)
        expect(image).toBeTruthy()
        expect(image!.handle.width).toBe(1024)
    })

    test("missing input waits", async () => {
        const { gpu, stats } = createMockGpu()
        const outputs = await histogramScanNode.execute({ position: 0.5, contrast: 1 }, makeContext(gpu, {}))
        expect(isWaiting(outputs[0].output)).toBe(true)
        expect(stats.shaderCalls).toHaveLength(0)
    })

    test("shader failure surfaces as a node error", async () => {
        const { gpu } = createMockGpu({ shaderReturns: null })
        const outputs = await histogramScanNode.execute({ position: 0.5, contrast: 1 }, makeContext(gpu, makeInputs()))
        expect(outputs[0].output.type).toBe("error")
    })
})

// Histogram Range

describe("histogramRange node: registration", () => {
    test("is registered with the node registry", () => {
        const def = nodeRegistry.get("histogramRange")
        expect(def).toBeTruthy()
        expect(def?.type).toBe("histogramRange")
        expect(def?.displayName).toBe("Histogram Range")
    })

    test("has one image input and one image output", () => {
        expect(histogramRangeNode.ports.inputs).toHaveLength(1)
        expect(histogramRangeNode.ports.inputs[0].id).toBe("in-image")
        expect(histogramRangeNode.ports.outputs).toHaveLength(1)
        expect(histogramRangeNode.ports.outputs[0].id).toBe("out-image")
    })

    test("default params: range=0.5, position=0.5", () => {
        const defaults = histogramRangeNode.getDefaultParams()
        expect(defaults.range).toBe(0.5)
        expect(defaults.position).toBe(0.5)
    })
})

describe("histogramRange node: param flow", () => {
    test("range reaches the shader as params.x", async () => {
        const { gpu, stats } = createMockGpu()
        await histogramRangeNode.execute({ range: 0.25, position: 0.5 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsX).toBe(0.25)
    })

    test("position reaches the shader as params.y", async () => {
        const { gpu, stats } = createMockGpu()
        await histogramRangeNode.execute({ range: 0.5, position: 0.8 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsY).toBe(0.8)
    })

    test("range and position clamp to [0, 1]", async () => {
        const { gpu, stats } = createMockGpu()
        await histogramRangeNode.execute({ range: 2.5, position: -0.5 }, makeContext(gpu, makeInputs()))
        expect(stats.shaderCalls[0].paramsX).toBe(1)
        expect(stats.shaderCalls[0].paramsY).toBe(0)
    })
})

describe("histogramRange node: dispatch + errors", () => {
    test("output dimensions match the input's dimensions", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-image": { type: "image", handle: makeImageHandle("src", 800, 600) },
        }
        await histogramRangeNode.execute({ range: 0.5, position: 0.5 }, makeContext(gpu, inputs))
        expect(stats.shaderCalls[0].width).toBe(800)
        expect(stats.shaderCalls[0].height).toBe(600)
    })

    test("missing input waits", async () => {
        const { gpu, stats } = createMockGpu()
        const outputs = await histogramRangeNode.execute({ range: 0.5, position: 0.5 }, makeContext(gpu, {}))
        expect(isWaiting(outputs[0].output)).toBe(true)
        expect(stats.shaderCalls).toHaveLength(0)
    })

    test("shader failure surfaces as a node error", async () => {
        const { gpu } = createMockGpu({ shaderReturns: null })
        const outputs = await histogramRangeNode.execute({ range: 0.5, position: 0.5 }, makeContext(gpu, makeInputs()))
        expect(outputs[0].output.type).toBe("error")
    })
})
