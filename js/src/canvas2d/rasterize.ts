// Subpath polylines to a GPU alpha mask, through the native polygon
// rasteriser (`magerie.lasso.rasterizeOpsToMask`).
//
// The mask is canvas-sized, so one mask serves any number of composites.
// With a `window` it is that rect of the canvas-sized mask, byte for byte
// (the rasteriser walks the same coordinates over the window only), for a
// fill that composites over its own bounds (#452).
//
// nonzero unions the subpaths: exact for same-winding contours, the common
// case. evenodd XORs them, exact parity for any nesting (#620).

import type { GPUContext } from "../pipeline"
import type { MaskOp, PathMask, Subpath } from "./types"

// Module-scope native, not on `GPUContext`: declared here so this module
// compiles standalone.
declare const magerie: {
    lasso: {
        rasterizeOpsToMask(
            ops: ReadonlyArray<{
                type: "replace" | "union" | "subtract" | "intersect" | "xor"
                polygon: ReadonlyArray<{ x: number; y: number }>
            }>,
            originX: number,
            originY: number,
            pxPerUnit: number,
            w: number,
            h: number,
            clipPolygons?: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>,
            winX?: number,
            winY?: number,
        ): Uint8Array
    }
}

/** A rect of canvas pixels: [x, x + w) x [y, y + h). */
export interface MaskWindow {
    x: number
    y: number
    w: number
    h: number
}

/** The rect around every polygon of `ops`, in canvas pixels, one pixel
 *  wider on each side than the vertices reach: no pixel outside it has
 *  coverage. Null when the ops have no vertices. */
export function opsBounds(ops: ReadonlyArray<MaskOp>): { minX: number; minY: number; maxX: number; maxY: number } | null {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const o of ops) {
        for (const p of o.polygon) {
            if (p.x < minX) minX = p.x
            if (p.x > maxX) maxX = p.x
            if (p.y < minY) minY = p.y
            if (p.y > maxY) maxY = p.y
        }
    }
    if (!(minX <= maxX && minY <= maxY)) return null
    return { minX: minX - 1, minY: minY - 1, maxX: maxX + 1, maxY: maxY + 1 }
}

/** Null when no polygon has area. */
export function rasterizeOpsToMask(
    ops: ReadonlyArray<MaskOp>,
    canvasW: number,
    canvasH: number,
    gpu: GPUContext,
    window?: MaskWindow,
): PathMask | null {
    const valid = ops.filter(o => o.polygon.length >= 3)
    if (valid.length === 0) return null

    let seenFill = false
    const nativeOps: ReadonlyArray<{
        type: "replace" | "union" | "subtract" | "intersect" | "xor"
        polygon: ReadonlyArray<{ x: number; y: number }>
    }> = valid.map(o => {
        if (o.op === "subtract") {
            return { type: "subtract" as const, polygon: o.polygon }
        }
        if (o.op === "xor") {
            if (!seenFill) { seenFill = true; return { type: "replace" as const, polygon: o.polygon } }
            return { type: "xor" as const, polygon: o.polygon }
        }
        if (!seenFill) {
            seenFill = true
            return { type: "replace" as const, polygon: o.polygon }
        }
        return { type: "union" as const, polygon: o.polygon }
    })

    const w = window ? window.w : canvasW
    const h = window ? window.h : canvasH
    const bytes = window
        ? magerie.lasso.rasterizeOpsToMask(nativeOps, 0, 0, 1, w, h, undefined, window.x, window.y)
        : magerie.lasso.rasterizeOpsToMask(nativeOps, 0, 0, 1, w, h)
    const textureId = gpu.createMaskTexture(bytes, w, h)
    if (!textureId) return null
    return { textureId, width: w, height: h }
}

/** Null when the path collapses to nothing. */
export function rasterizePathToMask(
    subpaths: Subpath[],
    canvasW: number,
    canvasH: number,
    gpu: GPUContext,
    fillRule: "nonzero" | "evenodd" = "nonzero",
    window?: MaskWindow,
): PathMask | null {
    return rasterizeOpsToMask(pathOps(subpaths, fillRule), canvasW, canvasH, gpu, window)
}

/** The ops `rasterizePathToMask` builds for `subpaths`, for their bounds. */
export function pathOps(subpaths: Subpath[], fillRule: "nonzero" | "evenodd" = "nonzero"): MaskOp[] {
    const op = fillRule === "evenodd" ? ("xor" as const) : ("fill" as const)
    return subpaths.filter(sp => sp.vertices.length >= 3).map(sp => ({ polygon: sp.vertices, op }))
}
