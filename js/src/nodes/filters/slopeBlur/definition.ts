// Edge-aware blur driven by a slope (height) map, for natural weathering:
// the slope's local Sobel gradient picks a direction and the source is
// sampled `samples` times along it, combined per mode (mean / max / min).
// GPU only.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { SlopeBlurParams } from "../../../node-types"
import type { GPUOpInput, GPUOpResult } from "../../types"
import { gpuOpOutputs } from "../../_gpuOp"
import { createGPUImageHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles } from "../../_edges"
import { waitingFor } from "../../_waiting"

// Texture slots:
//   0 = source (read)
//   1 = source (sampled)
//   2 = output (write)
//   3 = slope (sampled; only the red channel is used)
//
// Params packing:
//   params.x = intensity (pixels at source resolution; how far the walk goes)
//   params.y = samples   (truncated to int in [1, MAX_SAMPLES])
//   params.z = mode      (0 = blur/mean, 1 = max, 2 = min)
//   params.w = unused
//
// Substance Designer's iterative directional warp: each step re-samples the
// slope's Sobel gradient AT THE CURRENT walked position, so the path curves
// through the gradient field (it matters on non-smooth slopes). Cost is 9
// slope reads per sample per pixel, fine at the usual 16-32 samples. See the
// "Demystifying Slope-blur!" tutorial cited in the README.

// A literal bound so the compilers can bound the loop; Substance's max is 32.
//
// The Sobel is inlined in the walk: MSL textures are entry-point arguments,
// so a prelude helper cannot sample the slope.
//
// `edges`: on a tiling source the walk and the slope's Sobel read round the
// edge (every read is a SAMPLE_INPUT*, through the repeat sampler).
export const SLOPE_BLUR_KERNEL = defineFilterKernel({
    name: "slopeBlur",
    edges: true,
    extraInputs: 1,   // t3 = slope map (red channel)
    body: `
    const int MAX_SAMPLES = 64;

    float intensity = params.x;
    int samples = clamp(int(params.y), 1, MAX_SAMPLES);
    int mode = int(params.z);

    float2 texel = float2(1.0 / float(OUT_W), 1.0 / float(OUT_H));
    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);

    // Per-step distance in UV space. intensity is in source pixels;
    // divide by (samples - 1) so the last sample lands exactly
    // intensity pixels from the start. samples=1 collapses to a single
    // central sample (no walk).
    float stepPx = intensity / float(max(samples - 1, 1));
    float2 stepScale = texel * stepPx;

    // Walk state. Re-sample the slope gradient at the CURRENT walked
    // position on each iteration so the path curves with the slope's
    // local gradient field (the canonical SD iterative-warp algorithm).
    float2 walkedUv = uv;

    // Accumulator seeded per mode.
    float4 acc;
    if (mode == 1) acc = float4(0.0, 0.0, 0.0, 0.0);      // max
    else if (mode == 2) acc = float4(1.0, 1.0, 1.0, 1.0); // min
    else acc = float4(0.0, 0.0, 0.0, 0.0);                // blur (sum)

    // LOOP: samples is a runtime bound (FXC would otherwise unroll the cap).
    LOOP for (int i = 0; i < MAX_SAMPLES; i++) {
        if (i >= samples) break;

        // Sample source at the current walked position. i=0 reads
        // exactly the starting pixel, which is what users expect when
        // intensity = 0 (output = source untouched).
        float4 c = SAMPLE_INPUT(walkedUv);
        if (mode == 1) {
            acc = max(acc, c);
        } else if (mode == 2) {
            acc = min(acc, c);
        } else {
            acc += c;
        }

        // Advance: Sobel 3x3 gradient of the slope map's red channel at
        // the current position, normalised, stepped by stepPx pixels.
        // Flat regions (zero gradient) hold position so subsequent
        // samples just re-read the same pixel; mean-mode harmlessly
        // averages identical pixels back to themselves, max / min do
        // the same.
        float tl = SAMPLE_INPUT_N(3, walkedUv + float2(-texel.x, -texel.y)).r;
        float t  = SAMPLE_INPUT_N(3, walkedUv + float2(     0.0, -texel.y)).r;
        float tr = SAMPLE_INPUT_N(3, walkedUv + float2( texel.x, -texel.y)).r;
        float l  = SAMPLE_INPUT_N(3, walkedUv + float2(-texel.x,      0.0)).r;
        float r  = SAMPLE_INPUT_N(3, walkedUv + float2( texel.x,      0.0)).r;
        float bl = SAMPLE_INPUT_N(3, walkedUv + float2(-texel.x,  texel.y)).r;
        float b  = SAMPLE_INPUT_N(3, walkedUv + float2(     0.0,  texel.y)).r;
        float br = SAMPLE_INPUT_N(3, walkedUv + float2( texel.x,  texel.y)).r;
        float dx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl);
        float dy = (bl + 2.0 * b + br) - (tl + 2.0 * t + tr);
        float2 grad = float2(dx, dy);
        float gradLen = length(grad);
        if (gradLen > 1e-6) {
            grad /= gradLen;
            walkedUv += grad * stepScale;
        }
    }

    if (mode == 0) {
        acc /= float(samples);
    }

    WRITE_OUTPUT(acc);`,
})

