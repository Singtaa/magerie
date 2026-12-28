import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { ChannelClampParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { waitingFor } from "../../_waiting"

// mins is the float4 params (b0); maxs is the first b1 user-uniform slot.
export const CHANNEL_CLAMP_KERNEL = defineFilterKernel({
    name: "channelClamp",
    uniforms: 1,
    body: `
    float4 px = READ_INPUT(gid);
    WRITE_OUTPUT(clamp(px, params, uniforms[0]));`,
})

export const channelClampNode: NodeDefinition<"channelClamp"> = {
    type: "channelClamp",
    displayName: "Channel Clamp",
    description: "Limits each color channel to a range you set",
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
        rMin: { type: "slider", label: "R Min", default: 0, min: 0, max: 1, step: 0.01, group: "Red" },
        rMax: { type: "slider", label: "R Max", default: 1, min: 0, max: 1, step: 0.01, group: "Red" },
        gMin: { type: "slider", label: "G Min", default: 0, min: 0, max: 1, step: 0.01, group: "Green" },
        gMax: { type: "slider", label: "G Max", default: 1, min: 0, max: 1, step: 0.01, group: "Green" },
        bMin: { type: "slider", label: "B Min", default: 0, min: 0, max: 1, step: 0.01, group: "Blue" },
        bMax: { type: "slider", label: "B Max", default: 1, min: 0, max: 1, step: 0.01, group: "Blue" },
        aMin: { type: "slider", label: "A Min", default: 0, min: 0, max: 1, step: 0.01, group: "Alpha" },
        aMax: { type: "slider", label: "A Max", default: 1, min: 0, max: 1, step: 0.01, group: "Alpha" },
    },

    getDefaultParams(): ChannelClampParams {
        return {
            rMin: 0, rMax: 1,
            gMin: 0, gMax: 1,
            bMin: 0, bMax: 1,
            aMin: 0, aMax: 1,
        }
    },

    async execute(
        params: ChannelClampParams,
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

        const rMin01 = params.rMin ?? 0
        const rMax01 = params.rMax ?? 1
        const gMin01 = params.gMin ?? 0
        const gMax01 = params.gMax ?? 1
        const bMin01 = params.bMin ?? 0
        const bMax01 = params.bMax ?? 1
        const aMin01 = params.aMin ?? 0
        const aMax01 = params.aMax ?? 1

        const textureId = gpuTextureId(inputHandle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            if (!gpu.compileAndRunShader) return undefined
            const result = gpu.compileAndRunShader(
                CHANNEL_CLAMP_KERNEL.forPlatform(),
                textureId,
                inputHandle.width, inputHandle.height,
                rMin01, gMin01, bMin01, aMin01,
                undefined,
                [rMax01, gMax01, bMax01, aMax01],
            )
            if (result && result.textureId && result.textureId.length > 0) {
                return [{
                    portId: "out-image",
                    output: { type: "image", handle: createGPUImageHandle("chClamp", result.textureId, inputHandle.width, inputHandle.height) },
                }]
            }
            return undefined
        } : null

        return runKernelOrFallback(context, "Channel Clamp", kernel, () => {
            // 0..255 byte math.
            const rMin = Math.round(rMin01 * 255)
            const rMax = Math.round(rMax01 * 255)
            const gMin = Math.round(gMin01 * 255)
            const gMax = Math.round(gMax01 * 255)
            const bMin = Math.round(bMin01 * 255)
            const bMax = Math.round(bMax01 * 255)
            const aMin = Math.round(aMin01 * 255)
            const aMax = Math.round(aMax01 * 255)

            let srcData: Uint8Array | undefined
            if (context.gpu && inputHandle.isGPU) {
                const readback = context.gpu.readbackTexture(inputHandle.textureId)
                if (readback) srcData = readback.data
            }
            if (!srcData && !inputHandle.isGPU) srcData = inputHandle.data

            if (!srcData) {
                return [{ portId: "out-image", output: { type: "error", message: "ChannelClamp: no input data available" } }]
            }

            const handle = createCPUImageHandle("chClamp", inputHandle.width, inputHandle.height)
            for (let i = 0; i < handle.data.length; i += 4) {
                handle.data[i] = Math.max(rMin, Math.min(rMax, srcData[i]))
                handle.data[i + 1] = Math.max(gMin, Math.min(gMax, srcData[i + 1]))
                handle.data[i + 2] = Math.max(bMin, Math.min(bMax, srcData[i + 2]))
                handle.data[i + 3] = Math.max(aMin, Math.min(aMax, srcData[i + 3]))
            }

            // A raw CPU handle would pin every downstream node to CPU.
            return [{ portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("chClamp", handle, context.gpu) } }]
        })
    },
}
