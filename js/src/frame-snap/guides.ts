// Ruler guides as snap lines. A guide is one of the Frame's own lines: it
// joins `xs` / `ys` with a box along it, spanning the Frame, so its feedback
// line runs across the Frame. It stays out of `boxes`, so it never joins equal
// spacing and draws no distance pill.

import type { Axis, Box, GuideLine, SnapLine, SnapTargets } from "./types"

/** `targets` with `guides` among its lines; the same object when there are none. */
export function withGuideLines(targets: SnapTargets, guides: readonly GuideLine[]): SnapTargets {
    if (guides.length === 0) return targets
    const f = targets.frame
    const byId = new Map<string, Box>(targets.byId)
    const lines = (axis: Axis): SnapLine[] => {
        const own = guides.filter(g => g.axis === axis).map((g): SnapLine => {
            const source = `guide:${g.id}`
            byId.set(source, axis === "x"
                ? { minX: g.at, maxX: g.at, minY: f.minY, maxY: f.maxY }
                : { minX: f.minX, maxX: f.maxX, minY: g.at, maxY: g.at })
            return { value: g.at, kind: "edge", source }
        })
        return [...(axis === "x" ? targets.xs : targets.ys), ...own].sort((p, q) => p.value - q.value)
    }
    return { ...targets, xs: lines("x"), ys: lines("y"), byId }
}
