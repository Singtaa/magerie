// Library blob -> cached GPU texture, the one seam for the Library panel
// and the brush picker.
//
// "inverted" RGB-inverts on load: baked brush thumbnails are a DARK stroke on
// opaque WHITE (bake-mal-thumbnails.ts), while picker chips render white
// strokes under luminanceAsAlpha + tint. THE POLARITY INVARIANT LIVES HERE;
// brush-picker-thumbs.test.tsx pins it.
//
// Cache: app lifetime, validated with gpu.hasTexture on every read so a pool
// reset re-resolves. "inverted" with the original cached derives GPU to GPU
// and keeps both (both surfaces show them); a COLD "inverted" request does not
// cache the original, so a picker-only session holds one texture per brush.

import { parseAssetRefString } from "../assets"
import type { LibraryRegistry } from "../library"

export type LibraryBlobTextureVariant = "original" | "inverted"

/** key: `${variant}:${blobId}` */
const textureCache = new Map<string, string>()

function cacheKey(variant: LibraryBlobTextureVariant, blobId: string): string {
    return `${variant}:${blobId}`
}

/** Library docs store both `assets/<id>` (legacy) and bare ids. */
export function bareBlobId(ref: string | undefined): string | null {
    if (!ref) return null
    const parsed = parseAssetRefString(ref)
    if (parsed?.kind === "embedded") return parsed.id
    if (parsed?.kind === "mal") return parsed.id
    return null
}

/** Cache only: never extracts or renders. */
export function peekLibraryBlobTexture(blobId: string, variant: LibraryBlobTextureVariant): string | null {
    const gpu = magerie.gpu
    if (!gpu) return null
    const key = cacheKey(variant, blobId)
    const cached = textureCache.get(key)
    if (cached) {
        if (gpu.hasTexture(cached)) return cached
        textureCache.delete(key)
    }
    return null
}

/** Null when the GPU is down or the extract, load or invert fails. */
export function getOrCreateLibraryBlobTexture(
    registry: LibraryRegistry,
    blobId: string,
    variant: LibraryBlobTextureVariant,
): string | null {
    const gpu = magerie.gpu
    if (!gpu) return null
    const cached = peekLibraryBlobTexture(blobId, variant)
    if (cached) return cached

    // A cached original, else extract + load, owned by this call.
    let sourceId: string
    let ownsSource: boolean
    const cachedOriginal = variant === "inverted" ? peekLibraryBlobTexture(blobId, "original") : null
    if (cachedOriginal) {
        sourceId = cachedOriginal
        ownsSource = false
    } else {
        const path = registry.extractBlobToTemp(blobId)
        if (!path) return null
        const loaded = gpu.loadImageFromFile(path)
        if (!loaded) return null
        sourceId = loaded.textureId
        ownsSource = true
    }

    if (variant === "original") {
        textureCache.set(cacheKey(variant, blobId), sourceId)
        return sourceId
    }
    // applyInvert returns "" on failure. Release only an intermediate this
    // call loaded: Omni tiles are bound to a cached original.
    const inverted = gpu.applyInvert(sourceId, 0)
    if (ownsSource) gpu.releaseTexture(sourceId)
    if (!inverted) return null
    textureCache.set(cacheKey(variant, blobId), inverted)
    return inverted
}

/** For tests and GPU context resets only: the cache persists by design. */
export function clearLibraryBlobTextureCache(): void {
    for (const texId of textureCache.values()) {
        try { magerie.gpu?.releaseTexture(texId) } catch { /* already released */ }
    }
    textureCache.clear()
}
