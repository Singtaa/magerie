// Stamps an input image N times around a circle (rivets, gems, filigree, rope
// borders), with separate radial / tangential / rotation / scale / luminance
// jitter, even | golden-angle | random distribution, arcs, drop probability
// and height-native max / add blending.
//
// GPU-first: JS builds N transforms (trig + RNG, no per-pixel JS) for the
// gpu.applyScatter instance compositor (blendMode over / max / add; Count
// stops at 256). CPU fallback for mocked-gpu tests.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { SplatterCircularParams } from "../../../node-types"
import { toByteColor } from "../../colorUtils"
import { hexToRgba, mulberry32 } from "../../../utils"
import { createGPUImageHandle, createCPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { computeSplatterPlacements, extractContour, placeAlongContour, flattenSplatterInstances, SPLATTER_BLEND_INDEX } from "./core"
import type { IsoContour } from "./core"
import type { ImageHandle } from "../../../pipeline"
import type { ScatterPlacement } from "../scatter"
import { defineFilterKernel, KERNEL_LUMA_PRELUDE } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { drawSize } from "../../_drawSize"

// Alpha from luma, so a white-on-BLACK mask (Transparent BG off) composites
// as a shape, not an opaque quad. RGB stays straight.
export const LUMA_TO_ALPHA_KERNEL = defineFilterKernel({
    name: "splatterLumaToAlpha",
    prelude: KERNEL_LUMA_PRELUDE,
    body: `
    float4 s = READ_INPUT(gid);
    WRITE_OUTPUT(float4(s.rgb, luma(s.rgb)));`,
})
// Stamp Alpha `auto` decided on the GPU (#1309): input 3 is
// computeHistogramRange(stamp, 2), whose texel 0 holds the lowest alpha in the
// stamp as bin / 255. A fully opaque stamp (no alpha below 252, the CPU
// verdict's rule) is keyed off its luma as LUMA_TO_ALPHA_KERNEL keys it; any
// other stamp passes through with its own alpha. No readback, so a drag of the
// stamp's chain never waits on the GPU for the verdict.
const AUTO_STAMP_ALPHA_KERNEL = defineFilterKernel({
    name: "splatterAutoStampAlpha",
    prelude: KERNEL_LUMA_PRELUDE,
    extraInputs: 1,
    body: `
    float4 s = READ_INPUT(gid);
    float lowest = READ_INPUT_N(3, uint2(0u, 0u)).r * 255.0;
    WRITE_OUTPUT(lowest >= 251.5 ? float4(s.rgb, luma(s.rgb)) : s);`,
})
// Remap + downsample the signed-px distance field so 0.5 = the d=isoOffset
// contour: a normalized band survives the 16F->8bit readback, a raw px value
// cannot. params.x = isoOffset (px), params.y = span (px, the 0.5-transition
// half-width).
const ISO_RES = 512
const ISO_SPAN = 8
export const DISTANCE_ISO_REMAP_KERNEL = defineFilterKernel({
    name: "splatterDistanceIsoRemap",
    body: `
    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);
    float d = SAMPLE_INPUT(uv).r;
    float norm = clamp((d - params.x) / (2.0 * params.y) + 0.5, 0.0, 1.0);
    WRITE_OUTPUT(float4(norm, norm, norm, 1.0));`,
})
export const splatterCircularNode: NodeDefinition<"splatterCircular"> = {
    type: "splatterCircular",
    // Type id stays "splatterCircular" for saved-doc compat.
    displayName: "Circular Splatter",
    searchAliases: ["splatter circular", "ring", "radial splatter"],
    description: "Stamps an image many times around a circle, with random jitter",
    category: "GENERATORS",
    // Not a follower: its image inputs are stamps, not the picture it makes.
    capabilities: { followsInput: false },

    ports: {
        inputs: [
            { id: "in-image", name: "Stamp", type: "image" },
            // Up to 3 extra stamps, chosen per instance (cycle | random).
            { id: "in-image-2", name: "Stamp 2", type: "image" },
            { id: "in-image-3", name: "Stamp 3", type: "image" },
            { id: "in-image-4", name: "Stamp 4", type: "image" },
            // An analytic signed-distance field (e.g. SDF Shape out-distance): place
            // along its d=isoOffset contour instead of a circle.
            { id: "in-distance", name: "Distance", type: "image" },
            { id: "in-param-count", formerIds: ["in-count"], name: "Count", type: "number", alignWithParam: "count" },
            { id: "in-param-radius", formerIds: ["in-radius"], name: "Radius", type: "number", alignWithParam: "radius" },
            { id: "in-param-startAngle", formerIds: ["in-angle"], name: "Start", type: "number", alignWithParam: "startAngle" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    // count / radius / startAngle anchor aligned input ports, which need a live
    // row (parameterGroups rules in nodes/types.ts); the rest folds.
    parameters: {
        count: { type: "slider", label: "Count", description: "Number of stamps around the circle (before drop).", default: 24, min: 1, max: 256, step: 1 },
        radius: { type: "slider", label: "Radius", description: "Ring radius, fraction of half the min dimension (circle mode).", default: 0.72, min: 0, max: 1.2, step: 0.01 },
        startAngle: { type: "slider", label: "Start Angle", description: "Angle of the first stamp (deg).", default: 0, min: 0, max: 360, step: 1 },
        // Animatable params keep a live row above the first collapsed group.
        phaseOffset: { type: "slider", label: "Phase", description: "Rotate the whole pattern (deg).", default: 0, min: 0, max: 360, step: 1, animatable: true },
        seed: { type: "slider", label: "Seed", description: "Rolls a different jitter and drop. Same seed, same ring.", default: 42, min: 0, max: 9999, step: 1 },

        distribution: {
            type: "select", label: "Distribution", description: "How stamps space around the ring.", default: "even", group: "Placement",
            options: [{ value: "even", label: "Even" }, { value: "golden-angle", label: "Golden Angle" }, { value: "random", label: "Random" }],
        },
        angleSpread: { type: "slider", label: "Spread", description: "Arc span in degrees (360 = full circle).", default: 360, min: 0, max: 360, step: 1, group: "Placement" },
        rotationMode: {
            type: "select", label: "Rotation", description: "How each stamp is oriented.", default: "follow-tangent", group: "Placement",
            options: [{ value: "follow-tangent", label: "Follow Circle" }, { value: "fixed", label: "Fixed" }, { value: "random", label: "Random" }],
        },
        offsetX: { type: "slider", label: "Center X", description: "Move the ring off-center, fraction of canvas (circle mode).", default: 0, min: -0.5, max: 0.5, step: 0.01, rowWith: "offsetY", group: "Placement" },
        offsetY: { type: "slider", label: "Center Y", description: "Move the ring off-center, fraction of canvas (circle mode).", default: 0, min: -0.5, max: 0.5, step: 0.01, rowWith: "offsetX", group: "Placement" },
        isoOffset: { type: "slider", label: "Iso Offset", description: "Iso-line mode (in-distance connected): signed px offset from the silhouette. + = inside, 0 = on, - = outside.", default: 0, min: -128, max: 128, step: 1, group: "Placement" },

        radialJitter: { type: "slider", label: "Radial Jitter", description: "Random in/out offset, fraction of radius.", default: 0, min: 0, max: 1, step: 0.01, group: "Jitter" },
        tangentialJitter: { type: "slider", label: "Tangential Jitter", description: "Random along-ring offset, fraction of the inter-stamp gap.", default: 0, min: 0, max: 1, step: 0.01, group: "Jitter" },
        rotationJitter: { type: "slider", label: "Rotation Jitter", description: "Random rotation added per stamp (deg).", default: 0, min: 0, max: 180, step: 1, group: "Jitter" },
        scaleJitter: { type: "slider", label: "Scale Jitter", description: "Random size variance, fraction of scale.", default: 0, min: 0, max: 1, step: 0.01, group: "Jitter" },
        aspectJitter: { type: "slider", label: "Aspect Jitter", description: "Random squash/stretch per stamp (area-preserving).", default: 0, min: 0, max: 1, step: 0.01, group: "Jitter" },
        tintJitter: { type: "slider", label: "Tint Jitter", description: "Random hue tint per stamp (0 = no tint).", default: 0, min: 0, max: 1, step: 0.01, group: "Jitter" },
        luminanceJitter: { type: "slider", label: "Luminance Jitter", description: "Random per-stamp dimming (via opacity).", default: 0, min: 0, max: 1, step: 0.01, group: "Jitter" },
        dropProbability: { type: "slider", label: "Drop", description: "Probability a stamp is skipped.", default: 0, min: 0, max: 1, step: 0.01, group: "Jitter" },

        // Scale sits in Stamps, so the node fits the default window with Seed
        // (and its input) up top.
        stampScale: { type: "slider", label: "Scale", description: "Uniform stamp scale.", default: 1, min: 0.05, max: 4, step: 0.05, group: "Stamps" },
        stampSelection: {
            type: "select", label: "Stamp Pick", description: "With multiple stamps wired, how each instance chooses one.", default: "cycle", group: "Stamps",
            options: [{ value: "cycle", label: "Cycle" }, { value: "random", label: "Random" }],
        },
        stampAlpha: {
            type: "select", label: "Stamp Alpha", description: "auto = use the stamp's alpha if it has transparency, else key off luma (opaque mask); luma / alpha force it. Colored stamps want a transparent background.", default: "auto", group: "Stamps",
            options: [{ value: "auto", label: "Auto" }, { value: "luma", label: "Luma" }, { value: "alpha", label: "Alpha" }],
        },

        blendMode: {
            type: "select", label: "Blend", description: "over (color) | max (height stamps) | add.", default: "over", group: "Output",
            options: [{ value: "over", label: "Over" }, { value: "max", label: "Max" }, { value: "add", label: "Add" }],
        },
        bgColor: { type: "color", label: "BG", description: "Background fill.", default: "#00000000", allowNone: true, group: "Output" },
        width: { type: "stepped", label: "W", description: "Output width (Auto = document).", default: null, steps: [null, 256, 512, 1024, 2048], min: 1, max: 8192, rowWith: "height", group: "Output" },
        height: { type: "stepped", label: "H", description: "Output height (Auto = document).", default: null, steps: [null, 256, 512, 1024, 2048], min: 1, max: 8192, rowWith: "width", group: "Output" },
    },

    parameterGroups: {
        Placement: { collapsed: true },
        Jitter: { collapsed: true },
        Stamps: { collapsed: true },
        Output: { collapsed: true },
    },

    getDefaultParams(): SplatterCircularParams {
        return {
            count: 24, radius: 0.72, isoOffset: 0, radialJitter: 0, tangentialJitter: 0,
            startAngle: 0, angleSpread: 360, phaseOffset: 0,
            distribution: "even", rotationMode: "follow-tangent", rotationJitter: 0,
            stampScale: 1, scaleJitter: 0, aspectJitter: 0, tintJitter: 0, offsetX: 0, offsetY: 0, luminanceJitter: 0, dropProbability: 0,
            stampSelection: "cycle", blendMode: "over", stampAlpha: "auto", seed: 42, bgColor: "#00000000", width: null, height: null,
        }
    },

    async execute(params: SplatterCircularParams, context: ExecutionContext): Promise<PortOutput[]> {
        if (context.isCancelled()) return [{ portId: "out-image", output: { type: "empty" } }]

        const { width: outW, height: outH } = drawSize(params, context)
        const bg = hexToRgba(params.bgColor ?? "#00000000")
        const bg8 = toByteColor(bg)
        const blendMode = SPLATTER_BLEND_INDEX[params.blendMode ?? "over"] ?? 0

        // A wire into Count, Radius or Start (in-param-<key>, a Time-driven
        // ring) is in the params already (the native merge).

        const stampInput = context.getInput("in-image")
        const stampHandle = stampInput && stampInput.type === "image" ? stampInput.handle : undefined
        const stampW = stampHandle?.width ?? 0
        const stampH = stampHandle?.height ?? 0

        const emitBg = (): PortOutput[] => {
            // One native blank fill instead of a QuickJS fill + upload. Premultiplied to
            // match uploading the straight-RGBA CPU buffer.
            if (context.gpu?.createBlankTexture) {
                const bgA = bg.a
                const bgId = context.gpu.createBlankTexture(outW, outH, bg.r * bgA, bg.g * bgA, bg.b * bgA, bgA)
                if (bgId && bgId.length > 0) {
                    return [{ portId: "out-image", output: { type: "image", handle: createGPUImageHandle("splatter", bgId, outW, outH) } }]
                }
            }
            const h = createCPUImageHandle("splatter", outW, outH)
            const d = h.data!
            for (let i = 0; i < d.length; i += 4) { d[i] = bg8.r; d[i + 1] = bg8.g; d[i + 2] = bg8.b; d[i + 3] = bg8.a }
            return [{ portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("splatter", h, context.gpu) } }]
        }

        if (!stampHandle || stampW === 0 || stampH === 0) return emitBg()

        const seed = params.seed ?? 42

        // Iso-line mode when a distance field is connected: remap + downsample,
        // read back, walk the contour. Circle mode if unconnected or no readback.
        // The contour is kept per distance texture and Iso Offset (#1309): a new
        // upstream render mints a new texture id, so a drag of anything else
        // (the stamp's chain, this node's own placement) reads nothing back.
        let placements = undefined as ReturnType<typeof computeSplatterPlacements> | undefined
        const distInput = context.getInput("in-distance")
        const distHandle = distInput?.type === "image" ? distInput.handle : undefined
        if (distHandle?.isGPU && distHandle.textureId && context.gpu?.compileAndRunShader && context.gpu.readbackTexture) {
            const isoOffset = params.isoOffset ?? 0
            const key = `${distHandle.textureId}|${isoOffset}`
            const kept = context.getState<IsoContour & { key: string }>("isoContour")
            let iso: IsoContour | undefined = kept?.key === key ? kept : undefined
            if (!iso) {
                const remap = context.gpu.compileAndRunShader(
                    DISTANCE_ISO_REMAP_KERNEL.forPlatform(),
                    distHandle.textureId, ISO_RES, ISO_RES,
                    isoOffset, ISO_SPAN, 0, 0,
                )
                if (remap?.textureId) {
                    const rb = context.gpu.readbackTexture(remap.textureId)
                    context.gpu.releaseTexture(remap.textureId)
                    if (rb) {
                        iso = { points: extractContour({ data: rb.data, w: rb.width, h: rb.height }), w: rb.width, h: rb.height }
                        context.setState("isoContour", { ...iso, key })
                    }
                }
            }
            if (iso) placements = placeAlongContour(params, iso, outW, outH)
        }
        if (!placements) placements = computeSplatterPlacements(params, outW, outH)
        if (placements.length === 0) return emitBg()

        // `auto` keys alpha off luma only for a FULLY OPAQUE stamp (a white-on-black
        // mask, else an opaque quad); a stamp with any transparency keeps its alpha,
        // so a coloured gem on a transparent bg is not dimmed by its own luminance.
        const alphaMode = params.stampAlpha ?? "auto"
        const resolveUseLuma = (h: ImageHandle): boolean => {
            if (alphaMode === "luma") return true
            if (alphaMode === "alpha") return false
            // Keyed by texture id: a new upstream render mints a new id, never stale.
            const cacheKey = h.isGPU ? h.textureId : h.id
            const cache = context.getState<Record<string, boolean>>("lumaVerdicts") ?? {}
            if (cacheKey && cacheKey in cache) return cache[cacheKey]
            const scanOpaque = (d: Uint8Array | Uint8ClampedArray): boolean => {
                for (let i = 3; i < d.length; i += 4) {
                    if (d[i] < 252) return false
                }
                return true
            }
            // GPU stamp: native alpha histogram (channel 4 puts transparent pixels in
            // bin 0); only 256 bins cross back.
            const stampTex = gpuTextureId(h)
            const verdict = !h.isGPU ? scanOpaque(h.data) : runKernelOrFallback<boolean | undefined>(
                context, "Circular Splatter",
                stampTex ? gpu => {
                    if (!gpu.computeHistogram) return undefined
                    const bins = gpu.computeHistogram(stampTex, 4)
                    if (!bins || bins.length !== 256) return undefined
                    for (let i = 0; i < 252; i++) {
                        if (bins[i] > 0) return false
                    }
                    return true
                } : null,
                () => {
                    const d = stampTex && context.gpu ? context.gpu.readbackTexture(stampTex)?.data : undefined
                    return d ? scanOpaque(d) : undefined
                },
            )
            if (verdict === undefined) return false
            if (cacheKey) {
                const keys = Object.keys(cache)
                if (keys.length >= 8) delete cache[keys[0]]
                cache[cacheKey] = verdict
                context.setState("lumaVerdicts", cache)
            }
            return verdict
        }

        // Up to 4 GPU stamps; each instance picks one (cycle | random).
        const gpuStamps = ["in-image", "in-image-2", "in-image-3", "in-image-4"]
            .map(id => context.getInput(id))
            .filter((inp): inp is { type: "image"; handle: ImageHandle } => inp?.type === "image")
            .map(inp => inp.handle)
            .filter(h => h.isGPU && !!h.textureId)

        // applyScatter per stamp, composited if several.
        const kernel = gpuStamps.length > 0 ? (gpu: GPUContext): PortOutput[] | undefined => {
            if (!gpu.applyScatter) return undefined
            const bgArr: [number, number, number, number] = [bg.r, bg.g, bg.b, bg.a]
            const renderStamp = (h: ImageHandle, subset: ScatterPlacement[], bgc: [number, number, number, number]): string | null => {
                if (subset.length === 0 || !h.isGPU || !h.textureId) return null
                let texId = h.textureId
                let derived: string | undefined
                // Auto on the GPU: the verdict never crosses to the CPU.
                const rangeId = alphaMode === "auto" ? gpu.computeHistogramRange?.(h.textureId, 2) : undefined
                if (rangeId) {
                    const la = gpu.compileAndRunShader(
                        AUTO_STAMP_ALPHA_KERNEL.forPlatform(),
                        h.textureId, h.width, h.height, 0, 0, 0, 0, [rangeId],
                    )
                    gpu.releaseTexture(rangeId)
                    if (la?.textureId) { texId = la.textureId; derived = la.textureId }
                // Luma-key an opaque mask so it is not an opaque quad.
                } else if (resolveUseLuma(h) && gpu.compileAndRunShader) {
                    const la = gpu.compileAndRunShader(
                        LUMA_TO_ALPHA_KERNEL.forPlatform(),
                        h.textureId, h.width, h.height, 0, 0, 0, 0,
                    )
                    if (la?.textureId) { texId = la.textureId; derived = la.textureId }
                }
                const res = gpu.applyScatter(texId, outW, outH, flattenSplatterInstances(subset, seed), bgc[0], bgc[1], bgc[2], bgc[3], blendMode)
                if (derived) gpu.releaseTexture(derived)
                if (!res) return null
                if (res.idId) gpu.releaseTexture(res.idId)
                return res.imageId
            }

            let outId: string | null
            if (gpuStamps.length === 1) {
                outId = renderStamp(gpuStamps[0], placements, bgArr)
            } else {
                const sel = params.stampSelection ?? "cycle"
                const selRand = mulberry32(seed ^ 0x5713)
                const stampOf = placements.map(p => sel === "random" ? Math.min(gpuStamps.length - 1, Math.floor(selRand() * gpuStamps.length)) : (p.idx % gpuStamps.length))
                // over -> normal(0), max -> lighten(12), add -> add(4).
                const compositeMode = blendMode === 1 ? 12 : blendMode === 2 ? 4 : 0
                outId = null
                for (let si = 0; si < gpuStamps.length; si++) {
                    const subset = placements.filter((_, k) => stampOf[k] === si)
                    const layer = renderStamp(gpuStamps[si], subset, si === 0 ? bgArr : [0, 0, 0, 0])
                    if (!layer) continue
                    if (outId === null) { outId = layer; continue }
                    const merged = gpu.blendTextures(outId, layer, compositeMode, 1.0)
                    gpu.releaseTexture(outId); gpu.releaseTexture(layer)
                    outId = merged ?? null
                }
            }
            if (outId) return [{ portId: "out-image", output: { type: "image", handle: createGPUImageHandle("splatter", outId, outW, outH) } }]
            return undefined
        } : null

        return runKernelOrFallback(context, "Circular Splatter", kernel, () => {
            // CPU fallback (mocked gpu / non-GPU stamp); mirrors the kernel + blendMode.
            let stampData: Uint8Array | Uint8ClampedArray | undefined = stampHandle.isGPU ? undefined : stampHandle.data
            if (!stampData && context.gpu && stampHandle.isGPU && stampHandle.textureId) {
                stampData = context.gpu.readbackTexture(stampHandle.textureId)?.data
            }
            if (!stampData) return emitBg()
            const useLuma = resolveUseLuma(stampHandle)   // single (primary) stamp

            const outHandle = createCPUImageHandle("splatter", outW, outH)
            const out = outHandle.data!
            for (let i = 0; i < out.length; i += 4) { out[i] = bg8.r; out[i + 1] = bg8.g; out[i + 2] = bg8.b; out[i + 3] = bg8.a }

            for (let p = 0; p < placements.length; p++) {
                if ((p & 15) === 0 && context.isCancelled()) return [{ portId: "out-image", output: { type: "empty" } }]
                const { cx, cy, scale, rotation, opacity } = placements[p]
                const halfW = (stampW * scale) / 2, halfH = (stampH * scale) / 2
                const cosAbs = Math.abs(Math.cos(rotation)), sinAbs = Math.abs(Math.sin(rotation))
                const bbHalfW = halfW * cosAbs + halfH * sinAbs, bbHalfH = halfW * sinAbs + halfH * cosAbs
                const xMin = Math.max(0, Math.floor(cx - bbHalfW)), xMax = Math.min(outW - 1, Math.ceil(cx + bbHalfW))
                const yMin = Math.max(0, Math.floor(cy - bbHalfH)), yMax = Math.min(outH - 1, Math.ceil(cy + bbHalfH))
                const cosR = Math.cos(-rotation), sinR = Math.sin(-rotation), invScale = 1 / scale
                const stampHalfW = stampW / 2, stampHalfH = stampH / 2

                for (let oy = yMin; oy <= yMax; oy++) {
                    for (let ox = xMin; ox <= xMax; ox++) {
                        const dx = ox - cx, dy = oy - cy
                        const sx = (dx * cosR - dy * sinR) * invScale + stampHalfW
                        const sy = (dx * sinR + dy * cosR) * invScale + stampHalfH
                        const ix = Math.floor(sx), iy = Math.floor(sy)
                        if (ix < 0 || ix >= stampW || iy < 0 || iy >= stampH) continue
                        const si = (iy * stampW + ix) * 4
                        const sr = stampData[si], sg = stampData[si + 1], sb = stampData[si + 2], sa = stampData[si + 3]
                        const srcAraw = useLuma ? (0.299 * sr + 0.587 * sg + 0.114 * sb) / 255 : sa / 255
                        if (srcAraw <= 0) continue
                        const oi = (oy * outW + ox) * 4

                        if (blendMode === 0) {
                            const srcA = srcAraw * opacity
                            if (srcA <= 0) continue
                            const dstA = out[oi + 3] / 255
                            const outA = srcA + dstA * (1 - srcA)
                            if (outA > 0) {
                                const inv = 1 / outA
                                out[oi] = Math.round((sr * srcA + out[oi] * dstA * (1 - srcA)) * inv)
                                out[oi + 1] = Math.round((sg * srcA + out[oi + 1] * dstA * (1 - srcA)) * inv)
                                out[oi + 2] = Math.round((sb * srcA + out[oi + 2] * dstA * (1 - srcA)) * inv)
                                out[oi + 3] = Math.round(outA * 255)
                            }
                        } else {
                            const cov = Math.round(srcAraw * opacity * 255)
                            const vr = Math.round(sr * opacity), vg = Math.round(sg * opacity), vb = Math.round(sb * opacity)
                            if (blendMode === 1) {
                                out[oi] = Math.max(out[oi], vr); out[oi + 1] = Math.max(out[oi + 1], vg)
                                out[oi + 2] = Math.max(out[oi + 2], vb)
                                // Coverage UNION: max under-counts overlapping AA edges.
                                out[oi + 3] = Math.round(cov + out[oi + 3] * (1 - cov / 255))
                            } else {
                                out[oi] = Math.min(255, out[oi] + vr); out[oi + 1] = Math.min(255, out[oi + 1] + vg)
                                out[oi + 2] = Math.min(255, out[oi + 2] + vb); out[oi + 3] = Math.min(255, out[oi + 3] + cov)
                            }
                        }
                    }
                }
            }
            return [{ portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("splatter", outHandle, context.gpu) } }]
        })
    },
}
