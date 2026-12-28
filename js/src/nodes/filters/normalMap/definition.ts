import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import { applyGaussianBlur, gaussianBlurCPU } from "../../_gaussianBlur"
import type { NormalMapParams } from "../../../node-types"
import type { GPUOpInput, GPUOpResult } from "../../types"
import { gpuOpOutputs } from "../../_gpuOp"
import { createGPUImageHandle, createCPUImageHandle } from "../../imageHandles"
import { LUMA_PRELUDE_HLSL } from "../../_luma"
import { computeLuminance } from "../../colorUtils"
import { defineFilterKernel } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles, edgeIndex } from "../../_edges"
import { waitingFor } from "../../_waiting"

// `edges`: on a tiling height the Sobel reads round the edge (SAMPLE_INPUT
// at texel centres, through the repeat sampler in the wrap variant).
export const NORMAL_MAP_KERNEL = defineFilterKernel({
    name: "normalMap",
    edges: true,
    prelude: LUMA_PRELUDE_HLSL,
    body: `
    float strength = params.x;
    float flipY = params.y;

    float2 texel = float2(1.0 / float(OUT_W), 1.0 / float(OUT_H));
    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);

    // Sample 3x3 neighborhood luminance
    float tl = luma(SAMPLE_INPUT(uv + float2(-texel.x, -texel.y)).rgb);
    float t  = luma(SAMPLE_INPUT(uv + float2(     0.0, -texel.y)).rgb);
    float tr = luma(SAMPLE_INPUT(uv + float2( texel.x, -texel.y)).rgb);
    float l  = luma(SAMPLE_INPUT(uv + float2(-texel.x,      0.0)).rgb);
    float r  = luma(SAMPLE_INPUT(uv + float2( texel.x,      0.0)).rgb);
    float bl = luma(SAMPLE_INPUT(uv + float2(-texel.x,  texel.y)).rgb);
    float b  = luma(SAMPLE_INPUT(uv + float2(     0.0,  texel.y)).rgb);
    float br = luma(SAMPLE_INPUT(uv + float2( texel.x,  texel.y)).rgb);

    // Sobel operator
    float dx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl);
    float dy = (bl + 2.0 * b + br) - (tl + 2.0 * t + tr);

    // Flip Y for DirectX convention if requested
    float ySign = flipY > 0.5 ? 1.0 : -1.0;

    float3 normal = normalize(float3(-dx * strength, ySign * dy * strength, 1.0));

    // Map [-1,1] to [0,1] for storage
    WRITE_OUTPUT(float4(normal * 0.5 + 0.5, 1.0));`,
})

function executeCPU(
    inputData: Uint8Array,
    width: number,
    height: number,
    strength: number,
    flipY: boolean,
    wrap: boolean,
): Uint8Array {
    const out = new Uint8Array(width * height * 4)
    const ySign = flipY ? 1 : -1

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const x0 = edgeIndex(x - 1, width, wrap)
            const x1 = edgeIndex(x + 1, width, wrap)
            const y0 = edgeIndex(y - 1, height, wrap)
            const y1 = edgeIndex(y + 1, height, wrap)

            const lum = (px: number, py: number) => {
                const i = (py * width + px) * 4
                return computeLuminance(inputData[i], inputData[i + 1], inputData[i + 2])
            }

            const tl = lum(x0, y0), t = lum(x, y0), tr = lum(x1, y0)
            const l = lum(x0, y), r = lum(x1, y)
            const bl = lum(x0, y1), b = lum(x, y1), br = lum(x1, y1)

            // Sobel on 0-255 values: scaled to 0-1.
            const dx = ((tr + 2 * r + br) - (tl + 2 * l + bl)) / 255
            const dy = ((bl + 2 * b + br) - (tl + 2 * t + tr)) / 255

            const nx = -dx * strength
            const ny = ySign * dy * strength
            const nz = 1.0
            const len = Math.sqrt(nx * nx + ny * ny + nz * nz)

            const i = (y * width + x) * 4
            out[i]     = Math.round((nx / len * 0.5 + 0.5) * 255)
            out[i + 1] = Math.round((ny / len * 0.5 + 0.5) * 255)
            out[i + 2] = Math.round((nz / len * 0.5 + 0.5) * 255)
            out[i + 3] = 255
        }
    }

    return out
}

