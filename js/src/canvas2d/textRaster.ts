// Text rasters for canvas2d (#422 P2, #120): WHITE with padding 0, so one
// texture is both the alpha mask and the line's extent (width = ceil(line
// width)).
//
// MODULE-LEVEL because Renderer2D builds a fresh context every frame: a
// per-context cache would re-rasterise every string every frame of playback.
// LRU by count and bytes; an evicted texture is released on the GPU context
// that made it.

import type { GPUContext } from "../pipeline"
import type { TextRaster, FontSpec } from "./types"

interface CacheEntry extends TextRaster {
    bytes: number
    gpu: GPUContext
}

interface FontMetricsEntry {
    ascent: number
    descent: number
    capHeight: number
    xHeight: number
    leading: number
}

// Maps iterate in insertion order, so delete + set on a hit gives LRU.
const rasterCache = new Map<string, CacheEntry>()
let rasterBytes = 0
const MAX_ENTRIES = 256
const MAX_BYTES = 32 << 20   // 32 MB of RGBA rasters (a 64px headline ≈ 100 KB)

const metricsCache = new Map<string, FontMetricsEntry>()
const MAX_METRICS_ENTRIES = 512

/** Quarter pixels, so an animated scale reuses rasters instead of minting
 *  one per frame. */
export function quantizeFontSize(sizePx: number): number {
    return Math.min(512, Math.max(0.5, Math.round(sizePx * 4) / 4))
}

function rasterKey(text: string, spec: FontSpec, sizePx: number): string {
    return `${sizePx}|${spec.weight}|${spec.italic ? 1 : 0}|${spec.family}|${text}`
}

/** Generic CSS families go to the platform default. */
function nativeFamily(spec: FontSpec): string | undefined {
    const f = spec.family.toLowerCase()
    return f === "sans-serif" || f === "serif" || f === "monospace" || f === "system-ui"
        ? undefined
        : spec.family
}

/** The cache owns the texture: do NOT release it. Null on empty text or a
 *  native failure. */
export function getTextRaster(
    gpu: GPUContext,
    text: string,
    spec: FontSpec,
    sizePx: number,
): TextRaster | null {
    if (text.length === 0) return null
    // Mock GPU contexts (unit tests) implement a subset of GPUContext.
    if (typeof gpu.renderTextToTexture !== "function") return null
    const size = quantizeFontSize(sizePx)
    const key = rasterKey(text, spec, size)
    const hit = rasterCache.get(key)
    if (hit) {
        rasterCache.delete(key)
        rasterCache.set(key, hit)
        return hit
    }
    const result = gpu.renderTextToTexture(text, {
        fontSize: size,
        color: { r: 1, g: 1, b: 1, a: 1 },
        fontFamily: nativeFamily(spec),
        weight: spec.weight,
        italic: spec.italic,
        align: "left",
        padding: 0,
    })
    if (!result) return null
    const entry: CacheEntry = { ...result, bytes: result.width * result.height * 4, gpu }
    rasterCache.set(key, entry)
    rasterBytes += entry.bytes
    while (rasterCache.size > MAX_ENTRIES || rasterBytes > MAX_BYTES) {
        const oldestKey = rasterCache.keys().next().value as string | undefined
        if (oldestKey === undefined) break
        const oldest = rasterCache.get(oldestKey)!
        rasterCache.delete(oldestKey)
        rasterBytes -= oldest.bytes
        oldest.gpu.releaseTexture(oldest.textureId)
    }
    return entry
}

/** A coarse estimate when magerie.getFontMetrics is missing (before init,
 *  headless) or fails: native answers zeros for a font it can't resolve, and
 *  only an answer is cached, so the next call asks again (#937). */
export function getTextFontMetrics(spec: FontSpec, sizePx: number): FontMetricsEntry {
    const size = quantizeFontSize(sizePx)
    const key = `${size}|${spec.weight}|${spec.italic ? 1 : 0}|${spec.family}`
    const hit = metricsCache.get(key)
    if (hit) return hit
    const m = typeof magerie !== "undefined" && magerie.getFontMetrics
        ? magerie.getFontMetrics({
            fontFamily: nativeFamily(spec),
            fontSize: size,
            fontWeight: spec.weight,
            fontStyle: spec.italic ? 1 : 0,
            osTextScale: false,
        })
        : undefined
    // Typical Latin ratios.
    if (!m || m.ascent + m.descent <= 0) return { ascent: size * 0.8, descent: size * 0.2, capHeight: size * 0.7, xHeight: size * 0.5, leading: 0 }
    if (metricsCache.size >= MAX_METRICS_ENTRIES) metricsCache.clear()
    metricsCache.set(key, m)
    return m
}

/** Exact, with no raster; a proportional estimate when magerie.measureText
 *  is missing. */
export function measureTextLine(text: string, spec: FontSpec, sizePx: number): number {
    if (text.length === 0) return 0
    if (typeof magerie !== "undefined" && magerie.measureText) {
        const m = magerie.measureText(text, {
            fontFamily: nativeFamily(spec),
            fontSize: sizePx,
            fontWeight: spec.weight,
            fontStyle: spec.italic ? 1 : 0,
            osTextScale: false,
        })
        if (m) return m.width
    }
    return text.length * sizePx * 0.5
}

/** Tests and teardown. */
export function clearTextRasterCache(): void {
    for (const entry of rasterCache.values()) {
        entry.gpu.releaseTexture(entry.textureId)
    }
    rasterCache.clear()
    rasterBytes = 0
    metricsCache.clear()
}

/** For tests. */
export function _textRasterCacheSizeForTests(): number {
    return rasterCache.size
}
