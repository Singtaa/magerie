// Deferred brush-picker thumbnails. Resolving every tile synchronously on
// open (a QuickJS dab replay + GPU render per miss) froze the UI, so:
//
//   1. DEFERRED generation: tiles peek the content-addressed cache
//      synchronously (warm entries don't flash); misses stream through a
//      budgeted queue (utils/budgetedTaskQueue) behind the category-letter
//      fallback.
//   2. BAKED data for MAL: `previewThumbnail` PNGs bake as a dark stroke on
//      white (the Omni tile look); the picker draws white silhouettes under
//      `luminanceAsAlpha` + tint, so one RGB invert (gpu.applyInvert) gives
//      the right polarity: one PNG load + one dispatch, not a dab replay.
//      A brush with a non-Plain backdrop (Blender, Glow) is a picture, not a
//      mask: its PNG is used as baked, and draw sites ask brushThumbnailLook.
//
// The baked thumbnail is the MAL as of the last populator run. Brushes edited
// in-session live in the document (node: presets) and always render live.
// Blob extraction, inversion and the texture cache are in libraryBlobTextures
// (the picker asks for "inverted", the Omni tab for "original").

import { getBrushThumbnail, peekBrushThumbnail, brushThumbnailCacheKey, previewBackdropFor } from "./brushAutoPreview"
import { bareBlobId, peekLibraryBlobTexture, getOrCreateLibraryBlobTexture } from "./libraryBlobTextures"
import { getMalSingleton, MAL_PRESET_PREFIX } from "../mal"
import { createBudgetedTaskQueue } from "./budgetedTaskQueue"
import { useBudgetedResource } from "./useBudgetedResource"
import type { BrushPreset } from "../brush-library"
import { markPictureThumbnail } from "../brush"
import type { BrushGPU } from "../brush"

/** Matches the Omni queue's budget: >= 1 thumbnail per tick, yield after. */
const PICKER_THUMB_TICK_BUDGET_MS = 12

/** The baked blob id for a `mal:` preset, or null when the preset isn't
 *  MAL / has no baked thumbnail / MAL isn't installed. */
function bakedBlobIdForPreset(preset: BrushPreset): string | null {
    if (!preset.id.startsWith(MAL_PRESET_PREFIX)) return null
    const registry = getMalSingleton()
    if (!registry) return null
    const node = registry.getNode(preset.id.slice(MAL_PRESET_PREFIX.length))
    if (!node || node.type !== "brush") return null
    return bareBlobId((node.params as { previewThumbnail?: string } | undefined)?.previewThumbnail)
}

/** A picture keeps the baked polarity; a mask is inverted. */
function bakedIsPicture(preset: BrushPreset): boolean {
    return previewBackdropFor(preset.definition) !== "plain"
}

/** Cache-only baked lookup: never extracts or renders. */
function peekBakedThumbnail(preset: BrushPreset): string | null {
    const blobId = bakedBlobIdForPreset(preset)
    if (!blobId) return null
    const picture = bakedIsPicture(preset)
    const tex = peekLibraryBlobTexture(blobId, picture ? "original" : "inverted")
    if (tex && picture) markPictureThumbnail(tex)
    return tex
}

/** In the picker's inverted polarity, or as baked for a picture. Null
 *  without a usable blob (the caller falls back to the live path). */
function resolveBakedThumbnail(preset: BrushPreset): string | null {
    const blobId = bakedBlobIdForPreset(preset)
    if (!blobId) return null
    const registry = getMalSingleton()
    if (!registry) return null
    const picture = bakedIsPicture(preset)
    const tex = getOrCreateLibraryBlobTexture(registry, blobId, picture ? "original" : "inverted")
    if (tex && picture) markPictureThumbnail(tex)
    return tex
}

/**
 * Cache-only; null on a miss (go through the queue). Baked MAL entries win
 * over live ones so a brush resolves the same across sessions. A live
 * `shapeTextureId` never takes the baked path: the bake can't know it.
 */
export function peekPickerBrushThumbnail(
    preset: BrushPreset,
    shapeTextureId?: string,
): string | null {
    const gpu = magerie.gpu
    if (!gpu) return null
    if (!shapeTextureId) {
        const baked = peekBakedThumbnail(preset)
        if (baked) return baked
    }
    return peekBrushThumbnail(gpu as unknown as BrushGPU, preset, shapeTextureId) ?? null
}

/**
 * Synchronous: baked-inverted for MAL, live render otherwise. For one-shot
 * callers (the Action Bar chip resolver, tests); chips use
 * usePickerBrushThumbnail.
 */
export function resolvePickerBrushThumbnail(
    preset: BrushPreset,
    shapeTextureId?: string,
    size?: number,
): string | null {
    const gpu = magerie.gpu
    if (!gpu) return null
    // The baked MAL PNGs are picker-sized. A caller asking for a specific size
    // (the /share cover bake) must get a fresh render at that size, not a
    // 128px baked tile upscaled.
    if (!shapeTextureId && size === undefined) {
        const baked = resolveBakedThumbnail(preset)
        if (baked) return baked
    }
    return getBrushThumbnail(gpu as unknown as BrushGPU, preset, shapeTextureId, size) ?? null
}

// One request per content-address; callbacks fan out to every mounted tile
// waiting on that thumbnail (dropdown tile + active slot, typically).
const pickerThumbQueue = createBudgetedTaskQueue<
    { preset: BrushPreset; shapeTextureId?: string },
    string | null
>(
    ({ preset, shapeTextureId }) => resolvePickerBrushThumbnail(preset, shapeTextureId),
    PICKER_THUMB_TICK_BUDGET_MS,
)

/** Enqueue an async thumbnail resolve. Returns an unsubscribe. */
export function requestPickerBrushThumbnail(
    preset: BrushPreset,
    shapeTextureId: string | undefined,
    onReady: (textureId: string | null) => void,
): () => void {
    // Baked MAL presets dedupe on their blob id: the baked path never reads
    // the content-addressed key, and computing it costs a recursive
    // stableJson over the full definition in QuickJS per chip.
    const bakedId = shapeTextureId ? null : bakedBlobIdForPreset(preset)
    const key = bakedId ? `baked:${bakedId}` : brushThumbnailCacheKey(preset, shapeTextureId)
    return pickerThumbQueue.request(key, { preset, shapeTextureId }, onReady)
}

/**
 * Synchronous on a warm cache, queued on a miss while the caller shows its
 * fallback. `thumbnailVersion` re-runs it (recorded-path hydration, stroke
 * end).
 */
export function usePickerBrushThumbnail(
    preset: BrushPreset | undefined,
    shapeTextureId: string | undefined,
    thumbnailVersion: number | undefined,
): string | null {
    // The warm-sync / reset-on-miss / unsubscribe contract lives in
    // useBudgetedResource.
    return useBudgetedResource(
        () => (preset ? peekPickerBrushThumbnail(preset, shapeTextureId) : null),
        onReady => (preset ? requestPickerBrushThumbnail(preset, shapeTextureId, onReady) : () => {}),
        [preset, shapeTextureId, thumbnailVersion],
    )
}
