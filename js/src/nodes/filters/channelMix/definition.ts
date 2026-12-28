// Weighted 3x3 blend of input channels into each output channel.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { ChannelMixParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { waitingFor } from "../../_waiting"

// params.xyz = R-row (rr, rg, rb); userUniforms[0..1] = G-row, B-row.
export const CHANNEL_MIX_KERNEL = defineFilterKernel({
    name: "channelMix",
    uniforms: 2,
    body: `
    float4 px = READ_INPUT(gid);
    float3 c = px.rgb;
    float r = dot(c, params.xyz);
    float g = dot(c, uniforms[0].xyz);
    float b = dot(c, uniforms[1].xyz);
    WRITE_OUTPUT(float4(clamp(float3(r, g, b), 0.0, 1.0), px.a));`,
})

export const channelMixNode: NodeDefinition<"channelMix"> = {
    type: "channelMix",
    displayName: "Channel Mix",
    description: "Mixes the red, green, blue and alpha channels into new ones",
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
        preset: {
            type: "select",
            label: "Preset",
            description: "Quick presets for common operations",
            default: "custom",
            options: [
                { label: "Custom", value: "custom" },
                { label: "Identity", value: "identity" },
                { label: "Luminance (Rec.709)", value: "luminance709" },
                { label: "Luminance (Rec.601)", value: "luminance601" },
                { label: "Sepia", value: "sepia" },
                { label: "Red ↔ Blue Swap", value: "swapRB" },
            ],
        },
        rr: { type: "slider", label: "R ← R", default: 1, min: -1, max: 2, step: 0.01, group: "Red Output" },
        rg: { type: "slider", label: "R ← G", default: 0, min: -1, max: 2, step: 0.01, group: "Red Output" },
        rb: { type: "slider", label: "R ← B", default: 0, min: -1, max: 2, step: 0.01, group: "Red Output" },
        gr: { type: "slider", label: "G ← R", default: 0, min: -1, max: 2, step: 0.01, group: "Green Output" },
        gg: { type: "slider", label: "G ← G", default: 1, min: -1, max: 2, step: 0.01, group: "Green Output" },
        gb: { type: "slider", label: "G ← B", default: 0, min: -1, max: 2, step: 0.01, group: "Green Output" },
        br: { type: "slider", label: "B ← R", default: 0, min: -1, max: 2, step: 0.01, group: "Blue Output" },
        bg: { type: "slider", label: "B ← G", default: 0, min: -1, max: 2, step: 0.01, group: "Blue Output" },
        bb: { type: "slider", label: "B ← B", default: 1, min: -1, max: 2, step: 0.01, group: "Blue Output" },
    },

    getDefaultParams(): ChannelMixParams {
        return {
            preset: "custom",
            rr: 1, rg: 0, rb: 0,
            gr: 0, gg: 1, gb: 0,
            br: 0, bg: 0, bb: 1,
        }
    },

    async execute(
        params: ChannelMixParams,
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

        let rr: number, rg: number, rb: number
        let gr: number, gg: number, gb: number
        let br: number, bg: number, bb: number

        const preset = params.preset ?? "custom"

        switch (preset) {
            case "identity":
                rr = 1; rg = 0; rb = 0
                gr = 0; gg = 1; gb = 0
                br = 0; bg = 0; bb = 1
                break
            case "luminance709":
                rr = 0.2126; rg = 0.7152; rb = 0.0722
                gr = 0.2126; gg = 0.7152; gb = 0.0722
                br = 0.2126; bg = 0.7152; bb = 0.0722
                break
            case "luminance601":
                rr = 0.299; rg = 0.587; rb = 0.114
                gr = 0.299; gg = 0.587; gb = 0.114
                br = 0.299; bg = 0.587; bb = 0.114
                break
            case "sepia":
                rr = 0.393; rg = 0.769; rb = 0.189
                gr = 0.349; gg = 0.686; gb = 0.168
                br = 0.272; bg = 0.534; bb = 0.131
                break
            case "swapRB":
                rr = 0; rg = 0; rb = 1
                gr = 0; gg = 1; gb = 0
                br = 1; bg = 0; bb = 0
                break
            default: // custom
                rr = params.rr ?? 1; rg = params.rg ?? 0; rb = params.rb ?? 0
                gr = params.gr ?? 0; gg = params.gg ?? 1; gb = params.gb ?? 0
                br = params.br ?? 0; bg = params.bg ?? 0; bb = params.bb ?? 1
        }

        const textureId = gpuTextureId(inputHandle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            if (!gpu.compileAndRunShader) return undefined
            const result = gpu.compileAndRunShader(
                CHANNEL_MIX_KERNEL.forPlatform(),
                textureId,
                inputHandle.width, inputHandle.height,
                rr, rg, rb, 0,
                undefined,
                [gr, gg, gb, 0,   br, bg, bb, 0],
            )
            if (result && result.textureId && result.textureId.length > 0) {
                return [{
                    portId: "out-image",
                    output: { type: "image", handle: createGPUImageHandle("chMix", result.textureId, inputHandle.width, inputHandle.height) },
                }]
            }
            return undefined
        } : null

        return runKernelOrFallback(context, "Channel Mix", kernel, () => {
            let srcData: Uint8Array | undefined
            if (context.gpu && inputHandle.isGPU) {
                const readback = context.gpu.readbackTexture(inputHandle.textureId)
                if (readback) srcData = readback.data
            }
            if (!srcData && !inputHandle.isGPU) srcData = inputHandle.data

            if (!srcData) {
                return [{ portId: "out-image", output: { type: "error", message: "ChannelMix: no input data available" } }]
            }

            const handle = createCPUImageHandle("chMix", inputHandle.width, inputHandle.height)
            for (let i = 0; i < handle.data.length; i += 4) {
                const r = srcData[i], g = srcData[i + 1], b = srcData[i + 2]
                handle.data[i] = Math.max(0, Math.min(255, Math.round(r * rr + g * rg + b * rb)))
                handle.data[i + 1] = Math.max(0, Math.min(255, Math.round(r * gr + g * gg + b * gb)))
                handle.data[i + 2] = Math.max(0, Math.min(255, Math.round(r * br + g * bg + b * bb)))
                handle.data[i + 3] = srcData[i + 3]
            }

            // Re-upload when a GPU exists: a raw CPU handle pins every downstream node
            // to CPU.
            return [{ portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("chMix", handle, context.gpu) } }]
        })
    },
}
