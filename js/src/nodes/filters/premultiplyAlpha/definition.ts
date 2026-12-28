import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { PremultiplyAlphaParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { waitingFor } from "../../_waiting"

export const PREMUL_ALPHA_KERNEL = defineFilterKernel({
    name: "premultiplyAlpha",
    body: `
    float4 px = READ_INPUT(gid);
    bool unpremul = params.x > 0.5;
    if (unpremul) {
        float3 c = px.a > 0.0 ? clamp(px.rgb / px.a, 0.0, 1.0) : float3(0.0, 0.0, 0.0);
        WRITE_OUTPUT(float4(c, px.a));
    } else {
        WRITE_OUTPUT(float4(px.rgb * px.a, px.a));
    }`,
})

export const premultiplyAlphaNode: NodeDefinition<"premultiplyAlpha"> = {
    type: "premultiplyAlpha",
    displayName: "Premultiply Alpha",
    description: "Converts between premultiplied and straight transparency",
    category: "FILTERS",
    family: "channels",
    capabilities: { followsInput: true },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        mode: {
            type: "select",
            label: "Mode",
            description: "Premultiply or unpremultiply alpha",
            default: "premultiply",
            options: [
                { label: "Premultiply", value: "premultiply" },
                { label: "Unpremultiply", value: "unpremultiply" },
            ],
        },
    },

    getDefaultParams(): PremultiplyAlphaParams {
        return { mode: "premultiply" }
    },

    async execute(
        params: PremultiplyAlphaParams,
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
        const mode = params.mode ?? "premultiply"

        const textureId = gpuTextureId(inputHandle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            if (!gpu.compileAndRunShader) return undefined
            const modeF = mode === "premultiply" ? 0 : 1
            const result = gpu.compileAndRunShader(
                PREMUL_ALPHA_KERNEL.forPlatform(),
                textureId,
                inputHandle.width, inputHandle.height,
                modeF, 0, 0, 0,
            )
            if (!result || !result.textureId || result.textureId.length === 0) return undefined
            return [{
                portId: "out-image",
                output: { type: "image", handle: createGPUImageHandle("premulAlpha", result.textureId, inputHandle.width, inputHandle.height) },
            }]
        } : null

        return runKernelOrFallback(context, "Premultiply Alpha", kernel, () => {
            let srcData: Uint8Array | undefined
            if (context.gpu && inputHandle.isGPU) {
                const readback = context.gpu.readbackTexture(inputHandle.textureId)
                if (readback) srcData = readback.data
            }

            if (!srcData && !inputHandle.isGPU) {
                srcData = inputHandle.data
            }

            if (!srcData) {
                return [{ portId: "out-image", output: { type: "error", message: "PremultiplyAlpha: no input data available" } }]
            }

            const handle = createCPUImageHandle("premulAlpha", inputHandle.width, inputHandle.height)

            if (mode === "premultiply") {
                for (let i = 0; i < handle.data.length; i += 4) {
                    const a = srcData[i + 3] / 255
                    handle.data[i] = Math.round(srcData[i] * a)
                    handle.data[i + 1] = Math.round(srcData[i + 1] * a)
                    handle.data[i + 2] = Math.round(srcData[i + 2] * a)
                    handle.data[i + 3] = srcData[i + 3]
                }
            } else {
                for (let i = 0; i < handle.data.length; i += 4) {
                    const a = srcData[i + 3]
                    if (a === 0) {
                        handle.data[i] = 0
                        handle.data[i + 1] = 0
                        handle.data[i + 2] = 0
                        handle.data[i + 3] = 0
                    } else {
                        const invA = 255 / a
                        handle.data[i] = Math.min(255, Math.round(srcData[i] * invA))
                        handle.data[i + 1] = Math.min(255, Math.round(srcData[i + 1] * invA))
                        handle.data[i + 2] = Math.min(255, Math.round(srcData[i + 2] * invA))
                        handle.data[i + 3] = a
                    }
                }
            }

            return [{ portId: "out-image", output: { type: "image", handle } }]
        })
    },
}
