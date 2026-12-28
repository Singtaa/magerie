// Stretches the input's actual min..max to [0, 1].
//   "luminance" (default): min/max of Rec.601 luma, one scale + offset for
//     R/G/B: hue and chroma kept.
//   "perChannel": per R / G / B; can shift hue.
//
// GPU: min/max are the first/last non-zero bins of the 256-bin histogram,
// packed as a 2x1 stats texture for REMAP_KERNEL. gpu.computeHistogramRange
// builds that texture on the GPU, so nothing crosses to JS and the main thread
// never waits on the GPU (#1305: the wait was most of a drag's frame on a
// composed Windows window). Without it the bins are read back
// (gpu.computeHistogram) and the same bytes uploaded. The histogram
// unpremultiplies and skips fully transparent pixels, so a transparent region
// does not drag the min to 0.
//
// A float input (a 32-bit float height, docs/design/height-precision.md rule
// 3) takes its min / max exactly instead: the 256 bins misplace each end by up
// to half a bin, which clips a stretched gentle height into a flat cap at its
// peaks. MIN_MAX_KERNEL reduces 8x8 blocks on the GPU until one texel is left,
// STATS_KERNEL packs the two into the same 2x1 stats layout, in float, and
// nothing crosses to JS. An 8-bit input keeps the histogram and its bytes.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { AutoLevelsParams } from "../../../node-types"
import type { GPUOpInput, GPUOpResult } from "../../types"
import { gpuOpOutputs } from "../../_gpuOp"
import { mixTiles } from "../../_edges"
import { createCPUImageHandle, createGPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { defineFilterKernel, LUMA_HELPER } from "../../_kernel"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { waitingFor } from "../../_waiting"

const LUMA_R = 0.299
const LUMA_G = 0.587
const LUMA_B = 0.114

/** 0..255. An empty histogram (all transparent) gives [0, 0]: the remap's
 *  flat-input branch then emits mid-gray. */
function minMaxFromBins(bins: number[] | null): [number, number] | null {
    if (!bins || bins.length !== 256) return null
    let lo = -1
    let hi = -1
    for (let i = 0; i < 256; i++) {
        if (bins[i] > 0) {
            hi = i
            if (lo < 0) lo = i
        }
    }
    return lo < 0 ? [0, 0] : [lo, hi]
}

// The stats texture (additionalTextureIds[0]) at slot 3.
export const REMAP_KERNEL = defineFilterKernel({
    name: "autoLevelsRemap",
    extraInputs: 1,
    body: `
    int mode = int(params.x + 0.5);
    float4 px = READ_INPUT(gid);
    float4 mins = READ_INPUT_N(3, uint2(0u, 0u));
    float4 maxs = READ_INPUT_N(3, uint2(1u, 0u));

    if (mode == 0) {
        float lmin = mins.r;
        float lmax = maxs.r;
        float range = lmax - lmin;
        float3 outc;
        if (range < 1.0 / 1024.0) {
            // Flat input -> mid-gray (matches CPU semantics).
            outc = float3(0.5, 0.5, 0.5);
        } else {
            outc = clamp((px.rgb - lmin) / range, 0.0, 1.0);
        }
        WRITE_OUTPUT(float4(outc, px.a));
    } else {
        float3 lo = mins.rgb;
        float3 hi = maxs.rgb;
        // Match CPU's Math.max(1, rmax - rmin): floor at 1/255 to avoid
        // divide-by-zero while keeping near-flat channels mostly identity.
        float3 range = max(hi - lo, float3(1.0 / 255.0, 1.0 / 255.0, 1.0 / 255.0));
        float3 outc = clamp((px.rgb - lo) / range, 0.0, 1.0);
        WRITE_OUTPUT(float4(outc, px.a));
    }`,
})

/** One reduction step: each output texel is the min (params.y 0) or max (1)
 *  of an 8x8 block of the input. The first step (params.x 1) reads the image:
 *  unpremultiplied (luma, r, g, b), skipping fully transparent pixels, as the
 *  histogram does; later steps combine those. An empty block holds a
 *  sentinel past 1e29. */
const MIN_MAX_KERNEL = defineFilterKernel({
    name: "autoLevelsMinMax",
    prelude: LUMA_HELPER,
    body: `
    uint iw;
    uint ih;
    INPUT_SIZE(iw, ih);
    int first = int(params.x + 0.5);
    int isMax = int(params.y + 0.5);
    float big = isMax == 1 ? -1.0e30 : 1.0e30;
    float4 acc = float4(big, big, big, big);
    uint x0 = gid.x * 8u;
    uint y0 = gid.y * 8u;
    LOOP for (uint dy = 0u; dy < 8u; dy++) {
        LOOP for (uint dx = 0u; dx < 8u; dx++) {
            uint x = x0 + dx;
            uint y = y0 + dy;
            if (x < iw && y < ih) {
                float4 c = READ_INPUT(uint2(x, y));
                float4 v = c;
                bool use = true;
                if (first == 1) {
                    use = c.a > 0.0;
                    float3 rgb = use ? clamp(c.rgb / max(c.a, 1.0e-8), 0.0, 1.0) : float3(0.0, 0.0, 0.0);
                    v = float4(luma(rgb), rgb.r, rgb.g, rgb.b);
                }
                if (use) acc = isMax == 1 ? max(acc, v) : min(acc, v);
            }
        }
    }
    WRITE_OUTPUT(acc);`,
})

/** The 2x1 stats texture REMAP_KERNEL reads: texel 0 the mins, texel 1 the
 *  maxs, luma in all three for mode 0 (params.x). An empty image (sentinels)
 *  gives 0 and 0, as the histogram's empty table does. */
const STATS_KERNEL = defineFilterKernel({
    name: "autoLevelsStats",
    extraInputs: 2,
    body: `
    int mode = int(params.x + 0.5);
    float4 v = gid.x == 0u ? READ_INPUT_N(3, uint2(0u, 0u)) : READ_INPUT_N(4, uint2(0u, 0u));
    if (abs(v.x) > 1.0e29) v = float4(0.0, 0.0, 0.0, 0.0);
    float3 o = mode == 0 ? float3(v.x, v.x, v.x) : float3(v.y, v.z, v.w);
    WRITE_OUTPUT(float4(o, 1.0));`,
})

/** The exact min (isMax 0) or max (1) of the image, as a 1x1 RGBA32F texture
 *  of (luma, r, g, b). Undefined on a kernel failure. */
function reduceMinMax(gpu: GPUContext, textureId: string, w: number, h: number, isMax: number): string | undefined {
    let current = textureId
    let cw = w
    let ch = h
    let first = 1
    do {
        const nw = Math.max(1, Math.ceil(cw / 8))
        const nh = Math.max(1, Math.ceil(ch / 8))
        const r = gpu.compileAndRunShader(
            MIN_MAX_KERNEL.forPlatform(), current, nw, nh, first, isMax, 0, 0,
            undefined, undefined, ShaderOutputFormat.RGBA32F,
        )
        if (current !== textureId) gpu.releaseTexture(current)
        if (!r?.textureId) return undefined
        current = r.textureId
        cw = nw
        ch = nh
        first = 0
    } while (cw > 1 || ch > 1)
    return current
}

/** The float stats texture for a float input; undefined on a kernel failure. */
function exactStats(gpu: GPUContext, textureId: string, w: number, h: number, modeIdx: number): string | undefined {
    const lo = reduceMinMax(gpu, textureId, w, h, 0)
    if (!lo) return undefined
    const hi = reduceMinMax(gpu, textureId, w, h, 1)
    if (!hi) {
        gpu.releaseTexture(lo)
        return undefined
    }
    const r = gpu.compileAndRunShader(
        STATS_KERNEL.forPlatform(), lo, 2, 1, modeIdx, 0, 0, 0,
        [lo, hi], undefined, ShaderOutputFormat.RGBA32F,
    )
    gpu.releaseTexture(lo)
    gpu.releaseTexture(hi)
    return r?.textureId || undefined
}

/** The GPU path, shared by the executor and the script API: the histogram's
 *  range, then a remap that stretches it to 0..1. */
export function runAutoLevelsGPU(gpu: GPUContext, input: GPUOpInput, params: Partial<AutoLevelsParams>): GPUOpResult {
    if (!gpu.computeHistogram) return { error: "Auto Levels needs computeHistogram" }
    const { textureId, width: w, height: h } = input
    const modeIdx = (params.mode ?? "luminance") === "luminance" ? 0 : 1
    const format = gpu.getTextureFormat?.(textureId)
    if (format !== undefined && format !== ShaderOutputFormat.RGBA8) {
        const statsId = exactStats(gpu, textureId, w, h, modeIdx)
        if (statsId) {
            // The input's own format: the float stats must not widen it.
            const remap = gpu.compileAndRunShader(
                REMAP_KERNEL.forPlatform(), textureId, w, h, modeIdx, 0, 0, 0,
                [statsId], undefined, format,
            )
            gpu.releaseTexture(statsId)
            if (remap?.textureId) return { textureId: remap.textureId, width: w, height: h, tiles: mixTiles([input]) }
        }
    }
    const rangeId = gpu.computeHistogramRange?.(textureId, modeIdx)
    if (rangeId) {
        const remap = gpu.compileAndRunShader(
            REMAP_KERNEL.forPlatform(), textureId, w, h, modeIdx, 0, 0, 0, [rangeId],
        )
        gpu.releaseTexture(rangeId)
        if (!remap || !remap.textureId) return { error: remap?.error || "Auto Levels shader failed" }
        return { textureId: remap.textureId, width: w, height: h, tiles: mixTiles([input]) }
    }
    let mins: [number, number, number] | null = null
    let maxs: [number, number, number] | null = null
    if (modeIdx === 0) {
        const mm = minMaxFromBins(gpu.computeHistogram(textureId))
        if (mm) {
            mins = [mm[0], mm[0], mm[0]]
            maxs = [mm[1], mm[1], mm[1]]
        }
    } else {
        const r = minMaxFromBins(gpu.computeHistogram(textureId, 1))
        const g = minMaxFromBins(gpu.computeHistogram(textureId, 2))
        const b = minMaxFromBins(gpu.computeHistogram(textureId, 3))
        if (r && g && b) {
            mins = [r[0], g[0], b[0]]
            maxs = [r[1], g[1], b[1]]
        }
    }
    if (!mins || !maxs) return { error: "Auto Levels: no histogram" }
    // Texel 0 = mins, texel 1 = maxs.
    const stats = createCPUImageHandle("autoLevelsStats", 2, 1)
    stats.data.set([...mins, 255, ...maxs, 255])
    const statsGPU = uploadCPUHandleToGPU("autoLevelsStats", stats, gpu)
    if (!statsGPU.isGPU || !statsGPU.textureId) return { error: "Auto Levels: stats upload failed" }
    const remap = gpu.compileAndRunShader(
        REMAP_KERNEL.forPlatform(),
        textureId,
        w, h,
        modeIdx, 0, 0, 0,
        [statsGPU.textureId],
    )
    gpu.releaseTexture(statsGPU.textureId)
    if (!remap || !remap.textureId) return { error: remap?.error || "Auto Levels shader failed" }
    // Per pixel (keepsTiles): a tiling input stays tiling.
    return { textureId: remap.textureId, width: w, height: h, tiles: mixTiles([input]) }
}

export const autoLevelsNode: NodeDefinition<"autoLevels"> = {
    type: "autoLevels",
    displayName: "Auto Levels",
    description: "Stretches the image's tones to use the full range from black to white",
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
        mode: {
            type: "select",
            label: "Mode",
            description: "Luminance: stretch on luma min/max, preserves hue. Per-channel: independent R/G/B remap, can shift hue but maximises per-channel contrast.",
            default: "luminance",
            options: [
                { label: "Luminance", value: "luminance" },
                { label: "Per-channel", value: "perChannel" },
            ],
        },
    },

    getDefaultParams(): AutoLevelsParams {
        return {
            mode: "luminance",
        }
    },

    async execute(
        params: AutoLevelsParams,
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
        const mode = params.mode ?? "luminance"

        const textureId = gpuTextureId(handle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            const r = runAutoLevelsGPU(gpu, { textureId, width: w, height: h, tiles: handle.tiles }, params)
            return "error" in r ? undefined : gpuOpOutputs("autoLevels", r)
        } : null

        return runKernelOrFallback(context, "Auto Levels", kernel, () => {
            let src: Uint8Array | undefined
            if (context.gpu && handle.isGPU && handle.textureId) {
                const readback = context.gpu.readbackTexture(handle.textureId)
                if (readback) src = readback.data
            }
            if (!src && !handle.isGPU) src = handle.data
            if (!src) {
                return [{ portId: "out-image", output: { type: "error", message: "AutoLevels could not access input pixels" } }]
            }

            const out = createCPUImageHandle("autoLevels", w, h)
            const outData = out.data!

            if (mode === "luminance") {
                let lmin = 255, lmax = 0
                for (let i = 0; i < src.length; i += 4) {
                    const luma = src[i] * LUMA_R + src[i + 1] * LUMA_G + src[i + 2] * LUMA_B
                    if (luma < lmin) lmin = luma
                    if (luma > lmax) lmax = luma
                }
                const range = lmax - lmin
                if (range < 1e-3) {
                    // Flat input: mid-gray, no divide by zero.
                    for (let i = 0; i < src.length; i += 4) {
                        outData[i] = 128
                        outData[i + 1] = 128
                        outData[i + 2] = 128
                        outData[i + 3] = src[i + 3]
                    }
                } else {
                    const scale = 255 / range
                    for (let i = 0; i < src.length; i += 4) {
                        outData[i] = Math.max(0, Math.min(255, Math.round((src[i] - lmin) * scale)))
                        outData[i + 1] = Math.max(0, Math.min(255, Math.round((src[i + 1] - lmin) * scale)))
                        outData[i + 2] = Math.max(0, Math.min(255, Math.round((src[i + 2] - lmin) * scale)))
                        outData[i + 3] = src[i + 3]
                    }
                }
            } else {
                let rmin = 255, rmax = 0, gmin = 255, gmax = 0, bmin = 255, bmax = 0
                for (let i = 0; i < src.length; i += 4) {
                    const r = src[i], g = src[i + 1], b = src[i + 2]
                    if (r < rmin) rmin = r
                    if (r > rmax) rmax = r
                    if (g < gmin) gmin = g
                    if (g > gmax) gmax = g
                    if (b < bmin) bmin = b
                    if (b > bmax) bmax = b
                }
                const rrange = Math.max(1, rmax - rmin)
                const grange = Math.max(1, gmax - gmin)
                const brange = Math.max(1, bmax - bmin)
                const rscale = 255 / rrange
                const gscale = 255 / grange
                const bscale = 255 / brange
                for (let i = 0; i < src.length; i += 4) {
                    outData[i] = Math.max(0, Math.min(255, Math.round((src[i] - rmin) * rscale)))
                    outData[i + 1] = Math.max(0, Math.min(255, Math.round((src[i + 1] - gmin) * gscale)))
                    outData[i + 2] = Math.max(0, Math.min(255, Math.round((src[i + 2] - bmin) * bscale)))
                    outData[i + 3] = src[i + 3]
                }
            }

            return [{ portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("autoLevels", out, context.gpu) } }]
        })
    },
}
