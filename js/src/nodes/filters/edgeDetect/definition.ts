// Edges via Sobel, Prewitt or Laplacian.
//
// `edges` (the image edge, not the detected ones): on a tiling input the 3x3
// reads round the edge (SAMPLE_INPUT through the wrap variant's sampler).

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { EdgeDetectParams } from "../../../node-types"
import { createGPUImageHandle, createCPUImageHandle } from "../../imageHandles"
import { computeLuminance } from "../../colorUtils"
import { defineFilterKernel, LUMA_HELPER } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles, edgeIndex } from "../../_edges"
import { waitingFor } from "../../_waiting"

export const EDGE_DETECT_KERNEL = defineFilterKernel({
    name: "edgeDetect",
    edges: true,
    prelude: LUMA_HELPER,
    body: `
    // params.x = method (0=sobel, 1=prewitt, 2=laplacian)
    // params.y = threshold
    // params.z = overlay (0=no, 1=yes)
    int method = int(params.x);
    float threshold = params.y;
    float overlay = params.z;

    float2 texel = float2(1.0 / float(OUT_W), 1.0 / float(OUT_H));
    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);

    // Sample 3x3 neighborhood luminance
    float tl = luma(SAMPLE_INPUT(uv + float2(-texel.x, -texel.y)).rgb);
    float t  = luma(SAMPLE_INPUT(uv + float2(     0.0, -texel.y)).rgb);
    float tr = luma(SAMPLE_INPUT(uv + float2( texel.x, -texel.y)).rgb);
    float l  = luma(SAMPLE_INPUT(uv + float2(-texel.x,      0.0)).rgb);
    float c  = luma(SAMPLE_INPUT(uv).rgb);
    float r  = luma(SAMPLE_INPUT(uv + float2( texel.x,      0.0)).rgb);
    float bl = luma(SAMPLE_INPUT(uv + float2(-texel.x,  texel.y)).rgb);
    float b  = luma(SAMPLE_INPUT(uv + float2(     0.0,  texel.y)).rgb);
    float br = luma(SAMPLE_INPUT(uv + float2( texel.x,  texel.y)).rgb);

    float edge = 0.0;

    if (method == 0) {
        // Sobel
        float gx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl);
        float gy = (bl + 2.0 * b + br) - (tl + 2.0 * t + tr);
        edge = sqrt(gx * gx + gy * gy);
    } else if (method == 1) {
        // Prewitt
        float gx = (tr + r + br) - (tl + l + bl);
        float gy = (bl + b + br) - (tl + t + tr);
        edge = sqrt(gx * gx + gy * gy);
    } else {
        // Laplacian
        edge = abs(t + b + l + r - 4.0 * c);
    }

    // Apply threshold
    edge = edge > threshold ? edge : 0.0;
    edge = saturate(edge);

    float4 color;
    if (overlay > 0.5) {
        float4 original = SAMPLE_INPUT(uv);
        color = float4(mix(original.rgb, float3(1.0, 1.0, 1.0), edge), original.a);
    } else {
        color = float4(edge, edge, edge, 1.0);
    }

    WRITE_OUTPUT(color);`,
})

function executeCPU(
    inputData: Uint8Array,
    width: number,
    height: number,
    method: string,
    threshold: number,
    overlay: boolean,
    wrap: boolean,
): Uint8Array {
    const out = new Uint8Array(width * height * 4)

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const x0 = edgeIndex(x - 1, width, wrap)
            const x1 = edgeIndex(x + 1, width, wrap)
            const y0 = edgeIndex(y - 1, height, wrap)
            const y1 = edgeIndex(y + 1, height, wrap)

            const lum = (px: number, py: number) => {
                const i = (py * width + px) * 4
                return computeLuminance(inputData[i], inputData[i + 1], inputData[i + 2]) / 255
            }

            const tl = lum(x0, y0), t = lum(x, y0), tr = lum(x1, y0)
            const l = lum(x0, y), c = lum(x, y), r = lum(x1, y)
            const bl = lum(x0, y1), b = lum(x, y1), br = lum(x1, y1)

            let edge = 0
            if (method === "sobel") {
                const gx = (tr + 2 * r + br) - (tl + 2 * l + bl)
                const gy = (bl + 2 * b + br) - (tl + 2 * t + tr)
                edge = Math.sqrt(gx * gx + gy * gy)
            } else if (method === "prewitt") {
                const gx = (tr + r + br) - (tl + l + bl)
                const gy = (bl + b + br) - (tl + t + tr)
                edge = Math.sqrt(gx * gx + gy * gy)
            } else {
                edge = Math.abs(t + b + l + r - 4 * c)
            }

            edge = edge > threshold ? edge : 0
            edge = Math.min(1, Math.max(0, edge))

            const i = (y * width + x) * 4
            if (overlay) {
                const sr = inputData[i] / 255, sg = inputData[i + 1] / 255, sb = inputData[i + 2] / 255
                out[i]     = Math.round((sr + (1 - sr) * edge) * 255)
                out[i + 1] = Math.round((sg + (1 - sg) * edge) * 255)
                out[i + 2] = Math.round((sb + (1 - sb) * edge) * 255)
                out[i + 3] = inputData[i + 3]
            } else {
                const v = Math.round(edge * 255)
                out[i] = v; out[i + 1] = v; out[i + 2] = v; out[i + 3] = 255
            }
        }
    }

    return out
}

