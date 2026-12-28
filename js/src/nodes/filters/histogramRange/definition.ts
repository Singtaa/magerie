// Linearly stretches a brightness band to the full 0..1 output: recover
// range after a blur or noise mix. Equivalent to Levels algebraically, but
// set as a centred band (`position` + `range`), the idiom for normalising a
// noise's working range. GPU only.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { HistogramRangeParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { LUMA_PRELUDE_HLSL } from "../../_luma"
import { defineFilterKernel } from "../../_kernel"
import { waitingFor } from "../../_waiting"

// Texture slots: 0/1 = source, 2 = output
// Params packing:
//   params.x = range    (input window width, 0..1)
//   params.y = position (input window centre, 0..1)
//
// output = clamp((luma - (position - range/2)) / range, 0, 1); range 1 at
// position 0.5 is identity.

// The HLSL luma prelude has no `inline`, so it serves both dialects.
export const HISTOGRAM_RANGE_KERNEL = defineFilterKernel({
    name: "histogramRange",
    prelude: LUMA_PRELUDE_HLSL,
    body: `
    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);

    // Floor the range at a tiny epsilon so range=0 produces a binary
    // mask (essentially a hard threshold at position) rather than a
    // divide-by-zero NaN.
    float range = max(params.x, 1e-5);
    float position = clamp(params.y, 0.0, 1.0);

    float lo = position - range * 0.5;

    // Luma (Rec.601). HistogramRange treats colour input as brightness.
    float3 rgb = SAMPLE_INPUT(uv).rgb;
    float v = luma(rgb);

    float t = clamp((v - lo) / range, 0.0, 1.0);

    WRITE_OUTPUT(float4(t, t, t, 1.0));`,
})

export const histogramRangeNode: NodeDefinition<"histogramRange"> = {
    type: "histogramRange",
    displayName: "Histogram Range",
    description: "Stretches a narrow band of tones to the full range from black to white",
    category: "FILTERS",
    family: "adjustments",
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,
    // Cross-aliased so either search term finds both siblings.
    searchAliases: ["levels"],

    // Input luma histogram backdrop: the node's job is picking a band of it. No
    // handles: position/range are centre + width, not black/white edges.
    capabilities: {
        followsInput: true,
        inputHistogram: true,
    },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        range: {
            animatable: true,
            type: "slider",
            label: "Range",
            description: "Width of the input window, 0..1. Smaller = more aggressive stretching. 1.0 paired with Position 0.5 is the identity transform.",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
        },
        position: {
            animatable: true,
            type: "slider",
            label: "Position",
            description: "Centre of the input window, 0..1. The window spans [Position - Range/2, Position + Range/2].",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
        },
    },

    getDefaultParams(): HistogramRangeParams {
        return {
            range: 0.5,
            position: 0.5,
        }
    },

    async execute(
        params: HistogramRangeParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        const input = context.getInput("in-image")

        if (!input || input.type !== "image") {
            return waitingFor("in-image")
        }

        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const handle = input.handle
        if (!context.gpu || !handle.isGPU || !handle.textureId) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "HistogramRange requires a GPU input (no CPU path in v1)" },
            }]
        }
        const gpu = context.gpu

        const range = Math.max(0, Math.min(1, params.range ?? 0.5))
        const position = Math.max(0, Math.min(1, params.position ?? 0.5))

        const result = gpu.compileAndRunShader(
            HISTOGRAM_RANGE_KERNEL.forPlatform(),
            handle.textureId,
            handle.width,
            handle.height,
            range,
            position,
            0,
            0,
        )

        if (!result || !result.textureId) {
            return [{
                portId: "out-image",
                output: { type: "error", message: result?.error || "HistogramRange shader failed" },
            }]
        }

        const out = createGPUImageHandle("histogramRange", result.textureId, handle.width, handle.height)
        return [{ portId: "out-image", output: { type: "image", handle: out } }]
    },
}
