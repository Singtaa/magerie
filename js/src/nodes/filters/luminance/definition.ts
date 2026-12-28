// Grayscale with selectable methods.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { LuminanceParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { waitingFor } from "../../_waiting"

type LuminanceMethod = "rec709" | "rec601" | "average" | "max" | "min"

const LUMINANCE_METHOD_INDEX: Record<LuminanceMethod, number> = {
    rec709: 0, rec601: 1, average: 2, max: 3, min: 4,
}

export const LUMINANCE_KERNEL = defineFilterKernel({
    name: "luminance",
    body: `
    float4 px = READ_INPUT(gid);
    int method = int(params.x + 0.5);

    float y;
    if (method == 1) {
        y = dot(px.rgb, float3(0.299, 0.587, 0.114));
    } else if (method == 2) {
        y = (px.r + px.g + px.b) / 3.0;
    } else if (method == 3) {
        y = max(max(px.r, px.g), px.b);
    } else if (method == 4) {
        y = min(min(px.r, px.g), px.b);
    } else {
        y = dot(px.rgb, float3(0.2126, 0.7152, 0.0722));  // rec709 default
    }

    WRITE_OUTPUT(float4(y, y, y, px.a));`,
})

function computeLuminance(r: number, g: number, b: number, method: LuminanceMethod): number {
    switch (method) {
        case "rec709": return 0.2126 * r + 0.7152 * g + 0.0722 * b
        case "rec601": return 0.299 * r + 0.587 * g + 0.114 * b
        case "average": return (r + g + b) / 3
        case "max": return Math.max(r, g, b)
        case "min": return Math.min(r, g, b)
        default: return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
}

export const luminanceNode: NodeDefinition<"luminance"> = {
    type: "luminance",
    displayName: "Luminance",
    description: "Turns the image into grayscale",
    category: "FILTERS",
    family: "adjustments",
    capabilities: { followsInput: true },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        method: {
            type: "select",
            label: "Method",
            description: "Grayscale conversion method",
            default: "rec709",
            options: [
                { label: "Rec. 709 (HDTV)", value: "rec709" },
                { label: "Rec. 601 (SDTV)", value: "rec601" },
                { label: "Average", value: "average" },
                { label: "Maximum", value: "max" },
                { label: "Minimum", value: "min" },
            ],
        },
    },

    getDefaultParams(): LuminanceParams {
        return { method: "rec709" }
    },

    async execute(
        params: LuminanceParams,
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
        const method = (params.method ?? "rec709") as LuminanceMethod

        const textureId = gpuTextureId(inputHandle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            if (!gpu.compileAndRunShader) return undefined
            const methodIdx = LUMINANCE_METHOD_INDEX[method] ?? 0
            const result = gpu.compileAndRunShader(
                LUMINANCE_KERNEL.forPlatform(),
                textureId,
                inputHandle.width, inputHandle.height,
                methodIdx, 0, 0, 0,
            )
            if (!result || !result.textureId || result.textureId.length === 0) return undefined
            return [{
                portId: "out-image",
                output: { type: "image", handle: createGPUImageHandle("luminance", result.textureId, inputHandle.width, inputHandle.height) },
            }]
        } : null

        return runKernelOrFallback(context, "Luminance", kernel, () => {
            let srcData: Uint8Array | undefined
            if (context.gpu && inputHandle.isGPU) {
                const readback = context.gpu.readbackTexture(inputHandle.textureId)
                if (readback) srcData = readback.data
            }
            if (!srcData && !inputHandle.isGPU) srcData = inputHandle.data

            if (!srcData) {
                return [{ portId: "out-image", output: { type: "error", message: "Luminance: no input data available" } }]
            }

            const handle = createCPUImageHandle("luminance", inputHandle.width, inputHandle.height)
            for (let i = 0; i < handle.data.length; i += 4) {
                const lum = Math.round(computeLuminance(srcData[i], srcData[i + 1], srcData[i + 2], method))
                handle.data[i] = lum
                handle.data[i + 1] = lum
                handle.data[i + 2] = lum
                handle.data[i + 3] = srcData[i + 3]
            }

            return [{ portId: "out-image", output: { type: "image", handle } }]
        })
    },
}
