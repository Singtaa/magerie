// A brightness band as a mask: gates damage layers, isolates cracks, builds
// stone-vs-grout masks. Levels' narrower, more intuitive sibling. GPU only.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { HistogramScanParams } from "../../../node-types"
import type { GPUOpInput, GPUOpResult } from "../../types"
import { gpuOpOutputs } from "../../_gpuOp"
import { mixTiles } from "../../_edges"
import { createGPUImageHandle } from "../../imageHandles"
import { LUMA_PRELUDE_HLSL } from "../../_luma"
import { defineFilterKernel } from "../../_kernel"
import { waitingFor } from "../../_waiting"

// A smoothstep around `position`, half-width from `1 - contrast`. Runs on
// Rec.601 luma, not per channel, like SD's HistogramScan.
//   params.x = position (band centre, 0..1)
//   params.y = contrast (1 = hard threshold, 0 = S-curve over the full range)
export const HISTOGRAM_SCAN_KERNEL = defineFilterKernel({
    name: "histogramScan",
    prelude: LUMA_PRELUDE_HLSL,
    body: `
    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);

    float position = clamp(params.x, 0.0, 1.0);
    float contrast = clamp(params.y, 0.0, 1.0);

    // Luma (Rec.601). HistogramScan treats colour input as brightness.
    float3 rgb = SAMPLE_INPUT(uv).rgb;
    float v = luma(rgb);

    // Half-width of the smoothstep transition. Floor at tiny epsilon so
    // contrast=1 produces a binary mask without divide-by-zero.
    float halfWidth = max((1.0 - contrast) * 0.5, 1e-5);
    float lo = position - halfWidth;
    float hi = position + halfWidth;
    float t = smoothstep(lo, hi, v);

    WRITE_OUTPUT(float4(t, t, t, 1.0));`,
})

/** The GPU path, shared by the executor and the script API. */
export function runHistogramScanGPU(gpu: GPUContext, input: GPUOpInput, params: Partial<HistogramScanParams>): GPUOpResult {
    const position = Math.max(0, Math.min(1, params.position ?? 0.5))
    const contrast = Math.max(0, Math.min(1, params.contrast ?? 1))
    const result = gpu.compileAndRunShader(
        HISTOGRAM_SCAN_KERNEL.forPlatform(),
        input.textureId,
        input.width,
        input.height,
        position,
        contrast,
        0,
        0,
    )
    if (!result || !result.textureId) return { error: result?.error || "HistogramScan shader failed" }
    // Per pixel (keepsTiles): a tiling input stays tiling.
    return { textureId: result.textureId, width: input.width, height: input.height, tiles: mixTiles([input]) }
}

export const histogramScanNode: NodeDefinition<"histogramScan"> = {
    type: "histogramScan",
    displayName: "Histogram Scan",
    description: "Picks out a band of brightness as a mask",
    category: "FILTERS",
    family: "adjustments",
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,
    // Either search term finds both siblings.
    searchAliases: ["threshold"],

    // No handles: position/contrast don't map onto black/gamma/white.
    capabilities: {
        followsInput: true,
        inputHistogram: true,
    },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        position: {
            animatable: true,
            type: "slider",
            label: "Position",
            description: "Threshold centre in the input range. Values near here go to 1; values away go to 0.",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
        },
        contrast: {
            animatable: true,
            type: "slider",
            label: "Contrast",
            description: "Transition sharpness. 1 = hard binary mask; 0 = soft S-curve across the full range.",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
        },
    },

    getDefaultParams(): HistogramScanParams {
        return {
            position: 0.5,
            contrast: 1,
        }
    },

    async execute(
        params: HistogramScanParams,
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
                output: { type: "error", message: "HistogramScan requires a GPU input (no CPU path in v1)" },
            }]
        }
        return gpuOpOutputs("histogramScan", runHistogramScanGPU(context.gpu, handle, params))
    },
}
