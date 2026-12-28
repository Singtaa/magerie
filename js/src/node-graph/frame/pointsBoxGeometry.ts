// The points box's geometry (docs/frame-points-box-design.md): the box around
// two or more selected points of the path whose points are open, and what a
// box gesture does to them. Pure; PointsBox.tsx draws and drives it.

import type { VectorAnchor } from "../../graph-model"
import type { Affine } from "../../pipeline-core"
import type { Bounds } from "../../frame-hierarchy"
import { affineAnchors } from "./frameGroupChain"

/** The drawn box of `indices` in `anchors` (the points only, not their
 *  handles, as Figma's), or null: fewer than two points, or a box with no
 *  width or no height, which no scale can act on. */
export function pointsBoxRect(anchors: readonly VectorAnchor[], indices: Iterable<number>): Bounds | null {
    let n = 0
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const i of indices) {
        const a = anchors[i]
        if (!a) continue
        n++
        minX = Math.min(minX, a.x); minY = Math.min(minY, a.y)
        maxX = Math.max(maxX, a.x); maxY = Math.max(maxY, a.y)
    }
    // Points on one line: a side that is only float noise is no side.
    const flat = (lo: number, hi: number) => hi - lo <= 1e-9 * Math.max(1, Math.abs(lo), Math.abs(hi))
    if (n < 2 || flat(minX, maxX) || flat(minY, maxY)) return null
    return { minX, minY, maxX, maxY }
}

/** `anchors` with the points `indices` through `m`: each point, and its
 *  handles through `m`'s linear part. The rest as they are. */
export function transformPoints(anchors: readonly VectorAnchor[], indices: Iterable<number>, m: Affine): VectorAnchor[] {
    const on = new Set(indices)
    return anchors.map((a, i) => (on.has(i) ? affineAnchors([a], m)[0] : a))
}
