// Surface curvature from a height map (Laplacian).
//
// `edges`: on a tiling height the 3x3 reads round the edge (every read is a
// SAMPLE_INPUT, through the repeat sampler in the wrap variant).

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { CurvatureParams } from "../../../node-types"
import type { GPUOpInput, GPUOpResult } from "../../types"
import { gpuOpOutputs } from "../../_gpuOp"
import { createGPUImageHandle, createCPUImageHandle } from "../../imageHandles"
import { defineFilterKernel, LUMA_HELPER } from "../../_kernel"
import { computeLuminance } from "../../colorUtils"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles, edgeIndex } from "../../_edges"
import { waitingFor } from "../../_waiting"

export const CURVATURE_KERNEL = defineFilterKernel({
    name: "curvature",
    edges: true,
    prelude: LUMA_HELPER,
    body: `
    float intensity = params.x;
    // mode: 0=both, 1=convex, 2=concave
    int mode = int(params.y);

    float2 texel = float2(1.0 / float(OUT_W), 1.0 / float(OUT_H));
    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);

    // Sample cross neighborhood for Laplacian
    float c = luma(SAMPLE_INPUT(uv).rgb);
    float t = luma(SAMPLE_INPUT(uv + float2(0.0, -texel.y)).rgb);
    float b = luma(SAMPLE_INPUT(uv + float2(0.0,  texel.y)).rgb);
    float l = luma(SAMPLE_INPUT(uv + float2(-texel.x, 0.0)).rgb);
    float r = luma(SAMPLE_INPUT(uv + float2( texel.x, 0.0)).rgb);

    // Also sample diagonals for better quality
    float tl = luma(SAMPLE_INPUT(uv + float2(-texel.x, -texel.y)).rgb);
    float tr = luma(SAMPLE_INPUT(uv + float2( texel.x, -texel.y)).rgb);
    float bl = luma(SAMPLE_INPUT(uv + float2(-texel.x,  texel.y)).rgb);
    float br = luma(SAMPLE_INPUT(uv + float2( texel.x,  texel.y)).rgb);

    // Extended Laplacian (weighted 3x3)
    // Weights: corners=1, edges=2, center=-12 (sum=0)
    float laplacian = (tl + 2.0*t + tr + 2.0*l - 12.0*c + 2.0*r + bl + 2.0*b + br);

    // Apply intensity
    laplacian *= intensity;

    float result = 0.0;
    if (mode == 0) {
        // Both: map [-1,1] to [0,1] centered at 0.5
        // Negate so convex (peaks) > 0.5, concave (valleys) < 0.5
        result = -laplacian * 0.5 + 0.5;
    } else if (mode == 1) {
        // Convex only: peaks/ridges (negative Laplacian = brighter than neighbors)
        result = max(0.0, -laplacian);
    } else {
        // Concave only: valleys/crevices (positive Laplacian = darker than neighbors)
        result = max(0.0, laplacian);
    }

    result = saturate(result);
    WRITE_OUTPUT(float4(result, result, result, 1.0));`,
})

const MODE_MAP: Record<string, number> = { both: 0, convex: 1, concave: 2 }

function executeCPU(
    inputData: Uint8Array,
    width: number,
    height: number,
    intensity: number,
    mode: string,
    wrap: boolean,
): Uint8Array {
    const out = new Uint8Array(width * height * 4)
    const modeNum = MODE_MAP[mode] ?? 0

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const x0 = edgeIndex(x - 1, width, wrap), x1 = edgeIndex(x + 1, width, wrap)
            const y0 = edgeIndex(y - 1, height, wrap), y1 = edgeIndex(y + 1, height, wrap)

            const lum = (px: number, py: number) => {
                const i = (py * width + px) * 4
                return computeLuminance(inputData[i], inputData[i + 1], inputData[i + 2]) / 255
            }

            const c = lum(x, y)
            const t = lum(x, y0), b = lum(x, y1), l = lum(x0, y), r = lum(x1, y)
            const tl = lum(x0, y0), tr = lum(x1, y0), bl = lum(x0, y1), br = lum(x1, y1)

            let laplacian = (tl + 2 * t + tr + 2 * l - 12 * c + 2 * r + bl + 2 * b + br)
            laplacian *= intensity

            let result = 0
            if (modeNum === 0) {
                result = -laplacian * 0.5 + 0.5
            } else if (modeNum === 1) {
                result = Math.max(0, -laplacian)
            } else {
                result = Math.max(0, laplacian)
            }

            result = Math.min(1, Math.max(0, result))
            const v = Math.round(result * 255)
            const i = (y * width + x) * 4
            out[i] = v; out[i + 1] = v; out[i + 2] = v; out[i + 3] = 255
        }
    }

    return out
}

