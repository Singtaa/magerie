// Alt+hover measure, as in Figma: the distances from the selection to the
// hovered layer (or the Frame). Per axis: apart, one line across the gap;
// overlapping on both axes, a line from each edge to the matching edge.

import type { Axis, Box, GapMark, Guide, Measure } from "./types"

const EPS = 1e-3

const lo = (b: Box, a: Axis) => a === "x" ? b.minX : b.minY
const hi = (b: Box, a: Axis) => a === "x" ? b.maxX : b.maxY
const mid = (b: Box, a: Axis) => (lo(b, a) + hi(b, a)) / 2
const other = (a: Axis): Axis => a === "x" ? "y" : "x"

/** The measure marks from `sel` to `target`, both Frame space. */
export function measureBoxes(sel: Box, target: Box): Measure {
    const gaps: GapMark[] = []
    const extensions: Guide[] = []
    const apart = (a: Axis) => hi(sel, a) <= lo(target, a) + EPS || hi(target, a) <= lo(sel, a) + EPS
    for (const axis of ["x", "y"] as const) {
        const o = other(axis)
        // Across the shared span on the other axis, else level with the
        // selection's centre, with a dashed line along the target's edge.
        const shared = !apart(o)
        const at = shared
            ? (Math.max(lo(sel, o), lo(target, o)) + Math.min(hi(sel, o), hi(target, o))) / 2
            : mid(sel, o)
        const mark = (from: number, to: number) => {
            if (to - from > EPS) gaps.push({ axis, from, to, at, equal: false })
        }
        if (apart(axis)) {
            const after = lo(target, axis) >= hi(sel, axis) - EPS
            const from = after ? hi(sel, axis) : hi(target, axis)
            const to = after ? lo(target, axis) : lo(sel, axis)
            mark(from, to)
            if (!shared && to - from > EPS) {
                // The target's edge facing the selection, run out to the line.
                const edge = after ? lo(target, axis) : hi(target, axis)
                const near = at < lo(target, o) ? lo(target, o) : hi(target, o)
                extensions.push({ axis, value: edge, from: Math.min(at, near), to: Math.max(at, near) })
            }
        } else if (shared) {
            mark(Math.min(lo(sel, axis), lo(target, axis)), Math.max(lo(sel, axis), lo(target, axis)))
            mark(Math.min(hi(sel, axis), hi(target, axis)), Math.max(hi(sel, axis), hi(target, axis)))
        }
    }
    return { target, gaps, extensions }
}