/** The GPU path, shared by the executor and the script API. */
export function runNormalMapGPU(gpu: GPUContext, input: GPUOpInput, params: Partial<NormalMapParams>): GPUOpResult {
    const strength = params.strength ?? 1.0
    const flipY = params.flipY ?? false
    const smoothRadius = Math.max(0, params.smoothRadius ?? 4)
    const wrap = resolveEdges(params.edges, input)
    // Format-preserving; a radius below 1 skips it.
    const smoothedTexId = applyGaussianBlur(gpu, input.textureId, input.width, input.height, smoothRadius, wrap)
    // A 16F height's normal stays 16F: no re-quantizing under a glint.
    const result = gpu.compileAndRunShader(
        NORMAL_MAP_KERNEL.forPlatform(wrap),
        smoothedTexId ?? input.textureId,
        input.width,
        input.height,
        strength, flipY ? 1 : 0, 0, 0,
        undefined, undefined, ShaderOutputFormat.MatchInput,
    )
    if (smoothedTexId) gpu.releaseTexture(smoothedTexId)
    if (!result || !result.textureId) return { error: result?.error || "Normal Map shader failed" }
    return { textureId: result.textureId, width: input.width, height: input.height, tiles: wrap }
}

export const normalMapNode: NodeDefinition<"normalMap"> = {
    type: "normalMap",
    displayName: "Normal Map",
    description: "Turns a height map into a normal map, for lighting and depth",
    category: "FILTERS",
    family: "heightNormal",
    capabilities: { followsInput: true },
    icon: "arrow-up-right",

    ports: {
        inputs: [{ id: "in-image", name: "Height", type: "image" }],
        outputs: [{ id: "out-image", name: "Normal", type: "image" }],
    },

    parameters: {
        strength: {
            type: "slider",
            label: "Strength",
            description: "Normal map intensity (higher = more pronounced surface detail)",
            default: 1.0,
            min: 0.1,
            max: 20,
            step: 0.1,
        },
        flipY: {
            type: "checkbox",
            label: "Flip Y (DirectX)",
            description: "Flip green channel for DirectX normal map convention",
            default: false,
        },
        smoothRadius: {
            type: "slider",
            label: "Smoothing",
            description: "Gaussian pre-smooth (px) before the derivative. Regularizes the Sobel so last-bit height noise doesn't become normal ripple. 0 = raw Sobel (sharp).",
            default: 4,
            min: 0,
            max: 10,
            step: 0.5,
        },
        edges: EDGES_PARAM,
    },

    getDefaultParams(): NormalMapParams {
        return {
            strength: 1.0,
            flipY: false,
            smoothRadius: 4,
            edges: EDGES_DEFAULT,
        }
    },

    async execute(
        params: NormalMapParams,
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
        const strength = params.strength ?? 1.0
        const flipY = params.flipY ?? false
        // A raw 3x3 Sobel turns sub-quantum height noise into visible ripple
        // under specular, so the height is pre-smoothed. 4 px reaches the
        // ripple-free floor at aggressive strengths; 0 = raw Sobel.
        const smoothRadius = Math.max(0, params.smoothRadius ?? 4)
        // A tiling height keeps its normal tiling: the pre-smooth and the
        // Sobel both read round the edge.
        const wrap = resolveEdges(params.edges, inputHandle)

        const textureId = gpuTextureId(inputHandle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            const r = runNormalMapGPU(gpu, { textureId, width: inputHandle.width, height: inputHandle.height, tiles: inputHandle.tiles }, params)
            return "error" in r ? undefined : gpuOpOutputs("normalMap", r)
        } : null

        return runKernelOrFallback(context, "Normal Map", kernel, () => {
            if (context.gpu && textureId) {
                const readback = context.gpu.readbackTexture(textureId)
                if (readback) {
                    const smoothed = gaussianBlurCPU(readback.data, readback.width, readback.height, smoothRadius, wrap)
                    const outData = executeCPU(smoothed, readback.width, readback.height, strength, flipY, wrap)
                    const handle = markTiles(createCPUImageHandle("normalMap", readback.width, readback.height), wrap)
                    handle.data.set(outData)
                    return [{ portId: "out-image", output: { type: "image", handle } }]
                }
            }

            if (!inputHandle.isGPU) {
                const smoothed = gaussianBlurCPU(inputHandle.data, inputHandle.width, inputHandle.height, smoothRadius, wrap)
                const outData = executeCPU(smoothed, inputHandle.width, inputHandle.height, strength, flipY, wrap)
                const handle = markTiles(createCPUImageHandle("normalMap", inputHandle.width, inputHandle.height), wrap)
                handle.data.set(outData)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }

            return [{ portId: "out-image", output: { type: "error", message: "No image data available" } }]
        })
    },
}
