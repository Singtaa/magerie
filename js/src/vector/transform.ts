// Geometry transforms for vector paths (#536, Frame States P0).
//
// THE one place anchor geometry is moved. Anchors store on-curve points in
// world space plus handle vectors RELATIVE to the point, so the two parts
// transform differently:
//
//   point   p' = M(p)            full TRS (pivot + rotate + scale + translate)
//   handle  v' = R(S(v))         linear part only - handles are direction
//                                vectors, so pivot and translation must not
//                                touch them (a zero handle stays zero)
//
// Every anchor mutation routes through here (never an open-coded `a.x + dx`) so
// the Frame States rule ("edits write to the selected state") has a single
// enforcement point later. Keep these pure: fresh anchor objects every call
// (callers rely on new identities for React state), no rounding, no clamping.

import type { VectorAnchor, VectorPath, PathTransform } from "./types"

/** Translate anchors by (dx, dy). Handles are relative and stay untouched. */
export function translateAnchors(anchors: readonly VectorAnchor[], dx: number, dy: number): VectorAnchor[] {
    return anchors.map(a => ({ ...a, x: a.x + dx, y: a.y + dy }))
}

/**
 * Apply a full TRS transform to anchors. Pure-translation transforms take the
 * exact `translateAnchors` path (no trig, bit-identical to the legacy sites).
 */
export function transformAnchors(anchors: readonly VectorAnchor[], t: PathTransform): VectorAnchor[] {
    const { pivot, translate, scale, rotation } = t
    if (rotation === 0 && scale.x === 1 && scale.y === 1) {
        return translateAnchors(anchors, translate.x, translate.y)
    }
    const cosR = Math.cos(rotation)
    const sinR = Math.sin(rotation)
    return anchors.map(a => {
        // Point: shift pivot to origin, scale, rotate, shift back, translate.
        const lx = (a.x - pivot.x) * scale.x
        const ly = (a.y - pivot.y) * scale.y
        const px = lx * cosR - ly * sinR + pivot.x + translate.x
        const py = lx * sinR + ly * cosR + pivot.y + translate.y
        // Handles: linear part R.S only.
        const inSx = a.inDx * scale.x
        const inSy = a.inDy * scale.y
        const outSx = a.outDx * scale.x
        const outSy = a.outDy * scale.y
        return {
            ...a,
            x: px,
            y: py,
            inDx: inSx * cosR - inSy * sinR,
            inDy: inSx * sinR + inSy * cosR,
            outDx: outSx * cosR - outSy * sinR,
            outDy: outSx * sinR + outSy * cosR,
        }
    })
}

/** Apply a full TRS transform to a whole path. Style/membership/id unchanged. */
export function transformPath(path: VectorPath, t: PathTransform): VectorPath {
    return { ...path, anchors: transformAnchors(path.anchors, t) }
}
