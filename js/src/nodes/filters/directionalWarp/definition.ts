// Displaces pixels along one global angle, magnitude per pixel from a
// grayscale intensity map: anisotropic moves (wood grain, sand ripples,
// marble veins). The "direction + amount" sibling of Warp. GPU only.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { DirectionalWarpParams } from "../../../node-types"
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
//   3 = intensity (sampled; only the red channel is used)
//
// Params packing:
//   params.x = angle in degrees (0 = +X, 90 = +Y conventional "south")
//   params.y = intensity in source pixels (max displacement at intensityMap == 1.0)
//   params.z = Both ways: 1 on, 0 off
//   params.w = unused
//
// Inverse-warp sampling: each output pixel samples the source at
// uv + displacement, so bright intensity pulls content from ahead along the
// direction (Substance's convention). Negative intensity reverses it.
//
// `edges`: on a tiling source a pull past one edge lands on the other side,
// and the intensity map is read the same way (the wrap variant's sampler).

export const DIRECTIONAL_WARP_KERNEL = defineFilterKernel({
    name: "directionalWarp",
    edges: true,
    extraInputs: 1,
    body: `
    const float DEG_TO_RAD = 3.14159265358979 / 180.0;

    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);
    float2 texel = float2(1.0 / float(OUT_W), 1.0 / float(OUT_H));

    float angleRad = params.x * DEG_TO_RAD;
    float maxIntensity = params.y;

    float2 dir = float2(cos(angleRad), sin(angleRad));
    float intensityValue = SAMPLE_INPUT_N(3, uv).r;
    // Both ways: mid-grey still, white along the angle, black against it.
    // The still centre is one 8-bit level wide (127 and 128 are both
    // "mid-grey" and neither is 0.5), the rest rescaled so black and white
    // still reach a full intensity.
    if (params.z > 0.5) {
        const float HALF_LEVEL = 0.5 / 255.0;
        float d = intensityValue - 0.5;
        intensityValue = sign(d) * max(abs(d) - HALF_LEVEL, 0.0) / (0.5 - HALF_LEVEL);
    }
    float2 displacement = dir * intensityValue * maxIntensity * texel;

    float4 c = SAMPLE_INPUT(uv + displacement);
    WRITE_OUTPUT(c);`,
})

/** The GPU path, shared by the executor and the script API. */
export function runDirectionalWarpGPU(gpu: GPUContext, src: GPUOpInput, intensityMap: GPUOpInput, params: Partial<DirectionalWarpParams>): GPUOpResult {
    // The angle wraps through cos / sin; negative intensity reverses direction.
    const angle = params.angle ?? 0
    const intensity = params.intensity ?? 20
    // Off on a board saved before the switch existed.
    const bothWays = params.bothWays === true
    // The source decides Auto; the intensity map is read the same way.
    const wrap = resolveEdges(params.edges, src)
    const result = gpu.compileAndRunShader(
        DIRECTIONAL_WARP_KERNEL.forPlatform(wrap),
        src.textureId,
        src.width,
        src.height,
        angle,
        intensity,
        bothWays ? 1 : 0,
        0,
        [intensityMap.textureId],
    )
    if (!result || !result.textureId) return { error: result?.error || "DirectionalWarp shader failed" }
    return { textureId: result.textureId, width: src.width, height: src.height, tiles: wrap }
}

export const directionalWarpNode: NodeDefinition<"directionalWarp"> = {
    type: "directionalWarp",
    displayName: "Directional Warp",
    description: "Pushes pixels in one direction, as far as a second image is bright",
    category: "FILTERS",
    family: "warp",
    capabilities: { followsInput: true },

    ports: {
        inputs: [
            { id: "in-image", name: "Image", type: "image" },
            { id: "in-intensity", name: "Intensity", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        angle: {
            animatable: true,
            type: "slider",
            label: "Angle",
            description: "Warp direction in degrees (0 = right, 90 = down)",
            default: 0,
            min: 0,
            max: 360,
            step: 0.5,
        },
        intensity: {
            animatable: true,
            type: "slider",
            label: "Intensity",
            description: "Displacement in source pixels where the map is white; negative reverses direction. Type a value past the slider for more",
            default: 20,
            min: -200,
            max: 200,
            step: 0.5,
            allowUnbounded: true,
        },
        bothWays: {
            type: "checkbox",
            label: "Both ways",
            description: "Mid-grey stays still: white pushes along the angle, black the other way. Ripples without drift",
            default: false,
        },
        edges: EDGES_PARAM,
    },

    getDefaultParams(): DirectionalWarpParams {
        return {
            angle: 0,
            intensity: 20,
            bothWays: false,
            edges: EDGES_DEFAULT,
        }
    },

    async execute(
        params: DirectionalWarpParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        const inputSource = context.getInput("in-image")
        const inputIntensity = context.getInput("in-intensity")

        if (!inputSource || inputSource.type !== "image") {
            return waitingFor("in-image")
        }
        if (!inputIntensity || inputIntensity.type !== "image") {
            return waitingFor("in-intensity")
        }

        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const srcHandle = inputSource.handle
        const intensityHandle = inputIntensity.handle

        if (!context.gpu || !srcHandle.isGPU || !srcHandle.textureId
            || !intensityHandle.isGPU || !intensityHandle.textureId) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "DirectionalWarp requires GPU image inputs (no CPU path in v1)" },
            }]
        }
        return gpuOpOutputs("directionalWarp", runDirectionalWarpGPU(context.gpu, srcHandle, intensityHandle, params))
    },
}
