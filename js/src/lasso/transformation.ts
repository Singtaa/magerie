// TRS rather than a matrix: each handle drag updates one component, with no
// decomposition per drag. Applied to a column vector, right to left:
//
//   M = T(translate) · T(pivot) · R(rotation) · S(scale) · T(-pivot)

import type { Vec2, Transformation } from "./types"

export function transformationFromPivot(pivot: Vec2): Transformation {
    return {
        pivot: { x: pivot.x, y: pivot.y },
        translate: { x: 0, y: 0 },
        scale: { x: 1, y: 1 },
        rotation: 0,
    }
}

export function applyTransformation(t: Transformation, p: Vec2): Vec2 {
    const localX = p.x - t.pivot.x
    const localY = p.y - t.pivot.y
    const sx = localX * t.scale.x
    const sy = localY * t.scale.y
    const cosR = Math.cos(t.rotation)
    const sinR = Math.sin(t.rotation)
    const rx = sx * cosR - sy * sinR
    const ry = sx * sinR + sy * cosR
    return {
        x: rx + t.pivot.x + t.translate.x,
        y: ry + t.pivot.y + t.translate.y,
    }
}

/** A negative per-axis scale. S applies before R, so the mirror axis is the
 *  piece's own rotated axis (Photoshop's Flip in Free Transform), and a
 *  second flip restores it. */
export function flipTransformation(t: Transformation, direction: "horizontal" | "vertical"): Transformation {
    return {
        ...t,
        scale: direction === "horizontal"
            ? { x: -t.scale.x, y: t.scale.y }
            : { x: t.scale.x, y: -t.scale.y },
    }
}

/** Positive is clockwise on screen (world space is y-down). */
export function rotateTransformation(t: Transformation, radians: number): Transformation {
    return { ...t, rotation: t.rotation + radians }
}

/** Ignores the pivot; tolerates float drift. */
export function isIdentityTransformation(t: Transformation): boolean {
    const eps = 1e-9
    return (
        Math.abs(t.translate.x) < eps &&
        Math.abs(t.translate.y) < eps &&
        Math.abs(t.scale.x - 1) < eps &&
        Math.abs(t.scale.y - 1) < eps &&
        Math.abs(t.rotation) < eps
    )
}
