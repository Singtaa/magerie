// The helpers JS calls before `magerie.lasso.rasterizeAndTrace` (native
// rasterizer + Marching Squares tracer, src/core/lasso/LassoMask).

import type { SelectionOp, OpsBbox } from "./types"

/** Null for empty input. */
export function computeOpsBbox(ops: ReadonlyArray<SelectionOp>): OpsBbox | null {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const op of ops) {
        for (const p of op.polygon) {
            if (p.x < minX) minX = p.x
            if (p.y < minY) minY = p.y
            if (p.x > maxX) maxX = p.x
            if (p.y > maxY) maxY = p.y
        }
    }
    if (!isFinite(minX)) return null
    return { minX, minY, maxX, maxY }
}

/**
 * At most `maxDim` px on the longer side and `maxPxPerUnit` density: higher
 * density sharpens the ants at the cost of mask memory. Native resolves a
 * 1024² mask in well under a frame; brush clipping passes a higher density
 * for sharper edge coverage.
 */
export function pickPxPerUnit(bbox: OpsBbox, maxDim = 1024, maxPxPerUnit = 4): number {
    const w = Math.max(bbox.maxX - bbox.minX, 1e-6)
    const h = Math.max(bbox.maxY - bbox.minY, 1e-6)
    const longSide = Math.max(w, h)
    return Math.min(maxPxPerUnit, maxDim / longSide)
}
