// Lays soft patches of two tints across a picture without moving its value:
// the hue drifting across a painted surface (violet and teal in a grey rock).
// core.ts says how.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { HuePatchesParams } from "../../../node-types"
import type { GPUOpInput, GPUOpResult } from "../../types"
import { gpuOpOutputs } from "../../_gpuOp"
import { createCPUImageHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { markTiles } from "../../_edges"
import { waitingFor } from "../../_waiting"
import { PAINT_NOISE_PRELUDE, paintNoisePeriod } from "../../_paintNoise"
import { HUE_PATCHES_PRELUDE, HUE_PATCHES_BODY, huePatchesCPU, huePatchesTints } from "./core"

const HUE_PATCHES_KERNEL = defineFilterKernel({
    name: "huePatches",
    prelude: PAINT_NOISE_PRELUDE + HUE_PATCHES_PRELUDE,
    uniforms: 3,
    body: HUE_PATCHES_BODY,
})

const DEFAULTS: HuePatchesParams = {
    tintA: "#7d6a9e",
    tintB: "#5a9690",
    amount: 0.35,
    scale: 4,
    seed: 1,
}

/** The GPU path. */
function runHuePatchesGPU(gpu: GPUContext, input: GPUOpInput, params: Partial<HuePatchesParams>): GPUOpResult {
    const p = { ...DEFAULTS, ...params }
    const [ta, tb] = huePatchesTints(p)
    const [px, py] = paintNoisePeriod(p.scale, input.width, input.height)
    const result = gpu.compileAndRunShader(
        HUE_PATCHES_KERNEL.forPlatform(),
        input.textureId,
        input.width,
        input.height,
        p.amount, Math.round(p.seed), 0, 0,
        undefined,
        [ta[0], ta[1], ta[2], 0, tb[0], tb[1], tb[2], 0, px, py, 0, 0],
    )
    if (!result || !result.textureId) return { error: result?.error || "Hue Patches shader failed" }
    return { textureId: result.textureId, width: input.width, height: input.height, tiles: input.tiles === true }
}

export const huePatchesNode: NodeDefinition<"huePatches"> = {
    type: "huePatches",
    displayName: "Hue Patches",
    searchAliases: ["hue breakup", "hue variation", "tint", "color variation", "colour variation", "patches"],
    description: "Soft patches of two tints laid across a picture, its light and dark unchanged",
    category: "FILTERS",
    family: "adjustments",
    capabilities: { followsInput: true },
    // Reads only its own pixel, and the noise tiles over the picture.
    keepsTiles: true,

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        tintA: {
            type: "color",
            label: "Tint A",
            description: "One of the two hues laid in. A cool violet suits grey rock",
            default: DEFAULTS.tintA,
        },
        tintB: {
            type: "color",
            label: "Tint B",
            description: "The other hue, in the patches between Tint A's. A teal or a warm ochre",
            default: DEFAULTS.tintB,
        },
        amount: {
            animatable: true,
            type: "slider",
            label: "Amount",
            description: "How strongly the tints show. Around 35% reads as a painted drift; 100% recolours the patches outright",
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
            description: "How many patches fit across the picture. Around 4 gives a few broad drifts; 12 a busy mottle",
            default: DEFAULTS.scale,
            min: 1,
            max: 32,
            step: 1,
        },
        seed: {
            type: "slider",
            label: "Seed",
            description: "Rolls a different layout of patches",
            default: DEFAULTS.seed,
            min: 0,
            max: 9999,
            step: 1,
        },
    },

    getDefaultParams(): HuePatchesParams {
        return { ...DEFAULTS }
    },

    async execute(params: HuePatchesParams, context: ExecutionContext): Promise<PortOutput[]> {
        const input = context.getInput("in-image")
        if (!input || input.type !== "image") return waitingFor("in-image")
        if (context.isCancelled()) return [{ portId: "out-image", output: { type: "empty" } }]

        const p: HuePatchesParams = { ...DEFAULTS, ...params }
        const inputHandle = input.handle

        const textureId = gpuTextureId(inputHandle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            const r = runHuePatchesGPU(gpu, { textureId, width: inputHandle.width, height: inputHandle.height, tiles: inputHandle.tiles }, p)
            return "error" in r ? undefined : gpuOpOutputs("huePatches", r)
        } : null

        return runKernelOrFallback(context, "Hue Patches", kernel, () => {
            if (inputHandle.isGPU) {
                return [{ portId: "out-image", output: { type: "error", message: "Hue Patches: GPU input but GPU path unavailable" } }]
            }
            const { width: w, height: h } = inputHandle
            const handle = markTiles(createCPUImageHandle("huePatches", w, h), inputHandle.tiles === true)
            handle.data.set(huePatchesCPU(inputHandle.data, w, h, p))
            return [{ portId: "out-image", output: { type: "image", handle } }]
        })
    },
}
