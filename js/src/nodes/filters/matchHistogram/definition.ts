// Gives a picture another picture's values: each value goes to the one at
// the same share of the reference's pixels (its quantile). With no reference,
// to the values the Low / Mid / High targets name. The table is built on the
// GPU from the two histograms with no readback (#1305's rule for the drag
// path); one kernel applies it. GPU only.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { MatchHistogramParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { defineFilterKernel, SET_LUMA_HELPER } from "../../_kernel"
import { waitingFor } from "../../_waiting"
import { MATCH_HISTOGRAM_BODY } from "./core"

const MATCH_HISTOGRAM_KERNEL = defineFilterKernel({
    name: "matchHistogram",
    extraInputs: 1,
    prelude: SET_LUMA_HELPER,
    body: MATCH_HISTOGRAM_BODY,
})

const DEFAULTS: MatchHistogramParams = {
    mode: "luma",
    amount: 1,
    low: 0.1,
    mid: 0.45,
    high: 0.85,
}

export const matchHistogramNode: NodeDefinition<"matchHistogram"> = {
    type: "matchHistogram",
    displayName: "Match Histogram",
    description: "Gives a picture the values of a reference picture, or of three target values",
    category: "FILTERS",
    family: "adjustments",
    searchAliases: ["histogram match", "match levels", "match values", "quantiles", "levels"],
    // Each pixel reads only itself and the table: a tiling input stays tiling.
    keepsTiles: true,
    capabilities: { followsInput: true },

    ports: {
        inputs: [
            { id: "in-image", name: "Image", type: "image" },
            { id: "in-reference", name: "Reference", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        mode: {
            type: "select",
            label: "Mode",
            description: "Luma matches the light and dark and keeps the picture's own colours, as the Luminosity blend does. Each channel matches red, green and blue apart, so the colour cast follows the reference too",
            default: DEFAULTS.mode,
            options: [
                { label: "Luma", value: "luma" },
                { label: "Each channel", value: "rgb" },
            ],
        },
        amount: {
            animatable: true,
            type: "slider",
            label: "Amount",
            description: "How far to go toward the match. 100% is the full match; 50% is halfway between the picture and it",
            default: DEFAULTS.amount,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
        },
        low: {
            animatable: true,
            type: "slider",
            label: "Low",
            description: "With no Reference wired: the value the darkest tenth of the picture reaches up to (its 10% point). Around 10% keeps shadows deep without crushing them",
            default: DEFAULTS.low,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
        },
        mid: {
            animatable: true,
            type: "slider",
            label: "Mid",
            description: "With no Reference wired: the value half the picture sits below (its median). Lower reads darker overall, higher lighter",
            default: DEFAULTS.mid,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
        },
        high: {
            animatable: true,
            type: "slider",
            label: "High",
            description: "With no Reference wired: the value the brightest tenth of the picture starts from (its 90% point). Around 85% leaves room for highlights",
            default: DEFAULTS.high,
            min: 0,
            max: 1,
            step: 0.01,
            display: "percent",
        },
    },

    getDefaultParams(): MatchHistogramParams {
        return { ...DEFAULTS }
    },

    async execute(params: MatchHistogramParams, context: ExecutionContext): Promise<PortOutput[]> {
        const input = context.getInput("in-image")
        if (!input || input.type !== "image") return waitingFor("in-image")
        if (context.isCancelled()) return [{ portId: "out-image", output: { type: "empty" } }]

        const p: MatchHistogramParams = { ...DEFAULTS, ...params }
        const handle = input.handle
        const gpu = context.gpu
        if (!gpu || !handle.isGPU || !handle.textureId) {
            return [{ portId: "out-image", output: { type: "error", message: "Match Histogram needs a GPU input" } }]
        }
        if (!gpu.computeHistogramMatch) {
            return [{ portId: "out-image", output: { type: "error", message: "Match Histogram needs computeHistogramMatch" } }]
        }
        const ref = context.getInput("in-reference")
        const refId = ref && ref.type === "image" && ref.handle.isGPU ? ref.handle.textureId : ""
        const mode = p.mode === "rgb" ? 1 : 0
        const tableId = gpu.computeHistogramMatch(handle.textureId, refId, mode, p.low, p.mid, p.high)
        if (!tableId) {
            return [{ portId: "out-image", output: { type: "error", message: "Match Histogram: the table pass failed" } }]
        }
        try {
            const { width: w, height: h } = handle
            const result = gpu.compileAndRunShader(
                MATCH_HISTOGRAM_KERNEL.forPlatform(), handle.textureId, w, h,
                p.amount, mode, 0, 0,
                [tableId],
            )
            if (result?.textureId && result.textureId.length > 0) {
                return [{ portId: "out-image", output: { type: "image", handle: createGPUImageHandle("matchHistogram", result.textureId, w, h) } }]
            }
            return [{ portId: "out-image", output: { type: "error", message: `Match Histogram: the GPU pass failed${result?.error ? ` (${result.error})` : ""}` } }]
        } finally {
            gpu.releaseTexture(tableId)
        }
    },
}
