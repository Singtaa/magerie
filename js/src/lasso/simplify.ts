// Douglas-Peucker.

import type { Vec2 } from "./types"

/** Keeps the first and last points. */
export function simplify(points: ReadonlyArray<Vec2>, epsilon: number): Vec2[] {
    const n = points.length
    if (n < 3 || epsilon <= 0) return points.slice()
    return dpRecursive(points, 0, n - 1, epsilon)
}

/** Cyclic input. Plain DP on a loop has start == end and collapses it, so
 *  this splits the loop in two arcs and simplifies each. */
export function simplifyClosed(points: ReadonlyArray<Vec2>, epsilon: number): Vec2[] {
    const n = points.length
    if (n < 4) return points.slice()
    if (epsilon <= 0) return points.slice()

    // Halfway round: a very anisotropic loop simplifies less, never wrongly.
    const splitIdx = Math.floor(n / 2)

    const arc1 = dpRecursive(points, 0, splitIdx, epsilon)
    const arc2 = dpRecursive(points, splitIdx, n - 1, epsilon)

    // Drop the shared split vertex, and the closing vertex (implicit).
    const out: Vec2[] = arc1.slice(0, -1)
    for (let i = 0; i < arc2.length - 1; i++) out.push(arc2[i])
    return out
}

function dpRecursive(
    points: ReadonlyArray<Vec2>,
    start: number,
    end: number,
    epsilon: number,
): Vec2[] {
    const a = points[start]
    const b = points[end]

    let maxDist = 0
    let maxIdx = -1
    for (let i = start + 1; i < end; i++) {
        const d = perpDistance(points[i], a, b)
        if (d > maxDist) { maxDist = d; maxIdx = i }
    }

    if (maxIdx < 0 || maxDist <= epsilon) {
        return [a, b]
    }

    const left = dpRecursive(points, start, maxIdx, epsilon)
    const right = dpRecursive(points, maxIdx, end, epsilon)
    const out: Vec2[] = left.slice(0, -1)
    for (let i = 0; i < right.length; i++) out.push(right[i])
    return out
}

/** To the infinite line through `a` and `b`. */
function perpDistance(p: Vec2, a: Vec2, b: Vec2): number {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len2 = dx * dx + dy * dy
    if (len2 < 1e-12) {
        const ddx = p.x - a.x
        const ddy = p.y - a.y
        return Math.sqrt(ddx * ddx + ddy * ddy)
    }
    const cross = (p.x - a.x) * dy - (p.y - a.y) * dx
    return Math.abs(cross) / Math.sqrt(len2)
}
