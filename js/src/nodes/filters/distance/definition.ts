// Distance transform on a binary mask: each pixel's distance to the nearest
// pixel of the opposite type (Bevel, tile plateaus, panel borders).
//
// GPU: Jump Flooding (`_jfaDistance.ts`), log2(maxDim) + 1 passes to a
// nearest-seed texture, then a remap to clamp(d / maxDistance, 0, 1). Exact
// Euclidean, vs the CPU chamfer's ~2%.
//
// CPU fallback (tests): two-pass chamfer DT. Each pass reads neighbours
// updated in the same pass, inherently sequential, hence JFA on the GPU.
//
// "Inside" (default): seeds = background, foreground carries
// distance-to-edge. "Outside": seeds = foreground, background carries
// distance-from-foreground. Seeds are 0; maxDistance and beyond is white.
//
// `edges`: on a tiling mask the flood reads round the edge and measures the
// short way round, so the field tiles too.

import type { NodeDefinition, GPUOpInput, GPUOpResult } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import type { DistanceParams } from "../../../node-types"
import { createCPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { runJFASeedTransform, JFA_DISTANCE_REMAP_KERNEL, chamferDistanceCPU } from "../../_jfaDistance"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { gpuOpOutputs } from "../../_gpuOp"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles } from "../../_edges"
import { waitingFor } from "../../_waiting"

const LUMA_R = 0.299
const LUMA_G = 0.587
const LUMA_B = 0.114

/** The GPU path, shared by the executor and the script API: the JFA
 *  seed transform, then the remap to 16F grey. Edges Auto follows the
 *  input's tiles, and the output tiles when the flood wrapped. */
export function runDistanceGPU(gpu: GPUContext, img: GPUOpInput, params: Partial<DistanceParams>): GPUOpResult {
    const threshold = Math.max(0, Math.min(1, params.threshold ?? 0.5))
    const maxDistance = Math.max(1, params.maxDistance ?? 30)
    const mode = params.mode ?? "inside"
    const wrap = resolveEdges(params.edges, img)
    const { width: w, height: h } = img
    const jfa = runJFASeedTransform(gpu, img.textureId, w, h, threshold, mode, wrap)
    if (!jfa) return { error: "Distance: the seed transform failed" }
    // 16F, so a downstream lit/bevel chain does not quantize the ramp.
    const remap = gpu.compileAndRunShader(
        JFA_DISTANCE_REMAP_KERNEL.forPlatform(wrap), jfa.seedTextureId, w, h,
        maxDistance, 0, 0, 0,
        undefined, undefined, ShaderOutputFormat.RGBA16F,
    )
    gpu.releaseTexture(jfa.seedTextureId)
    if (!remap?.textureId || remap.textureId.length === 0) return { error: remap?.error || "Distance remap failed" }
    return { textureId: remap.textureId, width: w, height: h, tiles: wrap }
}

export const distanceNode: NodeDefinition<"distance"> = {
    type: "distance",
    displayName: "Distance",
    description: "Measures how far each pixel is from a shape's edge, for bevels and glows",
    category: "FILTERS",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Mask", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        threshold: {
            animatable: true,
            type: "slider",
            label: "Threshold",
            description: "Luma threshold for binarisation. Pixels with luma >= threshold are foreground.",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
        },
        maxDistance: {
            animatable: true,
            type: "slider",
            label: "Max Distance",
            description: "Maximum distance in pixels. Distances beyond this clamp to 1 (white).",
            default: 30,
            min: 1,
            max: 256,
            step: 1,
        },
        mode: {
            type: "select",
            label: "Mode",
            description: "Inside: foreground pixels carry distance-to-background. Outside: background pixels carry distance-from-foreground.",
            default: "inside",
            options: [
                { label: "Inside", value: "inside" },
                { label: "Outside", value: "outside" },
            ],
        },
        edges: EDGES_PARAM,
    },

    getDefaultParams(): DistanceParams {
        return {
            threshold: 0.5,
            maxDistance: 30,
            mode: "inside",
            edges: EDGES_DEFAULT,
        }
    },

    async execute(
        params: DistanceParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const input = context.getInput("in-image")
        if (!input || input.type !== "image") {
            return waitingFor("in-image")
        }

        const handle = input.handle
        const w = handle.width
        const h = handle.height

        const threshold = Math.max(0, Math.min(1, params.threshold ?? 0.5))
        const maxDistance = Math.max(1, params.maxDistance ?? 30)
        const mode = params.mode ?? "inside"
        const wrap = resolveEdges(params.edges, handle)

        const textureId = gpuTextureId(handle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            if (!gpu.compileAndRunShader) return undefined
            const r = runDistanceGPU(gpu, { ...handle, textureId }, params)
            return "error" in r ? undefined : gpuOpOutputs("distance", r)
        } : null

        return runKernelOrFallback(context, "Distance", kernel, () => {
            let src: Uint8Array | undefined
            if (context.gpu && handle.isGPU && handle.textureId) {
                const readback = context.gpu.readbackTexture(handle.textureId)
                if (readback) src = readback.data
            }
            if (!src && !handle.isGPU) src = handle.data
            if (!src) {
                return [{
                    portId: "out-image",
                    output: { type: "error", message: "Distance could not access input pixels" },
                }]
            }

            const thresh255 = threshold * 255

            // Seed pixels = 0; non-seeds = +Inf.
            const dist = new Float32Array(w * h)
            for (let y = 0; y < h; y++) {
                if ((y & 63) === 0 && context.isCancelled()) {
                    return [{ portId: "out-image", output: { type: "empty" } }]
                }
                for (let x = 0; x < w; x++) {
                    const si = (y * w + x) * 4
                    const luma = src[si] * LUMA_R + src[si + 1] * LUMA_G + src[si + 2] * LUMA_B
                    const isForeground = luma >= thresh255
                    const isSeed = mode === "inside" ? !isForeground : isForeground
                    dist[y * w + x] = isSeed ? 0 : Infinity
                }
            }

            chamferDistanceCPU(dist, w, h, wrap)

            const out = createCPUImageHandle("distance", w, h)
            const outData = out.data!
            for (let i = 0; i < w * h; i++) {
                const d = dist[i]
                const norm = d === Infinity ? 1 : Math.min(1, d / maxDistance)
                const v = Math.round(norm * 255)
                const oi = i * 4
                outData[oi] = v
                outData[oi + 1] = v
                outData[oi + 2] = v
                outData[oi + 3] = 255
            }

            return [{ portId: "out-image", output: { type: "image", handle: markTiles(uploadCPUHandleToGPU("distance", out, context.gpu), wrap) } }]
        })
    },
}
