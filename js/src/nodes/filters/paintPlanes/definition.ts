// Cuts a value into a few flat planes with crisp borders: the painted-texture
// way to keep form readable from far off, where a soft gradient reads as
// mush. core.ts says how.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { PaintPlanesParams } from "../../../node-types"
import type { GPUOpInput, GPUOpResult } from "../../types"
import { gpuOpOutputs } from "../../_gpuOp"
import { createCPUImageHandle } from "../../imageHandles"
import { defineFilterKernel, LUMA_HELPER } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles } from "../../_edges"
import { applyGaussianBlur } from "../../_gaussianBlur"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import { waitingFor } from "../../_waiting"
import { PAINT_PLANES_BODY, paintPlanesCPU } from "./core"

const PAINT_PLANES_KERNEL = defineFilterKernel({
    name: "paintPlanes",
    edges: true,
    extraInputs: 2,
    prelude: LUMA_HELPER,
    body: PAINT_PLANES_BODY,
})

const DEFAULTS: PaintPlanesParams = {
    levels: 6,
    smooth: 2,
    soften: 0.6,
    edges: EDGES_DEFAULT,
}

/** The GPU path: blur, range, cut. */
function runPaintPlanesGPU(gpu: GPUContext, input: GPUOpInput, params: Partial<PaintPlanesParams>): GPUOpResult {
    const p = { ...DEFAULTS, ...params }
    if (!gpu.computeHistogramRange) return { error: "Paint Planes needs computeHistogramRange" }
    const wrap = resolveEdges(p.edges, input)
    const { textureId, width: w, height: h } = input
    // 32-bit floats: the cut's borders amplify a stored blur's rounding (core.ts).
    const blurred = applyGaussianBlur(gpu, textureId, w, h, p.smooth, wrap, ShaderOutputFormat.RGBA32F)
    const value = blurred ?? textureId
    const range = gpu.computeHistogramRange(value, 0)
    try {
        if (!range) return { error: "Paint Planes: the value's range failed" }
        const result = gpu.compileAndRunShader(
            PAINT_PLANES_KERNEL.forPlatform(wrap), value, w, h,
            Math.max(2, Math.round(p.levels)), Math.max(0, p.soften), 0, 0,
            // The input's own format: the float value must not widen it.
            [range, textureId], undefined, gpu.getTextureFormat?.(textureId) ?? ShaderOutputFormat.RGBA8,
        )
        if (!result || !result.textureId) return { error: result?.error || "Paint Planes shader failed" }
        return { textureId: result.textureId, width: w, height: h, tiles: wrap }
    } finally {
        if (range) gpu.releaseTexture(range)
        if (blurred) gpu.releaseTexture(blurred)
    }
}

export const paintPlanesNode: NodeDefinition<"paintPlanes"> = {
    type: "paintPlanes",
    displayName: "Paint Planes",
    searchAliases: ["planes", "posterize", "steps", "flat shading", "cel", "toon", "value planes"],
    description: "Cuts a grey value into a few flat planes with crisp borders, so forms read from far off",
    category: "FILTERS",
    family: "adjustments",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Value", type: "image" }],
        outputs: [{ id: "out-image", name: "Planes", type: "image" }],
    },

    parameters: {
        levels: {
            animatable: true,
            type: "slider",
            label: "Levels",
            description: "How many flat planes the value is cut into, darkest to lightest. Around 6 reads as painted rock; 3 as a bold cartoon",
            default: DEFAULTS.levels,
            min: 2,
            max: 16,
            step: 1,
        },
        smooth: {
            animatable: true,
            type: "slider",
            label: "Smooth",
            description: "How far, in pixels, the value is softened before the cut, so the planes follow the big forms and not the grain. Around 2 on a 512 px tile; more gives fewer, broader planes",
            default: DEFAULTS.smooth,
            min: 0,
            max: 32,
            step: 0.5,
            unit: "px",
        },
        soften: {
            animatable: true,
            type: "slider",
            label: "Soften",
            description: "How wide each border between planes is, in pixels. Around 0.6 keeps it crisp without jagged steps; 3 or more gives soft painted edges",
            default: DEFAULTS.soften,
            min: 0,
            max: 8,
            step: 0.1,
            unit: "px",
        },
        edges: EDGES_PARAM,
    },

    getDefaultParams(): PaintPlanesParams {
        return { ...DEFAULTS }
    },

    async execute(params: PaintPlanesParams, context: ExecutionContext): Promise<PortOutput[]> {
        const input = context.getInput("in-image")
        if (!input || input.type !== "image") return waitingFor("in-image")
        if (context.isCancelled()) return [{ portId: "out-image", output: { type: "empty" } }]

        const p: PaintPlanesParams = { ...DEFAULTS, ...params }
        const inputHandle = input.handle
        const wrap = resolveEdges(p.edges, inputHandle)

        const textureId = gpuTextureId(inputHandle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            const r = runPaintPlanesGPU(gpu, { textureId, width: inputHandle.width, height: inputHandle.height, tiles: inputHandle.tiles }, p)
            return "error" in r ? undefined : gpuOpOutputs("paintPlanes", r)
        } : null

        return runKernelOrFallback(context, "Paint Planes", kernel, () => {
            if (inputHandle.isGPU) {
                return [{ portId: "out-image", output: { type: "error", message: "Paint Planes: GPU input but GPU path unavailable" } }]
            }
            const { width: w, height: h } = inputHandle
            const handle = markTiles(createCPUImageHandle("paintPlanes", w, h), wrap)
            handle.data.set(paintPlanesCPU(inputHandle.data, w, h, p, wrap))
            return [{ portId: "out-image", output: { type: "image", handle } }]
        })
    },
}
