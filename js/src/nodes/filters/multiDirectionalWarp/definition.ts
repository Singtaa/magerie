// `count` Directional Warp passes at evenly spaced angles, in one kernel:
// each moves the uv by (cos, sin)(angle) * intensity * mapValue and
// resamples. Builds multi-axis structure one pass cannot (Y-shaped marble
// veins from 0 and 90, finer ice cracks). GPU only.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { MultiDirectionalWarpParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { waitingFor } from "../../_waiting"

const MAX_COUNT_HARD_CAP = 12

export const MULTI_DIRECTIONAL_WARP_KERNEL = defineFilterKernel({
    name: "multiDirectionalWarp",
    extraInputs: 1,   // t3 = intensity map
    body: `
    const int MAX_PASSES = ${MAX_COUNT_HARD_CAP};

    int count = clamp(int(params.x), 1, MAX_PASSES);
    float intensity = params.y;
    float angleOffsetRad = params.z;

    float2 texel = float2(1.0 / float(OUT_W), 1.0 / float(OUT_H));
    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);

    // Walk the uv through 'count' passes; each pass uses its own
    // direction and reads the displacement magnitude from the map.
    // LOOP: count is a runtime bound (FXC would otherwise unroll the cap).
    float2 walkedUv = uv;
    LOOP for (int i = 0; i < MAX_PASSES; i++) {
        if (i >= count) break;
        float angle = angleOffsetRad + (float(i) / float(count)) * (2.0 * 3.14159265359);
        float2 dir = float2(cos(angle), sin(angle));
        float mapValue = SAMPLE_INPUT_N(3, walkedUv).r;
        walkedUv += dir * intensity * mapValue * texel;
    }

    WRITE_OUTPUT(SAMPLE_INPUT(walkedUv));`,
})

export const multiDirectionalWarpNode: NodeDefinition<"multiDirectionalWarp"> = {
    type: "multiDirectionalWarp",
    displayName: "Multi-Directional Warp",
    description: "Warps in several evenly spaced directions at once, for marble veins and cracks",
    category: "FILTERS",
    family: "warp",
    capabilities: { followsInput: true },

    ports: {
        inputs: [
            { id: "in-image", name: "Image", type: "image" },
            { id: "in-map", name: "Intensity Map", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        count: {
            type: "slider",
            label: "Passes",
            description: "Number of warp passes. Angles are evenly spaced over 360 degrees starting at the offset.",
            default: 4,
            min: 1,
            max: 12,
            step: 1,
        },
        intensity: {
            animatable: true,
            type: "slider",
            label: "Intensity",
            description: "Per-pass intensity in source pixels.",
            default: 8,
            min: 0,
            max: 100,
            step: 0.5,
        },
        angleOffset: {
            animatable: true,
            type: "slider",
            label: "Angle Offset",
            description: "Starting angle in degrees. Useful when stacking multiple Multi-Directional Warps.",
            default: 0,
            min: 0,
            max: 360,
            step: 1,
        },
    },

    getDefaultParams(): MultiDirectionalWarpParams {
        return {
            count: 4,
            intensity: 8,
            angleOffset: 0,
        }
    },

    async execute(
        params: MultiDirectionalWarpParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const src = context.getInput("in-image")
        const map = context.getInput("in-map")
        if (!src || src.type !== "image") {
            return waitingFor("in-image")
        }
        if (!map || map.type !== "image") {
            return waitingFor("in-map")
        }

        const srcHandle = src.handle
        const mapHandle = map.handle

        if (!context.gpu || !srcHandle.isGPU || !srcHandle.textureId || !mapHandle.isGPU || !mapHandle.textureId) {
            return [{ portId: "out-image", output: { type: "error", message: "MultiDirectionalWarp requires GPU inputs" } }]
        }
        const gpu = context.gpu

        const count = Math.max(1, Math.min(MAX_COUNT_HARD_CAP, Math.round(params.count ?? 4)))
        const intensity = Math.max(0, params.intensity ?? 8)
        const angleOffsetRad = (params.angleOffset ?? 0) * Math.PI / 180

        const result = gpu.compileAndRunShader(
            MULTI_DIRECTIONAL_WARP_KERNEL.forPlatform(),
            srcHandle.textureId,
            srcHandle.width,
            srcHandle.height,
            count,
            intensity,
            angleOffsetRad,
            0,
            [mapHandle.textureId],
        )

        if (!result || !result.textureId) {
            return [{
                portId: "out-image",
                output: { type: "error", message: result?.error || "MultiDirectionalWarp shader failed" },
            }]
        }

        const out = createGPUImageHandle("multiDirectionalWarp", result.textureId, srcHandle.width, srcHandle.height)
        return [{ portId: "out-image", output: { type: "image", handle: out } }]
    },
}