/** The GPU path, shared by the executor and the script API. */
export function runCurvatureGPU(gpu: GPUContext, input: GPUOpInput, params: Partial<CurvatureParams>): GPUOpResult {
    const wrap = resolveEdges(params.edges, input)
    const result = gpu.compileAndRunShader(
        CURVATURE_KERNEL.forPlatform(wrap),
        input.textureId,
        input.width,
        input.height,
        params.intensity ?? 1.0, MODE_MAP[params.mode ?? "both"] ?? 0, 0, 0,
    )
    if (!result || !result.textureId) return { error: result?.error || "Curvature shader failed" }
    return { textureId: result.textureId, width: input.width, height: input.height, tiles: wrap }
}

export const curvatureNode: NodeDefinition<"curvature"> = {
    type: "curvature",
    displayName: "Curvature",
    description: "Finds the ridges and valleys of a height map, for edge wear and grime",
    category: "FILTERS",
    family: "heightNormal",
    capabilities: { followsInput: true },
    icon: "wave-sine",

    ports: {
        inputs: [{ id: "in-image", name: "Height", type: "image" }],
        outputs: [{ id: "out-image", name: "Curvature", type: "image" }],
    },

    parameters: {
        intensity: {
            animatable: true,
            type: "slider",
            label: "Intensity",
            description: "Curvature detection strength",
            default: 1.0,
            min: 0.1,
            max: 10,
            step: 0.1,
        },
        mode: {
            type: "select",
            label: "Mode",
            description: "Which curvature to extract",
            default: "both",
            options: [
                { label: "Both", value: "both" },
                { label: "Convex", value: "convex" },
                { label: "Concave", value: "concave" },
            ],
        },
        edges: EDGES_PARAM,
    },

    getDefaultParams(): CurvatureParams {
        return {
            intensity: 1.0,
            mode: "both",
            edges: EDGES_DEFAULT,
        }
    },

    async execute(
        params: CurvatureParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const input = context.getInput("in-image")

        if (!input || input.type !== "image") {
            return waitingFor("in-image")
        }

        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const inputHandle = input.handle
        const intensity = params.intensity ?? 1.0
        const mode = params.mode ?? "both"
        const wrap = resolveEdges(params.edges, inputHandle)

        const textureId = gpuTextureId(inputHandle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            const r = runCurvatureGPU(gpu, { textureId, width: inputHandle.width, height: inputHandle.height, tiles: inputHandle.tiles }, params)
            return "error" in r ? undefined : gpuOpOutputs("curvature", r)
        } : null

        return runKernelOrFallback(context, "Curvature", kernel, () => {
            if (context.gpu && textureId) {
                const readback = context.gpu.readbackTexture(textureId)
                if (readback) {
                    const outData = executeCPU(readback.data, readback.width, readback.height, intensity, mode, wrap)
                    const handle = markTiles(createCPUImageHandle("curvature", readback.width, readback.height), wrap)
                    handle.data.set(outData)
                    return [{ portId: "out-image", output: { type: "image", handle } }]
                }
            }

            if (!inputHandle.isGPU) {
                const outData = executeCPU(inputHandle.data, inputHandle.width, inputHandle.height, intensity, mode, wrap)
                const handle = markTiles(createCPUImageHandle("curvature", inputHandle.width, inputHandle.height), wrap)
                handle.data.set(outData)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }

            return [{ portId: "out-image", output: { type: "error", message: "No image data available" } }]
        })
    },
}