const METHOD_MAP: Record<string, number> = { sobel: 0, prewitt: 1, laplacian: 2 }

export const edgeDetectNode: NodeDefinition<"edgeDetect"> = {
    type: "edgeDetect",
    displayName: "Edge Detect",
    searchAliases: ["outline", "sobel", "lines"],
    description: "Finds the edges in an image and draws them as lines",
    category: "FILTERS",
    capabilities: { followsInput: true },
    icon: "border-outer",

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Edges", type: "image" }],
    },

    parameters: {
        method: {
            type: "select",
            label: "Method",
            description: "Edge detection algorithm",
            default: "sobel",
            options: [
                { label: "Sobel", value: "sobel" },
                { label: "Prewitt", value: "prewitt" },
                { label: "Laplacian", value: "laplacian" },
            ],
        },
        threshold: {
            animatable: true,
            type: "slider",
            label: "Threshold",
            description: "Minimum edge strength to detect (0 = all edges)",
            default: 0.0,
            min: 0,
            max: 1,
            step: 0.01,
        },
        overlay: {
            type: "checkbox",
            label: "Overlay",
            description: "Show edges overlaid on original image",
            default: false,
        },
        edges: EDGES_PARAM,
    },

    getDefaultParams(): EdgeDetectParams {
        return {
            method: "sobel",
            threshold: 0.0,
            overlay: false,
            edges: EDGES_DEFAULT,
        }
    },

    async execute(
        params: EdgeDetectParams,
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
        const method = params.method ?? "sobel"
        const threshold = params.threshold ?? 0.0
        const overlay = params.overlay ?? false
        const wrap = resolveEdges(params.edges, inputHandle)

        const textureId = gpuTextureId(inputHandle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            const result = gpu.compileAndRunShader(
                EDGE_DETECT_KERNEL.forPlatform(wrap),
                textureId,
                inputHandle.width,
                inputHandle.height,
                METHOD_MAP[method] ?? 0, threshold, overlay ? 1 : 0, 0
            )
            if (!result || !result.textureId || result.textureId.length === 0) return undefined
            const handle = markTiles(createGPUImageHandle("edgeDetect", result.textureId, inputHandle.width, inputHandle.height), wrap)
            return [{ portId: "out-image", output: { type: "image", handle } }]
        } : null

        return runKernelOrFallback(context, "Edge Detect", kernel, () => {
            if (context.gpu && textureId) {
                const readback = context.gpu.readbackTexture(textureId)
                if (readback) {
                    const outData = executeCPU(readback.data, readback.width, readback.height, method, threshold, overlay, wrap)
                    const handle = markTiles(createCPUImageHandle("edgeDetect", readback.width, readback.height), wrap)
                    handle.data.set(outData)
                    return [{ portId: "out-image", output: { type: "image", handle } }]
                }
            }

            if (!inputHandle.isGPU) {
                const outData = executeCPU(inputHandle.data, inputHandle.width, inputHandle.height, method, threshold, overlay, wrap)
                const handle = markTiles(createCPUImageHandle("edgeDetect", inputHandle.width, inputHandle.height), wrap)
                handle.data.set(outData)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }

            return [{ portId: "out-image", output: { type: "error", message: "No image data available" } }]
        })
    },
}
