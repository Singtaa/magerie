// Breaks up a clean picture with painterly dabs of light and dark at two
// sizes, then smears it a little along a slow flow, so a procedural surface
// reads as painted rather than computed. core.ts says how.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { PaintMottleParams } from "../../../node-types"
import type { GPUOpInput, GPUOpResult } from "../../types"
import { gpuOpOutputs } from "../../_gpuOp"
import { createCPUImageHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles } from "../../_edges"
import { waitingFor } from "../../_waiting"
import { PAINT_NOISE_PRELUDE } from "../../_paintNoise"
import { PAINT_MOTTLE_PRELUDE, PAINT_MOTTLE_BODY, paintMottleCPU, mottlePeriods } from "./core"

const PAINT_MOTTLE_KERNEL = defineFilterKernel({
    name: "paintMottle",
    edges: true,
    prelude: PAINT_NOISE_PRELUDE + PAINT_MOTTLE_PRELUDE,
    uniforms: 2,
    body: PAINT_MOTTLE_BODY,
})

const DEFAULTS: PaintMottleParams = {
    amount: 0.3,
    scale: 7,
    fineScale: 22,
    levels: 5,
    smear: 3,
    seed: 1,
    edges: EDGES_DEFAULT,
}

/** The GPU path. */
function runPaintMottleGPU(gpu: GPUContext, input: GPUOpInput, params: Partial<PaintMottleParams>): GPUOpResult {
    const p = { ...DEFAULTS, ...params }
    const wrap = resolveEdges(p.edges, input)
    const [big, fine, flow] = mottlePeriods(p, input.width, input.height)
    const result = gpu.compileAndRunShader(
        PAINT_MOTTLE_KERNEL.forPlatform(wrap),
        input.textureId,
        input.width,
        input.height,
        p.amount, Math.max(2, Math.round(p.levels)), Math.max(0, p.smear), Math.round(p.seed),
        undefined,
        [big[0], big[1], fine[0], fine[1], flow[0], flow[1], 0, 0],
    )
    if (!result || !result.textureId) return { error: result?.error || "Paint Mottle shader failed" }
    return { textureId: result.textureId, width: input.width, height: input.height, tiles: wrap }
}

export const paintMottleNode: NodeDefinition<"paintMottle"> = {
    type: "paintMottle",
    displayName: "Paint Mottle",
    searchAliases: ["dirt", "breakup", "grunge", "painterly", "dabs", "strokes", "smear"],
    description: "Breaks up a clean picture with painted dabs at two sizes, smeared along a slow flow",
    category: "FILTERS",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        amount: {
            animatable: true,
            type: "slider",
            label: "Amount",
            description: "How strongly the dabs show. Around 30% breaks up a clean grass or soil; past 60% they take over. Rock usually wants less: dabs on it read as pits",
            default: DEFAULTS.amount,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
        },
        scale: {
            animatable: true,
            type: "slider",
            label: "Scale",
            description: "How many big dabs fit across the picture. Around 7 on a 512 px tile",
            default: DEFAULTS.scale,
            min: 1,
            max: 64,
            step: 1,
        },
        fineScale: {
            animatable: true,
            type: "slider",
            label: "Fine Scale",
            description: "How many small dabs fit across, laid over the big ones. Around three times Scale",
            default: DEFAULTS.fineScale,
            min: 1,
            max: 128,
            step: 1,
        },
        levels: {
            animatable: true,
            type: "slider",
            label: "Levels",
            description: "How many flat tones each layer of dabs is cut into. Few (3-5) read as brush strokes; many read as soft noise",
            default: DEFAULTS.levels,
            min: 2,
            max: 16,
            step: 1,
        },
        smear: {
            animatable: true,
            type: "slider",
            label: "Smear",
            description: "How far, in pixels, everything is dragged along a slow flow, like a dry brush pulled across. 0 leaves the picture sharp; around 3 softens it",
            default: DEFAULTS.smear,
            min: 0,
            max: 32,
            step: 0.5,
            unit: "px",
        },
        seed: {
            type: "slider",
            label: "Seed",
            description: "Rolls a different layout of dabs and flow",
            default: DEFAULTS.seed,
            min: 0,
            max: 9999,
            step: 1,
        },
        edges: EDGES_PARAM,
    },

    getDefaultParams(): PaintMottleParams {
        return { ...DEFAULTS }
    },

    async execute(params: PaintMottleParams, context: ExecutionContext): Promise<PortOutput[]> {
        const input = context.getInput("in-image")
        if (!input || input.type !== "image") return waitingFor("in-image")
        if (context.isCancelled()) return [{ portId: "out-image", output: { type: "empty" } }]

        const p: PaintMottleParams = { ...DEFAULTS, ...params }
        const inputHandle = input.handle
        const wrap = resolveEdges(p.edges, inputHandle)

        const textureId = gpuTextureId(inputHandle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            const r = runPaintMottleGPU(gpu, { textureId, width: inputHandle.width, height: inputHandle.height, tiles: inputHandle.tiles }, p)
            return "error" in r ? undefined : gpuOpOutputs("paintMottle", r)
        } : null

        return runKernelOrFallback(context, "Paint Mottle", kernel, () => {
            if (inputHandle.isGPU) {
                return [{ portId: "out-image", output: { type: "error", message: "Paint Mottle: GPU input but GPU path unavailable" } }]
            }
            const { width: w, height: h } = inputHandle
            const handle = markTiles(createCPUImageHandle("paintMottle", w, h), wrap)
            const cpu = { ...p, levels: Math.max(2, Math.round(p.levels)), smear: Math.max(0, p.smear), seed: Math.round(p.seed) }
            handle.data.set(paintMottleCPU(inputHandle.data, w, h, cpu, wrap))
            return [{ portId: "out-image", output: { type: "image", handle } }]
        })
    },
}
