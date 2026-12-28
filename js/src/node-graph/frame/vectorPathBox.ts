// The one-path box at base (docs/frame-path-box-design.md): the box frames
// the path's stored anchors' bounds and turns them by its rest rotation, as
// an image's box frames its rect. A gesture is one affine over what the path
// drew: its turn adds to the rotation and the rest bakes into the anchors
// (bakePathAffine), so a scale runs along the path's own turned axes.

import type { VectorPath } from "../../graph-model"
import type { FrameStateTransform } from "../../node-types"
import { vectorPathBounds, type VectorBounds } from "../../vector"
import { anchorBoxCentre, trsAffine, affineMultiply, affineInvert, rebasePivot, type Affine } from "../../pipeline-core"

/** The box's rect (the stored bounds, handles included) and the
 *  transformation that draws it where the path draws: the rest rotation,
 *  which turns about the anchors' centre, moved onto the rect's centre. */
export function pathBoxSeed(path: VectorPath): { rect: VectorBounds; transformation: FrameStateTransform } | null {
    const rect = vectorPathBounds(path)
    if (!rect) return null
    const rest = { pivot: anchorBoxCentre(path.anchors), translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: path.rotation ?? 0 }
    return { rect, transformation: rebasePivot(rest, { x: (rect.minX + rect.maxX) / 2, y: (rect.minY + rect.maxY) / 2 }) }
}

/** The gesture as one affine: what `next` draws over what `seed` drew. */
export function pathBoxAffine(seed: FrameStateTransform, next: FrameStateTransform): Affine {
    return affineMultiply(trsAffine(next), affineInvert(trsAffine(seed)))
}
