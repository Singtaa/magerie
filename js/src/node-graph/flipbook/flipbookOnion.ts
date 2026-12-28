// Flipbook onion-skin ghosts: the frame's stroke SILHOUETTE in the onion tint
// (red = previous, green = next). `blitTextureMasked(dest, solidTint,
// mask=frameLayer)` premultiplies the tint by the frame's alpha: a true
// colorize for any stroke colour (multiply leaves dark strokes dark). No new
// kernel, so no HLSL twin needed.
//
// Strokes paint IN PLACE, so a layer's texture id is stable across commits;
// the dirty signal is the id PAIRED with the per-layer content revision
// (canvas.contentRevisionForTexture), bumped by every pixel-mutating funnel.
// Missing or -1 means assume dirty. Ghosts regenerate lazily on render, so
// only on flip / stroke end, never per stroke move.
//
// Memory: one ghost per (frame, direction), LRU-capped; two tint solids per
// canvas size.

import { getFlipbookFrame } from "../../canvas"

export type OnionDirection = "prev" | "next"

/** Classic onion convention: previous = red, next = green. */
const TINTS: Record<OnionDirection, { r: number; g: number; b: number }> = {
    prev: { r: 1.0, g: 0.23, b: 0.19 },
    next: { r: 0.2, g: 0.78, b: 0.35 },
}

/** Ghost textures kept alive across renders (≈4 MB each at 1024²). */
const GHOST_CAP = 48

interface GhostEntry {
    sourceTexId: string
    /** Layer content revision at generation time; -1 = binding absent
     *  (never cache-hit against it — "assume dirty"). */
    sourceRev: number
    ghostTexId: string
}

const ghosts = new Map<string, GhostEntry>()
const tintSolids = new Map<string, string>()

function getTintSolid(w: number, h: number, dir: OnionDirection): string | null {
    const gpu = magerie.gpu
    if (!gpu) return null
    const key = `${w}x${h}:${dir}`
    const cached = tintSolids.get(key)
    if (cached && gpu.hasTexture(cached)) return cached
    if (cached) tintSolids.delete(key)
    const t = TINTS[dir]
    const tex = gpu.createBlankTexture(w, h, t.r, t.g, t.b, 1)
    if (!tex) return null
    tintSolids.set(key, tex)
    // Frame sizes are per-node constants, so this stays tiny; cap anyway.
    while (tintSolids.size > 8) {
        const oldest = tintSolids.keys().next().value
        if (oldest === undefined) break
        const old = tintSolids.get(oldest)
        if (old && gpu.hasTexture(old)) gpu.releaseTexture(old)
        tintSolids.delete(oldest)
    }
    return tex
}

/**
 * Regenerated iff the frame's layer changed since the last call. Null without
 * a live session or GPU. CACHE-OWNED: do not release.
 */
export function getOnionGhostTexture(nodeId: string, frameId: string, dir: OnionDirection): string | null {
    const gpu = magerie.gpu
    if (!gpu || typeof magerie === "undefined" || !magerie.canvas) return null
    const entry = getFlipbookFrame(nodeId, frameId)
    if (!entry) return null
    const src = entry.session.layerTextureId(entry.layerId)
    if (!src || !gpu.hasTexture(src)) return null

    // The id alone is NOT a dirty signal (in-place strokes keep it stable);
    // pair it with the live content revision. rev < 0 = assume dirty.
    const revFn = magerie.canvas.contentRevisionForTexture
    const rev = typeof revFn === "function" ? revFn.call(magerie.canvas, src) : -1

    const key = `${nodeId}:${frameId}:${dir}`
    const cached = ghosts.get(key)
    if (cached && cached.sourceTexId === src && rev >= 0 && cached.sourceRev === rev
        && gpu.hasTexture(cached.ghostTexId)) {
        ghosts.delete(key)
        ghosts.set(key, cached)
        return cached.ghostTexId
    }
    if (cached) {
        if (gpu.hasTexture(cached.ghostTexId)) gpu.releaseTexture(cached.ghostTexId)
        ghosts.delete(key)
    }

    const handle = magerie.canvas.get(entry.session.canvasId)
    if (!handle) return null
    const w = handle.width
    const h = handle.height
    const tint = getTintSolid(w, h, dir)
    if (!tint) return null
    const ghost = gpu.createBlankTexture(w, h, 0, 0, 0, 0)
    if (!ghost) return null
    gpu.blitTextureMasked(ghost, tint, src, 0, 0, 0, 0, w, h, 0, 1.0)

    ghosts.set(key, { sourceTexId: src, sourceRev: rev, ghostTexId: ghost })
    while (ghosts.size > GHOST_CAP) {
        const oldestKey = ghosts.keys().next().value
        if (oldestKey === undefined) break
        const oldest = ghosts.get(oldestKey)
        if (oldest && gpu.hasTexture(oldest.ghostTexId)) gpu.releaseTexture(oldest.ghostTexId)
        ghosts.delete(oldestKey)
    }
    return ghost
}

/** Peak opacity at distance 1, halving per step outward. */
export function onionGhostOpacity(peak: number, distance: number): number {
    return Math.max(0, Math.min(1, peak)) * Math.pow(0.5, Math.max(1, distance) - 1)
}

/**
 * The revision check catches every canvas-funnel mutation; paths that bypass
 * the funnels (the CPU-fallback hydration blit writes raw via gpu.blitTexture,
 * no rev bump) need this drop, or the ghost stays stale (frame 1, restored
 * from disk, never showed).
 */
export function invalidateOnionGhosts(nodeId: string, frameId?: string): void {
    const gpu = magerie.gpu
    const prefix = frameId !== undefined ? `${nodeId}:${frameId}:` : `${nodeId}:`
    for (const [key, entry] of [...ghosts]) {
        if (!key.startsWith(prefix)) continue
        if (gpu?.hasTexture(entry.ghostTexId)) gpu.releaseTexture(entry.ghostTexId)
        ghosts.delete(key)
    }
}

/** Doc switch / NodeGraph remount: the previous world's textures are gone;
 *  release every cached ghost so nothing dangles or collides with recycled
 *  texture ids. */
export function invalidateAllOnionGhosts(): void {
    const gpu = magerie.gpu
    for (const entry of ghosts.values()) {
        if (gpu?.hasTexture(entry.ghostTexId)) gpu.releaseTexture(entry.ghostTexId)
    }
    ghosts.clear()
    for (const tex of tintSolids.values()) {
        if (gpu?.hasTexture(tex)) gpu.releaseTexture(tex)
    }
    tintSolids.clear()
}
