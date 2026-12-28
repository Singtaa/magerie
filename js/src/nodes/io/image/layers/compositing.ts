import type { Layer, CompositingGPU } from "./types"
import { LAYER_BLEND_MODE_MAP } from "./types"

interface ResolvedLayer {
    textureId: string
    opacity: number
    blendMode: number
    clippingMask: boolean
    /** Index into the resolved list (NOT the full stack). -1 if not a clip. */
    clipBaseIdx: number
}

/**
 * Layers [startIdx, endIdx), bottom to top. A clipping layer masks by the
 * layer directly below it in the FULL stack.
 *
 *   1. One emitting layer at opacity 1, not a clip: retain its texture.
 *   2. Otherwise one `gpu.compositeLayers` call.
 *   3. If that returns empty: the per-pass loop.
 *
 * @param layers - The full stack, for clip-base lookup
 * @param getTexture - undefined = transparent
 * @param canvasWidth - Used when no layer has a texture
 * @returns The caller owns it; null when no visible layer in range has one
 */
export function composeLayerRange(
    layers: ReadonlyArray<Layer>,
    startIdx: number,
    endIdx: number,
    getTexture: (layerId: string) => string | undefined,
    gpu: CompositingGPU,
    canvasWidth: number,
    canvasHeight: number,
): string | null {
    const resolvedTextures = new Map<string, string>()
    for (let i = startIdx; i < endIdx; i++) {
        const layer = layers[i]
        const texId = getTexture(layer.id)
        if (texId && gpu.hasTexture(texId)) {
            resolvedTextures.set(layer.id, texId)
        }
    }

    // A clip whose base is not in this list (hidden, no texture, out of range)
    // is skipped.
    const filtered: ResolvedLayer[] = []
    const filteredIdxByLayerId = new Map<string, number>()

    for (let i = startIdx; i < endIdx; i++) {
        const layer = layers[i]
        if (!layer.visible) continue
        const textureId = resolvedTextures.get(layer.id)
        if (!textureId) continue

        let clipBaseIdx = -1
        if (layer.clippingMask) {
            if (i === 0) continue // no layer below in full stack
            const baseLayer = layers[i - 1]
            if (!baseLayer.visible) continue
            const baseTex = getTexture(baseLayer.id)
            if (!baseTex || !gpu.hasTexture(baseTex)) continue
            const baseIdx = filteredIdxByLayerId.get(baseLayer.id)
            if (baseIdx === undefined) continue // base not in filtered set
            clipBaseIdx = baseIdx
        }

        filteredIdxByLayerId.set(layer.id, filtered.length)
        filtered.push({
            textureId,
            opacity: layer.opacity,
            blendMode: LAYER_BLEND_MODE_MAP[layer.blendMode],
            clippingMask: layer.clippingMask,
            clipBaseIdx,
        })
    }

    if (filtered.length === 0) return null

    // A retain is cheaper than even one dispatch.
    if (filtered.length === 1
        && filtered[0].opacity === 1
        && !filtered[0].clippingMask) {
        gpu.retainTexture(filtered[0].textureId)
        return filtered[0].textureId
    }

    // Chunks internally past 16 layers. Empty only on failure: a mock GPU, or
    // a clip group spanning a chunk boundary.
    const result = gpu.compositeLayers(filtered, canvasWidth, canvasHeight)
    if (result) return result

    // Pixel-equivalent to the primitive.
    let accumulator: string | undefined
    for (let i = 0; i < filtered.length; i++) {
        const fl = filtered[i]
        if (fl.clippingMask) {
            const maskTextureId = filtered[fl.clipBaseIdx].textureId
            if (!accumulator) {
                const transparent = gpu.createBlankTexture(canvasWidth, canvasHeight, 0, 0, 0, 0)
                accumulator = gpu.blendTexturesMasked(
                    transparent,
                    fl.textureId,
                    maskTextureId,
                    fl.blendMode,
                    fl.opacity,
                )
                gpu.releaseTexture(transparent)
            } else {
                const prev = accumulator
                accumulator = gpu.blendTexturesMasked(
                    accumulator,
                    fl.textureId,
                    maskTextureId,
                    fl.blendMode,
                    fl.opacity,
                )
                gpu.releaseTexture(prev)
            }
        } else {
            if (!accumulator) {
                if (fl.opacity === 1) {
                    // At opacity 1 + Normal, blending onto transparent is
                    // identity on premul textures.
                    gpu.retainTexture(fl.textureId)
                    accumulator = fl.textureId
                } else {
                    const transparent = gpu.createBlankTexture(canvasWidth, canvasHeight, 0, 0, 0, 0)
                    accumulator = gpu.blendTextures(transparent, fl.textureId, 0, fl.opacity)
                    gpu.releaseTexture(transparent)
                }
            } else {
                const prev = accumulator
                accumulator = gpu.blendTextures(
                    accumulator,
                    fl.textureId,
                    fl.blendMode,
                    fl.opacity,
                )
                gpu.releaseTexture(prev)
            }
        }
    }

    return accumulator ?? null
}

/** The whole stack; transparent when nothing emits. The caller owns the
 *  result. */
export function composeLayers(
    layers: ReadonlyArray<Layer>,
    getTexture: (layerId: string) => string | undefined,
    gpu: CompositingGPU,
    canvasWidth: number,
    canvasHeight: number,
): string {
    const result = composeLayerRange(layers, 0, layers.length, getTexture, gpu, canvasWidth, canvasHeight)
    // Image nodes fill the bottom layer white on first execute, so this means
    // every layer is hidden or has no texture.
    if (result === null) {
        return gpu.createBlankTexture(canvasWidth, canvasHeight, 0, 0, 0, 0)
    }
    return result
}
