// A box blur whose radius per pixel is `mapValue * maxRadius * intensity`:
// rock strata softening, tile pillows (crisp centre, soft edges), and the
// "Engman trick" with a depth-from-edge map as the driver. GPU only: a CPU
// box blur is O(W*H*R^2), prohibitive at 1024 and radius 20.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { NonUniformBlurParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles } from "../../_edges"
import { waitingFor } from "../../_waiting"

// Guards against shader runaways: 32 px is a 65x65 box per pixel.
const MAX_RADIUS_HARD_CAP = 32

// params.x = maxRadius (px), params.y = intensity. A radius below 1 does not
// blur. `edges`: on a tiling source the box reads round the edge, and the
// radius map is read the same way (the wrap variant's sampler).
export const NON_UNIFORM_BLUR_KERNEL = defineFilterKernel({
    name: "nonUniformBlur",
    edges: true,
    extraInputs: 1,   // t3 = radius map
    body: `
    const int MAX_RADIUS = ${MAX_RADIUS_HARD_CAP};

    float maxRadius = params.x;
    float intensity = params.y;

    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);
    float2 texel = float2(1.0 / float(OUT_W), 1.0 / float(OUT_H));

    float mapValue = SAMPLE_INPUT_N(3, uv).r;
    float r = mapValue * maxRadius * intensity;
    r = clamp(r, 0.0, float(MAX_RADIUS));
    int rInt = int(ceil(r));

    if (rInt <= 0) {
        // Radius collapses below a pixel -- pass through.
        WRITE_OUTPUT(SAMPLE_INPUT(uv));
        return;
    }

    // Box blur. Equal-weight average over the [-rInt, +rInt] square.
    // LOOP: rInt is a runtime bound (FXC would otherwise unroll 65x65).
    float4 sum = float4(0.0, 0.0, 0.0, 0.0);
    float count = 0.0;
    LOOP for (int dy = -MAX_RADIUS; dy <= MAX_RADIUS; dy++) {
        if (dy < -rInt || dy > rInt) continue;
        LOOP for (int dx = -MAX_RADIUS; dx <= MAX_RADIUS; dx++) {
            if (dx < -rInt || dx > rInt) continue;
            float2 offset = float2(float(dx), float(dy)) * texel;
            sum += SAMPLE_INPUT(uv + offset);
            count += 1.0;
        }
    }
    WRITE_OUTPUT(sum / count);`,
})

export const nonUniformBlurNode: NodeDefinition<"nonUniformBlur"> = {
    type: "nonUniformBlur",
    displayName: "Non-Uniform Blur",
    description: "Blurs by different amounts across the image, following a grayscale map",
    category: "FILTERS",
    capabilities: { followsInput: true },

    ports: {
        inputs: [
            { id: "in-image", name: "Image", type: "image" },
            { id: "in-map", name: "Radius Map", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        maxRadius: {
            animatable: true,
            type: "slider",
            label: "Max Radius",
            description: "Maximum blur radius in pixels (when map value = 1, intensity = 1). Capped at 32 px in-shader to keep the kernel tractable.",
            default: 12,
            min: 0,
            max: 32,
            step: 1,
        },
        intensity: {
            animatable: true,
            type: "slider",
            label: "Intensity",
            description: "Multiplier on the radius map values. Below 1 dampens; above 1 amplifies.",
            default: 1,
            min: 0,
            max: 4,
            step: 0.05,
        },
        edges: EDGES_PARAM,
    },

    getDefaultParams(): NonUniformBlurParams {
        return {
            maxRadius: 12,
            intensity: 1,
            edges: EDGES_DEFAULT,
        }
    },

    async execute(
        params: NonUniformBlurParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const src = context.getInput("in-image")
        const radiusMap = context.getInput("in-map")
        if (!src || src.type !== "image") {
            return waitingFor("in-image")
        }
        if (!radiusMap || radiusMap.type !== "image") {
            return waitingFor("in-map")
        }

        const srcHandle = src.handle
        const mapHandle = radiusMap.handle

        if (!context.gpu || !srcHandle.isGPU || !srcHandle.textureId || !mapHandle.isGPU || !mapHandle.textureId) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "NonUniformBlur requires GPU inputs (CPU per-pixel variable-radius blur is too slow at typical canvas sizes)" },
            }]
        }
        const gpu = context.gpu

        const maxRadius = Math.max(0, Math.min(MAX_RADIUS_HARD_CAP, params.maxRadius ?? 12))
        const intensity = Math.max(0, params.intensity ?? 1)
        // The source decides Auto; the radius map is read the same way.
        const wrap = resolveEdges(params.edges, srcHandle)

        const result = gpu.compileAndRunShader(
            NON_UNIFORM_BLUR_KERNEL.forPlatform(wrap),
            srcHandle.textureId,
            srcHandle.width,
            srcHandle.height,
            maxRadius,
            intensity,
            0,
            0,
            [mapHandle.textureId],
        )

        if (!result || !result.textureId) {
            return [{
                portId: "out-image",
                output: { type: "error", message: result?.error || "NonUniformBlur shader failed" },
            }]
        }

        const out = markTiles(createGPUImageHandle("nonUniformBlur", result.textureId, srcHandle.width, srcHandle.height), wrap)
        return [{ portId: "out-image", output: { type: "image", handle: out } }]
    },
}