// Keep in step with the shader's branch keys. Exported so a test can check
// the value reaching the shader.
export const SLOPE_BLUR_MODE_INT: Record<SlopeBlurParams["mode"], number> = {
    blur: 0,
    max: 1,
    min: 2,
}

/** The GPU path, shared by the executor and the script API. */
export function runSlopeBlurGPU(gpu: GPUContext, src: GPUOpInput, slope: GPUOpInput, params: Partial<SlopeBlurParams>): GPUOpResult {
    const intensity = Math.max(0, params.intensity ?? 20)
    const samples = Math.max(1, Math.min(64, Math.round(params.samples ?? 16)))
    const modeInt = SLOPE_BLUR_MODE_INT[params.mode ?? "blur"] ?? 0
    // The source decides Auto; the slope is read the same way.
    const wrap = resolveEdges(params.edges, src)
    const result = gpu.compileAndRunShader(
        SLOPE_BLUR_KERNEL.forPlatform(wrap),
        src.textureId,
        src.width,
        src.height,
        intensity,
        samples,
        modeInt,
        0,
        [slope.textureId],
    )
    if (!result || !result.textureId) return { error: result?.error || "SlopeBlur shader failed" }
    return { textureId: result.textureId, width: src.width, height: src.height, tiles: wrap }
}

export const slopeBlurNode: NodeDefinition<"slopeBlur"> = {
    type: "slopeBlur",
    displayName: "Slope Blur",
    description: "Smears the image along the slopes of a height map",
    category: "FILTERS",
    capabilities: { followsInput: true },

    ports: {
        inputs: [
            { id: "in-image", name: "Image", type: "image" },
            { id: "in-slope", name: "Slope", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        intensity: {
            animatable: true,
            type: "slider",
            label: "Intensity",
            description: "Distance the streak walks along the gradient, in pixels",
            default: 20,
            min: 0,
            max: 100,
            step: 0.5,
            allowUnbounded: "above",
        },
        samples: {
            type: "slider",
            label: "Samples",
            description: "Number of samples along the gradient (more = smoother streak, more GPU work)",
            default: 16,
            min: 1,
            max: 64,
            step: 1,
        },
        mode: {
            type: "select",
            label: "Mode",
            description: "How samples combine",
            default: "blur",
            options: [
                { label: "Blur (Mean)", value: "blur" },
                { label: "Max", value: "max" },
                { label: "Min", value: "min" },
            ],
        },
        edges: EDGES_PARAM,
    },

    getDefaultParams(): SlopeBlurParams {
        return {
            intensity: 20,
            samples: 16,
            mode: "blur",
            edges: EDGES_DEFAULT,
        }
    },

    async execute(
        params: SlopeBlurParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        const inputSource = context.getInput("in-image")
        const inputSlope = context.getInput("in-slope")

        if (!inputSource || inputSource.type !== "image") {
            return waitingFor("in-image")
        }
        if (!inputSlope || inputSlope.type !== "image") {
            return waitingFor("in-slope")
        }

        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const srcHandle = inputSource.handle
        const slopeHandle = inputSlope.handle

        if (!context.gpu || !srcHandle.isGPU || !srcHandle.textureId
            || !slopeHandle.isGPU || !slopeHandle.textureId) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "SlopeBlur requires GPU image inputs (no CPU path in v1)" },
            }]
        }
        return gpuOpOutputs("slopeBlur", runSlopeBlurGPU(context.gpu, srcHandle, slopeHandle, params))
    },
}
