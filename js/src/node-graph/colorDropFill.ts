// The one Color Drop fill math, shared by the drag gesture (useColorDropDrag)
// and the headless MCP flood-fill verb so the two cannot drift.

import { computeBottleneckMap, computeFillMask } from "../nodes/_floodFillSeed"

type GPU = NonNullable<(typeof magerie)["gpu"]>

export interface ColorDropFillColor { r: number; g: number; b: number }

/** Every channel is `fill.r * lasso.r`. Caller releases the id. */
export function intersectFillMasks(gpu: GPU, fillMaskId: string, lassoMaskId: string, w: number, h: number): string | null {
    const transparent = gpu.createBlankTexture(w, h, 0, 0, 0, 0)
    if (!transparent) return null
    const out = gpu.blendTexturesMasked(transparent, fillMaskId, lassoMaskId, 0, 1, 0)
    gpu.releaseTexture(transparent)
    return (out && gpu.hasTexture(out)) ? out : null
}

/** snapshot + (color x mask). `alphaLock` and `lassoMaskId` behave as for a
 *  brush stroke. Caller releases the id. */
export function composeColorDropFill(
    gpu: GPU,
    layerSnapshotId: string,
    color: ColorDropFillColor,
    maskId: string,
    w: number,
    h: number,
    alphaLock: boolean,
    lassoMaskId: string | null,
): string | null {
    let effectiveMask = maskId
    let ownedMask: string | null = null
    if (lassoMaskId) {
        const clipped = intersectFillMasks(gpu, maskId, lassoMaskId, w, h)
        if (!clipped) return null
        effectiveMask = clipped
        ownedMask = clipped
    }
    const fillTex = gpu.createBlankTexture(w, h, color.r, color.g, color.b, 1)
    if (!fillTex) {
        if (ownedMask) gpu.releaseTexture(ownedMask)
        return null
    }
    const colored = gpu.blendTexturesMasked(layerSnapshotId, fillTex, effectiveMask, 0, 1, 0)
    gpu.releaseTexture(fillTex)
    if (ownedMask) gpu.releaseTexture(ownedMask)
    if (!colored || !gpu.hasTexture(colored)) return null
    if (!alphaLock) return colored
    // maskMode=1 gives `(colored.rgb, snapshot.a)`, as the brush's alphaLock
    // restore in Canvas.cpp.
    const locked = gpu.blendTexturesMasked(colored, layerSnapshotId, layerSnapshotId, 0, 0, 1)
    gpu.releaseTexture(colored)
    return locked && gpu.hasTexture(locked) ? locked : null
}

export interface HeadlessFloodFillArgs {
    layerTextureId: string
    canvasW: number
    canvasH: number
    /** Canvas pixels; clamped. */
    seedX: number
    seedY: number
    color: ColorDropFillColor
    /** 0-1, default 0.15. */
    threshold: number
    feather?: number
    alphaLock: boolean
    lassoMaskId: string | null
}

/** The gesture's commit sequence. The caller commits the result
 *  (commitColorDropFill) and releases it; null without the GPU kernels. */
export function executeHeadlessFloodFill(gpu: GPU, args: HeadlessFloodFillArgs): string | null {
    const { canvasW, canvasH } = args
    const seedX = Math.max(0, Math.min(canvasW - 1, Math.round(args.seedX)))
    const seedY = Math.max(0, Math.min(canvasH - 1, Math.round(args.seedY)))

    // Blend clone: the source may be unresolved.
    const transparent = gpu.createBlankTexture(canvasW, canvasH, 0, 0, 0, 0)
    if (!transparent) return null
    const snapshotId = gpu.blendTextures(transparent, args.layerTextureId, 0, 1)
    gpu.releaseTexture(transparent)
    if (!snapshotId || !gpu.hasTexture(snapshotId)) return null

    const bottleneckId = computeBottleneckMap(gpu, args.layerTextureId, seedX, seedY)
    if (!bottleneckId) {
        gpu.releaseTexture(snapshotId)
        return null
    }
    const maskId = computeFillMask(gpu, bottleneckId, canvasW, canvasH, args.threshold, args.feather ?? 1 / 256)
    gpu.releaseTexture(bottleneckId)
    if (!maskId) {
        gpu.releaseTexture(snapshotId)
        return null
    }
    const final = composeColorDropFill(gpu, snapshotId, args.color, maskId, canvasW, canvasH, args.alphaLock, args.lassoMaskId)
    gpu.releaseTexture(maskId)
    gpu.releaseTexture(snapshotId)
    return final
}
