// Vector -> Image-node bake mapping (#350 Phase 4).
//
// Pure helpers that turn a VectorPath + a target Image node into the inputs for
// magerie.lasso.rasterizeOpsToMask: the world-space origin / pixels-per-unit
// that align a canvasW x canvasH coverage mask to the node's texture, plus the
// flattened fill polygon. The GPU orchestration (mask texture -> blend ->
// commit) lives in node-graph where the painting hooks are; this module stays
// pure and GPU-free so the mapping math is unit-testable.

import { computeContainTransform } from "../graph-model"
import { flattenVectorPathContours } from "./pathData"
import type { VectorPath, BakeMapping, FillRGBA, MaskOp } from "./types"

/**
 * Mapping that aligns a `canvasW x canvasH` coverage mask to an Image node's
 * texture. The node renders its texture in "contain" mode (letterboxed), so the
 * texture's visible world rect is `node.{x,y} + contain offset`, scaled by
 * `contain.scale`. rasterizeOpsToMask maps maskPixel(px,py) to world
 * `(originX + (px+0.5)/pxPerUnit, ...)`, which we want to equal the world
 * position of texture pixel (px,py) - giving originX = nodeX + offsetX and
 * pxPerUnit = 1/scale.
 *
 * Rotation is not handled (v1 bakes axis-aligned nodes); callers should bake
 * onto an unrotated node.
 */
export function bakeMapping(
    nodeX: number,
    nodeY: number,
    nodeW: number,
    nodeH: number,
    canvasW: number,
    canvasH: number,
): BakeMapping {
    const tx = computeContainTransform(nodeW, nodeH, canvasW, canvasH)
    return {
        originX: nodeX + tx.offsetX,
        originY: nodeY + tx.offsetY,
        pxPerUnit: 1 / tx.scale,
        w: canvasW,
        h: canvasH,
    }
}

/**
 * Flatten a path's fill region to a single polygon op for rasterizeOpsToMask.
 * Returns [] for a degenerate path (fewer than 3 points). The rasterizer treats
 * the polygon as closed, so an open path's fill is its implicitly-closed area.
 */
export function pathToFillOps(path: VectorPath, samplesPerSegment = 24): MaskOp[] {
    // Compound paths (#620): the first contour seeds the mask; later contours
    // toggle (even-odd: exact parity via the native xor op) or add (nonzero:
    // exact for same-winding contours; opposite windings would need a true
    // winding count, which the mask rasteriser does not track).
    const ops: MaskOp[] = []
    const later: MaskOp["type"] = path.style.fillRule === "evenodd" ? "xor" : "union"
    for (const polygon of flattenVectorPathContours(path, samplesPerSegment)) {
        if (polygon.length < 3) continue
        ops.push({ type: ops.length === 0 ? "replace" : later, polygon })
    }
    return ops
}

/** Parse a VectorPathStyle fill into 0..1 RGBA, or null for "none" / invalid. */
export function parseFill(fill: string): FillRGBA | null {
    if (!fill || fill === "none") return null
    let h = fill.trim()
    if (h[0] === "#") h = h.slice(1)
    if (h.length === 3) h = h.split("").map(c => c + c).join("")
    if (h.length !== 6 && h.length !== 8) return null
    const r = parseInt(h.slice(0, 2), 16) / 255
    const g = parseInt(h.slice(2, 4), 16) / 255
    const b = parseInt(h.slice(4, 6), 16) / 255
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
    if ([r, g, b, a].some(v => Number.isNaN(v))) return null
    return { r, g, b, a }
}
