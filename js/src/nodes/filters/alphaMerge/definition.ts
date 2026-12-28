// RGB from the first input, alpha from the second (luma, red or alpha).
// The RGB is taken as straight/opaque (a lit material cut to a silhouette), and
// the output is PREMULTIPLIED by the new alpha.
//
// RGBA16F out: the alpha is often data (a height packed for a game texture),
// and 8-bit premultiplied colour keeps only `alpha` levels of the colour. At
// 16F the exporters' float division (core/renderer/StraightAlpha.h) gives the
// file its colour back at any alpha above 0.

import type { NodeDefinition, GPUOpInput, GPUOpResult } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { AlphaMergeParams } from "../../../node-types"
import { createGPUImageHandle, createCPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { defineFilterKernel, LUMA_HELPER } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import { gpuOpOutputs } from "../../_gpuOp"
import { mixTiles } from "../../_edges"
import { waitingFor } from "../../_waiting"

const LUMA_R = 0.299
const LUMA_G = 0.587
const LUMA_B = 0.114

// params.x = alpha channel mode (0 = luma, 1 = red, 2 = alpha)
export const ALPHA_MERGE_KERNEL = defineFilterKernel({
    name: "alphaMerge",
    extraInputs: 1,
    prelude: LUMA_HELPER,
    body: `
    int mode = int(params.x + 0.5);
    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);
    float4 aSrc = SAMPLE_INPUT_N(3, uv);
    float alpha = mode == 1 ? aSrc.r : (mode == 2 ? aSrc.a : luma(aSrc.rgb));
    float3 rgb = SAMPLE_INPUT(uv).rgb;
    // RGB from the first input, alpha from the second; premultiplied by the new alpha.
    WRITE_OUTPUT(float4(rgb * alpha, alpha));`,
})

const MODE_INDEX: Record<string, number> = { luma: 0, red: 1, alpha: 2 }

/** The GPU path, shared by the executor and the script API. The output is
 *  the RGB input's size; the Alpha input is sampled across it. */
export function runAlphaMergeGPU(gpu: GPUContext, rgb: GPUOpInput, alpha: GPUOpInput, params: Partial<AlphaMergeParams>): GPUOpResult {
    const result = gpu.compileAndRunShader(
        ALPHA_MERGE_KERNEL.forPlatform(),
        rgb.textureId, rgb.width, rgb.height,
        MODE_INDEX[params.alphaChannel ?? "luma"] ?? 0, 0, 0, 0,
        [alpha.textureId], undefined, ShaderOutputFormat.RGBA16F,
    )
    if (!result?.textureId || result.textureId.length === 0) return { error: result?.error || "Alpha Merge shader failed" }
    // Per pixel (keepsTiles): tiles when both inputs do.
    return { textureId: result.textureId, width: rgb.width, height: rgb.height, tiles: mixTiles([rgb, alpha]) }
}

export const alphaMergeNode: NodeDefinition<"alphaMerge"> = {
    type: "alphaMerge",
    displayName: "Alpha Merge",
    description: "Takes the color from one image and the transparency from another",
    category: "FILTERS",
    family: "channels",
    capabilities: { followsInput: true },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    ports: {
        inputs: [
            { id: "in-rgb", name: "RGB", type: "image" },
            { id: "in-alpha", name: "Alpha", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        alphaChannel: {
            type: "select",
            label: "Alpha From",
            description: "Which channel of the Alpha input becomes the output alpha.",
            default: "luma",
            options: [
                { value: "luma", label: "Luma" },
                { value: "red", label: "Red" },
                { value: "alpha", label: "Alpha" },
            ],
        },
    },

    getDefaultParams(): AlphaMergeParams {
        return { alphaChannel: "luma" }
    },

    async execute(
        params: AlphaMergeParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const rgb = context.getInput("in-rgb")
        const alpha = context.getInput("in-alpha")
        if (!rgb || rgb.type !== "image") {
            return waitingFor("in-rgb")
        }
        if (!alpha || alpha.type !== "image") {
            return waitingFor("in-alpha")
        }

        const rgbHandle = rgb.handle
        const alphaHandle = alpha.handle
        const w = rgbHandle.width
        const h = rgbHandle.height
        const mode = MODE_INDEX[params.alphaChannel ?? "luma"] ?? 0

        const rgbTex = gpuTextureId(rgbHandle)
        const alphaTex = gpuTextureId(alphaHandle)
        const kernel = rgbTex && alphaTex ? (gpu: GPUContext): PortOutput[] | undefined => {
            if (!gpu.compileAndRunShader) return undefined
            const r = runAlphaMergeGPU(gpu, { ...rgbHandle, textureId: rgbTex }, { ...alphaHandle, textureId: alphaTex }, params)
            return "error" in r ? undefined : gpuOpOutputs("alphaMerge", r)
        } : null

        return runKernelOrFallback(context, "Alpha Merge", kernel, () => {
            let rgbSrc: Uint8Array | Uint8ClampedArray | undefined
            let alphaSrc: Uint8Array | Uint8ClampedArray | undefined
            let aw = w, ah = h
            if (context.gpu && rgbHandle.isGPU && rgbHandle.textureId) {
                rgbSrc = context.gpu.readbackTexture(rgbHandle.textureId)?.data
            } else if (!rgbHandle.isGPU) {
                rgbSrc = rgbHandle.data
            }
            if (context.gpu && alphaHandle.isGPU && alphaHandle.textureId) {
                const rb = context.gpu.readbackTexture(alphaHandle.textureId)
                if (rb) { alphaSrc = rb.data; aw = rb.width; ah = rb.height }
            } else if (!alphaHandle.isGPU) {
                alphaSrc = alphaHandle.data; aw = alphaHandle.width; ah = alphaHandle.height
            }
            if (!rgbSrc || !alphaSrc) {
                return [{ portId: "out-image", output: { type: "error", message: "Alpha Merge requires readable inputs" } }]
            }

            const out = createCPUImageHandle("alphaMerge", w, h)
            const outData = out.data!
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const oi = (y * w + x) * 4
                    // The alpha input may differ in size.
                    const ax = aw === w ? x : Math.min(aw - 1, Math.floor((x / w) * aw))
                    const ay = ah === h ? y : Math.min(ah - 1, Math.floor((y / h) * ah))
                    const ai = (ay * aw + ax) * 4
                    const ar = alphaSrc[ai] / 255, ag = alphaSrc[ai + 1] / 255, ab = alphaSrc[ai + 2] / 255
                    const a = mode === 1 ? ar : (mode === 2 ? alphaSrc[ai + 3] / 255 : LUMA_R * ar + LUMA_G * ag + LUMA_B * ab)
                    outData[oi] = Math.round(rgbSrc[oi] * a)
                    outData[oi + 1] = Math.round(rgbSrc[oi + 1] * a)
                    outData[oi + 2] = Math.round(rgbSrc[oi + 2] * a)
                    outData[oi + 3] = Math.round(a * 255)
                }
            }
            return [{ portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("alphaMerge", out, context.gpu) } }]
        })
    },
}
