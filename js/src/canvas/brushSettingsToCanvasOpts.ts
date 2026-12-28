// JS `BrushSettings` -> native `CanvasStrokeOpts`. Here rather than in
// usePainting so brush previews (`brushAutoPreview`, thumbnail caches) share
// it without the React hook. Also owns the path-keyed texture caches for
// callers that pass a texture path without a resolved id.

import type { BrushSettings } from "../magerie"
import type { CanvasStrokeOpts } from "../magerie"
import { createReadRetry } from "../utils"
import { createTextureLRU } from "./textureLRU"

// An LRU: a hit moves the entry to the recent end, so the file being painted
// can only be evicted after TEXTURE_CACHE_LIMIT other paths resolve, which
// cannot happen mid-stroke (one shape, one grain). Shape and grain get one
// cache each so that guarantee holds for both.
const TEXTURE_CACHE_LIMIT = 32

/** Shapes and grains that loaded after failing (#901). A preview drawn while
 *  one was unread is stale after it, so preview caches key on this. */
let recoveries = 0
const recoveryListeners = new Set<() => void>()

/** Bumped each time a shape or grain that failed to load loads after all. */
export function brushTextureRecoveries(): number {
    return recoveries
}

/** Fires on each recovery. Returns an unsubscribe. */
export function subscribeBrushTextureRecoveries(cb: () => void): () => void {
    recoveryListeners.add(cb)
    return () => { recoveryListeners.delete(cb) }
}

function makeNativeTextureResolver(): (path: string | undefined) => string | undefined {
    // Released synchronously on eviction: only TEXTURE_CACHE_LIMIT other
    // distinct paths can push an entry out, never the stroke in hand.
    const cache = createTextureLRU({ limit: TEXTURE_CACHE_LIMIT })
    // A failed load is never an answer (#901): it is tried again when its
    // wait ends, and by the next stroke or preview after that.
    const retry = createReadRetry()
    /** Paths whose last load failed. */
    const unread = new Set<string>()

    // A relative asset path ("assets/brush-shapes/x.jpg") resolves from the
    // CWD only in a dev run from the repo root. An installed app keeps the
    // assets in its bundle's Resources and a test host runs from the build
    // dir, so probe the MAL loader's ladder (js/src/mal/loader.ts).
    function candidatesFor(path: string): string[] {
        // Drive letter, UNC or leading slash.
        if (/^([a-zA-Z]:[\\/]|[\\/])/.test(path)) return [path]
        const out = [path, `../${path}`, `../../${path}`, `../../../${path}`]
        const bundleDir = typeof magerie !== "undefined" ? magerie.fs?.bundleResourceDir : undefined
        if (bundleDir) {
            const sep = magerie.fs?.separator ?? "/"
            out.push(`${bundleDir}${sep}${path.split("/").join(sep)}`)
        }
        return out
    }

    function load(path: string): string | undefined {
        for (const candidate of candidatesFor(path)) {
            const result = magerie.gpu?.loadImageFromFile(candidate)
            if (result) {
                cache.set(path, result.textureId)
                retry.succeeded(path)
                if (unread.delete(path)) {
                    recoveries++
                    for (const l of recoveryListeners) l()
                }
                return result.textureId
            }
        }
        unread.add(path)
        retry.failed(path, () => { if (!cache.get(path)) load(path) })
        return undefined
    }

    return function resolve(path: string | undefined): string | undefined {
        if (!path) return undefined
        // A hit bumps the LRU; a texture freed under us (e.g. a test reset)
        // reads as a miss and reloads.
        const cached = cache.get(path)
        if (cached) return cached
        if (typeof magerie === "undefined" || !magerie.gpu || !retry.due(path)) return undefined
        return load(path)
    }
}

/** Resolve a brush-shape file path to a native GPU texture id (LRU-cached). */
export const resolveShapeTextureForNative = makeNativeTextureResolver()

/** Resolve a grain/paper file path to a native GPU texture id (LRU-cached).
 *  Twin of {@link resolveShapeTextureForNative} with its own cache. */
export const resolveGrainTextureForNative = makeNativeTextureResolver()

export function brushSettingsToCanvasStrokeOpts(s: BrushSettings): CanvasStrokeOpts {
    const brushShapeTextureId = s.shapeTextureId
        ?? resolveShapeTextureForNative(s.shapeTexturePath)
    return {
        size: s.size,
        opacity: s.opacity ?? 1,
        flow: s.flow ?? 1,
        spacing: s.spacing,
        // The kernel's `contrast = 1 + hardness * 9` curve: 0 keeps a
        // texture's raw shape alpha, 1 gives the procedural circle a crisp
        // edge. 1 on a texture over-thresholds it into blotchy edges (#137).
        hardness: brushShapeTextureId ? 0.0 : 1.0,
        blendMode: s.blendMode as CanvasStrokeOpts["blendMode"],
        cloneOffsetX: s.cloneOffsetX,
        cloneOffsetY: s.cloneOffsetY,
        healSeamless: s.healSeamless,
        renderingMode: s.renderingMode,
        // Only the textured stamp honours these; a circle is symmetric.
        roundness: s.roundness,
        flipX: s.flipX,
        flipY: s.flipY,
        // The Pixel brush's whole-pixel tip (PixelStepper + the round stamp).
        pixelShape: s.pixelShape,
        color: { r: s.color.r, g: s.color.g, b: s.color.b, a: 1.0 },
        alphaLock: s.alphaLock,
        brushShapeTextureId,
        grainTextureId: s.grainTextureId ?? resolveGrainTextureForNative(s.grainTexturePath),
        grainMode: s.grainMode,
        grainDepth: s.grainDepth,
        // grainScale is a 0-1 fraction (Procreate's Grain Scale slider); the
        // kernel wants a native-size multiplier. Procreate's curve, fit from
        // 6B / Bonobo / Gesinski / Nikko: mult = 16 * frac^2.
        grainScale: 16 * Math.pow(Math.max(0, Math.min(1, s.grainScale ?? 0.25)), 2),
        grade: s.grade,
        grainApply: s.grainApply,
        grainDetail: s.grainDetail,
        grainDepthMin: s.grainDepthMin,
        grainMovement: s.grainMovement,
        buildup: s.buildup ?? 0,
        pull: s.pull,
        wetMixBlur: s.wetMixBlur,
        wetBlur: s.wetBlur,
        wetEdges: s.wetEdges,
        burntEdges: s.burntEdges,
        burntEdgesBlendMode: s.burntEdgesBlendMode,
    }
}
