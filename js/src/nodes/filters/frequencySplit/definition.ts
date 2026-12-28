// Splits a picture into its broad light (a blur) and its detail (the rest),
// and puts them back with each turned up or down: Base flattens or deepens
// the large shading, Detail the painted work. Outputs the recombined picture
// and both halves; Detail alone is a high pass. All on the GPU, no readback:
// the blur is the Blur node's (gpu.applyBlur), the mean that Base pivots on a
// box resize of it to 1x1, and one kernel writes each picture.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { FrequencySplitParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { defineFilterKernel, SET_LUMA_HELPER } from "../../_kernel"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles } from "../../_edges"
import { waitingFor } from "../../_waiting"
import { FREQUENCY_SPLIT_BODY } from "./core"

const FREQUENCY_SPLIT_KERNEL = defineFilterKernel({
    name: "frequencySplit",
    extraInputs: 2,
    prelude: SET_LUMA_HELPER,
    body: FREQUENCY_SPLIT_BODY,
})

const DEFAULTS: FrequencySplitParams = {
    radius: 24,
    base: 1,
    detail: 1,
    channels: "luma",
    edges: EDGES_DEFAULT,
}

const OUTPUTS = ["out-image", "out-base", "out-detail"] as const

function fail(message: string): PortOutput[] {
    return OUTPUTS.map(portId => ({ portId, output: { type: "error" as const, message } }))
}

/** The blur's mean as a 1x1 texture: two box steps (the resize box-filters at
 *  most 16 taps an axis, so 16x16 then 1x1 averages every pixel). */
function meanOf(gpu: GPUContext, textureId: string): string {
    const small = gpu.resizeTexture(textureId, 16, 16)
    if (!small) return ""
    try {
        return gpu.resizeTexture(small, 1, 1)
    } finally {
        gpu.releaseTexture(small)
    }
}

export const frequencySplitNode: NodeDefinition<"frequencySplit"> = {
    type: "frequencySplit",
    displayName: "Frequency Split",
    description: "Splits a picture into broad light and detail, and scales each",
    category: "FILTERS",
    family: "adjustments",
    searchAliases: ["high pass", "highpass", "detail", "separate frequencies", "frequency separation", "flatten lighting", "base"],
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [
            { id: "out-image", name: "Image", type: "image" },
            { id: "out-base", name: "Base", type: "image" },
            { id: "out-detail", name: "Detail", type: "image" },
        ],
    },

    parameters: {
        radius: {
            type: "slider",
            label: "Radius",
            unit: "px",
            description: "Where the split falls: shapes larger than this are broad light (Base), smaller ones detail. Around 24 px on a 512 px texture keeps brush marks in the detail and the big shading in the base",
            default: DEFAULTS.radius,
            min: 1,
            max: 100,
            step: 1,
            allowUnbounded: "above",
            animatable: true,
        },
        base: {
            animatable: true,
            type: "slider",
            label: "Base",
            description: "How much of the broad light to keep. 100% leaves it; 0% flattens it to the picture's average, as for a texture that must tile under any lighting; above 100% deepens it",
            default: DEFAULTS.base,
            min: 0,
            max: 2,
            step: 0.01,
            display: "percent",
        },
        detail: {
            animatable: true,
            type: "slider",
            label: "Detail",
            description: "How strong the detail is. 100% leaves it; 0% keeps only the broad light; 200% doubles the brush and grain marks",
            default: DEFAULTS.detail,
            min: 0,
            max: 3,
            step: 0.01,
            display: "percent",
        },
        channels: {
            type: "select",
            label: "Channels",
            description: "Luma splits the light and dark and keeps each pixel's colour. Each channel splits red, green and blue apart, so colour shifts count as detail too",
            default: DEFAULTS.channels,
            options: [
                { label: "Luma", value: "luma" },
                { label: "Each channel", value: "rgb" },
            ],
        },
        edges: EDGES_PARAM,
    },

    getDefaultParams(): FrequencySplitParams {
        return { ...DEFAULTS }
    },

    async execute(params: FrequencySplitParams, context: ExecutionContext): Promise<PortOutput[]> {
        const input = context.getInput("in-image")
        if (!input || input.type !== "image") return waitingFor("in-image")
        if (context.isCancelled()) return OUTPUTS.map(portId => ({ portId, output: { type: "empty" as const } }))

        const p: FrequencySplitParams = { ...DEFAULTS, ...params }
        const handle = input.handle
        const gpu = context.gpu
        if (!gpu || !handle.isGPU || !handle.textureId) return fail("Frequency Split needs a GPU input")

        const { width: w, height: h } = handle
        const wrap = resolveEdges(p.edges, handle)
        const blur = gpu.applyBlur(handle.textureId, Math.max(1, p.radius), 2, wrap)
        if (!blur) return fail("Frequency Split: the blur failed")
        const mean = meanOf(gpu, blur)
        if (!mean) {
            gpu.releaseTexture(blur)
            return fail("Frequency Split: the mean failed")
        }
        const channels = p.channels === "rgb" ? 1 : 0
        const made: string[] = []
        try {
            for (const which of [0, 1]) {
                const r = gpu.compileAndRunShader(
                    FREQUENCY_SPLIT_KERNEL.forPlatform(), handle.textureId, w, h,
                    p.base, p.detail, channels, which,
                    [blur, mean],
                )
                if (!r?.textureId) {
                    for (const id of made) gpu.releaseTexture(id)
                    gpu.releaseTexture(blur)
                    return fail(`Frequency Split: the GPU pass failed${r?.error ? ` (${r.error})` : ""}`)
                }
                made.push(r.textureId)
            }
        } finally {
            gpu.releaseTexture(mean)
        }
        const image = (id: string) => ({ type: "image" as const, handle: markTiles(createGPUImageHandle("frequencySplit", id, w, h), wrap) })
        return [
            { portId: "out-image", output: image(made[0]) },
            { portId: "out-base", output: image(blur) },
            { portId: "out-detail", output: image(made[1]) },
        ]
    },
}
