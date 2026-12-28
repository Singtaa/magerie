// Reoriented normal blending (Barré-Brisebois & Hill, "Blending in Detail",
// 2012): unlike add or overlay it keeps the base's orientation, applies the
// detail's perturbation, and stays normalised in tangent space.
//
// Formula (encoded normals in [0, 1], Z biased toward +1):
//   t = base * vec3(2, 2, 2) + vec3(-1, -1, 0)
//   u = detail * vec3(-2, -2, 2) + vec3(1, 1, -1)
//   r = normalize(t * dot(t, u) - u * t.z)
//   out = r * 0.5 + 0.5
//
// Weight lerps the detail toward flat (0.5, 0.5, 1.0) before combining.
// GPU only.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { NormalCombineParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { waitingFor } from "../../_waiting"

export const NORMAL_COMBINE_KERNEL = defineFilterKernel({
    name: "normalCombine",
    extraInputs: 1,   // t3 = detail normal
    body: `
    float weight = clamp(params.x, 0.0, 1.0);

    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);
    float4 base = SAMPLE_INPUT(uv);
    float4 detailRaw = SAMPLE_INPUT_N(3, uv);

    // Lerp detail toward flat normal (0.5, 0.5, 1.0) by (1 - weight).
    // weight=0 -> detail is flat -> combine returns base. weight=1 ->
    // detail is at full strength. (\`flat\` is an HLSL keyword, hence flatN.)
    float3 flatN = float3(0.5, 0.5, 1.0);
    float3 detail = mix(flatN, detailRaw.rgb, weight);

    // Whiteout blend (Barré-Brisebois & Hill 2012).
    float3 t = base.rgb * float3(2.0, 2.0, 2.0) + float3(-1.0, -1.0, 0.0);
    float3 u = detail * float3(-2.0, -2.0, 2.0) + float3(1.0, 1.0, -1.0);
    float3 r = normalize(t * dot(t, u) - u * t.z);
    float3 outRgb = r * 0.5 + 0.5;

    WRITE_OUTPUT(float4(outRgb, base.a));`,
})

export const normalCombineNode: NodeDefinition<"normalCombine"> = {
    type: "normalCombine",
    displayName: "Normal Combine",
    description: "Layers a detail normal map over a base normal map",
    category: "FILTERS",
    family: "heightNormal",
    capabilities: { followsInput: true },

    ports: {
        inputs: [
            { id: "in-a", name: "Base", type: "image" },
            { id: "in-b", name: "Detail", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        weight: {
            type: "slider",
            label: "Weight",
            description: "Detail blend weight, 0..1. 0 = base only; 1 = full whiteout combine.",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
        },
    },

    getDefaultParams(): NormalCombineParams {
        return {
            weight: 1,
        }
    },

    async execute(
        params: NormalCombineParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const base = context.getInput("in-a")
        const detail = context.getInput("in-b")
        if (!base || base.type !== "image") {
            return waitingFor("in-a")
        }
        if (!detail || detail.type !== "image") {
            return waitingFor("in-b")
        }

        const baseHandle = base.handle
        const detailHandle = detail.handle

        if (!context.gpu || !baseHandle.isGPU || !baseHandle.textureId || !detailHandle.isGPU || !detailHandle.textureId) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "NormalCombine requires GPU inputs" },
            }]
        }
        const gpu = context.gpu

        const weight = Math.max(0, Math.min(1, params.weight ?? 1))

        const result = gpu.compileAndRunShader(
            NORMAL_COMBINE_KERNEL.forPlatform(),
            baseHandle.textureId,
            baseHandle.width,
            baseHandle.height,
            weight,
            0,
            0,
            0,
            [detailHandle.textureId],
        )

        if (!result || !result.textureId) {
            return [{
                portId: "out-image",
                output: { type: "error", message: result?.error || "NormalCombine shader failed" },
            }]
        }

        const out = createGPUImageHandle("normalCombine", result.textureId, baseHandle.width, baseHandle.height)
        return [{ portId: "out-image", output: { type: "image", handle: out } }]
    },
}
