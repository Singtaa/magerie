// Export-time descriptor overrides (#449 leg 1).
//
// Resolution + fps overrides are a PURE DESCRIPTOR REWRITE: the engines read
// raster and frame rate from the descriptor on both platforms, so exporting
// at a different size or cadence needs no native change and keeps
// export == preview semantics (the descriptor stays the single source of
// truth). Tiers mean the SHORT side and preserve the composition aspect
// exactly (per-clip framing is ratio-based, #419 V1, so a uniform raster
// scale is framing-exact). Custom rasters re-fit clips to the new frame -
// the same rules as changing the composition size in the Timeline settings.

import type { VideoCompositionDesc, VideoExportOverrides } from "./types"

// Encoders want even dimensions; same raster range as the Timeline settings.
const evenClamp = (n: number) => Math.max(16, Math.min(8192, Math.round(n / 2) * 2))

/** Target raster for the override, or null when it is a no-op. */
export function computeExportRaster(
    compW: number,
    compH: number,
    o: VideoExportOverrides
): { width: number; height: number } | null {
    if (compW <= 0 || compH <= 0) return null
    if (o.resolution === "custom") {
        const w = evenClamp(o.customWidth || 0)
        const h = evenClamp(o.customHeight || 0)
        if (!o.customWidth || !o.customHeight) return null
        if (w === compW && h === compH) return null
        return { width: w, height: h }
    }
    const tier = parseInt(o.resolution ?? "", 10)
    if (!Number.isFinite(tier) || tier <= 0) return null
    const shortSide = Math.min(compW, compH)
    if (shortSide === tier) return null
    const scale = tier / shortSide
    return { width: evenClamp(compW * scale), height: evenClamp(compH * scale) }
}

/** Frame-rate override, or null when it is a no-op. */
export function computeExportFps(compFps: number, o: VideoExportOverrides): number | null {
    const f = parseInt(o.fps ?? "", 10)
    if (!Number.isFinite(f) || f <= 0) return null
    if (f === compFps) return null
    return f
}

/** Apply the overrides to a descriptor JSON string. Returns the ORIGINAL
 *  string untouched when nothing changes (byte-stability: no re-serialize). */
export function applyExportOverrides(descriptorJson: string, o: VideoExportOverrides): string {
    let desc: VideoCompositionDesc
    try {
        desc = JSON.parse(descriptorJson) as VideoCompositionDesc
    } catch {
        return descriptorJson
    }
    const raster = computeExportRaster(desc.width, desc.height, o)
    const fps = computeExportFps(desc.fps, o)
    if (!raster && fps === null && !o.transparent) return descriptorJson
    if (raster) {
        desc.width = raster.width
        desc.height = raster.height
    }
    if (fps !== null) desc.fps = fps
    if (o.transparent) (desc as VideoCompositionDesc & { __previewTransparent?: boolean }).__previewTransparent = true
    return JSON.stringify(desc)
}
