// Where a clip lands in the raster (fit mode plus transform), and hit-testing
// it. Pure maths, moved from node-graph/videoNodeShared.ts (#926 A10 step 1a).

import type { ClipFitMode, ClipTransform } from "../node-types"
import type { ClipRasterRect } from "./types"

/** Mirrors native ClipLayerTransform (AppleVideoEngine.mm) byte for byte;
 *  unit-pinned. The fit picks the base scale, then scale + rotation about the
 *  raster centre and an offset in raster FRACTIONS. */
export function clipRectInRaster(
    fit: ClipFitMode,
    transform: ClipTransform,
    sourceSize: { width: number; height: number },
    raster: { width: number; height: number },
): ClipRasterRect {
    const rw = raster.width, rh = raster.height
    const sw = Math.max(1, sourceSize.width), sh = Math.max(1, sourceSize.height)
    let fittedW: number, fittedH: number
    if (fit === "fill") {
        const s = Math.max(rw / sw, rh / sh)
        fittedW = sw * s; fittedH = sh * s
    } else if (fit === "stretch") {
        fittedW = rw; fittedH = rh
    } else if (fit === "source") {
        fittedW = sw; fittedH = sh
    } else {   // "fit" (default)
        const s = Math.min(rw / sw, rh / sh)
        fittedW = sw * s; fittedH = sh * s
    }
    const scale = transform.scale ?? 1
    const tx = transform.x ?? 0
    const ty = transform.y ?? 0
    return {
        cx: rw / 2 + tx * rw,
        cy: rh / 2 + ty * rh,
        width: fittedW * scale,
        height: fittedH * scale,
        rotationDeg: transform.rotation ?? 0,
    }
}

/** Un-rotates the point about the centre, then an axis-aligned test. */
export function pointInRasterRect(px: number, py: number, rect: ClipRasterRect): boolean {
    const dx = px - rect.cx, dy = py - rect.cy
    const r = (-rect.rotationDeg * Math.PI) / 180
    const c = Math.cos(r), s = Math.sin(r)
    const lx = dx * c - dy * s, ly = dx * s + dy * c
    return Math.abs(lx) <= rect.width / 2 && Math.abs(ly) <= rect.height / 2
}
