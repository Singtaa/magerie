// Snapping engine: edge / centre lines, equal spacing, whole units.
// Per axis the nearest candidate within tolerance wins; a line beats an equal
// gap at the same distance.

import type { Axis, AxisLine, Box, FrameSnapPrefs, GapMark, Guide, IdBox, IdPoint, MoveSnap, PointSnap, SnapLine, SnapOptions, SnapTargets } from "./types"

export const DEFAULT_FRAME_SNAP: FrameSnapPrefs = { shapes: true, frame: true, pixels: true, distances: true }

const EPS = 1e-3
const FRAME = "frame"

const lo = (b: Box, a: Axis) => a === "x" ? b.minX : b.minY
const hi = (b: Box, a: Axis) => a === "x" ? b.maxX : b.maxY
const mid = (b: Box, a: Axis) => (lo(b, a) + hi(b, a)) / 2
const other = (a: Axis): Axis => a === "x" ? "y" : "x"
const overlaps = (a: Box, b: Box, axis: Axis) => lo(a, axis) < hi(b, axis) && lo(b, axis) < hi(a, axis)
const shift = (b: Box, a: Axis, d: number): Box => a === "x"
    ? { minX: b.minX + d, minY: b.minY, maxX: b.maxX + d, maxY: b.maxY }
    : { minX: b.minX, minY: b.minY + d, maxX: b.maxX, maxY: b.maxY + d }

function linesOf(b: Box, a: Axis, source: string): SnapLine[] {
    return [
        { value: lo(b, a), kind: "edge", source },
        { value: mid(b, a), kind: "center", source },
        { value: hi(b, a), kind: "edge", source },
    ]
}

/** Lines from the Frame (unless `frameLines` is false), every box not in
 *  `exclude`, and each of `points` (an anchor drag's other anchors: they
 *  attract, but take no part in spacing). Once per gesture. */
export function snapTargets(frame: Box, boxes: readonly IdBox[], exclude: ReadonlySet<string>, frameLines = true, points: readonly IdPoint[] = []): SnapTargets {
    const kept = boxes.filter(b => !exclude.has(b.id))
    const byId = new Map<string, Box>(kept.map(b => [b.id, b.box]))
    byId.set(FRAME, frame)
    for (const p of points) byId.set(p.id, { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y })
    const build = (a: Axis) => [
        ...(frameLines ? linesOf(frame, a, FRAME) : []),
        ...kept.flatMap(b => linesOf(b.box, a, b.id)),
        ...points.map((p): SnapLine => ({ value: a === "x" ? p.x : p.y, kind: "point", source: p.id })),
    ].sort((p, q) => p.value - q.value)
    return { frame, xs: build("x"), ys: build("y"), boxes: kept, byId }
}

/** First index with value >= v (sorted lines). */
function lowerBound(lines: readonly SnapLine[], v: number): number {
    let a = 0
    let b = lines.length
    while (a < b) {
        const m = (a + b) >> 1
        if (lines[m].value < v) a = m + 1
        else b = m
    }
    return a
}

interface AxisSnap { d: number; spacing?: { gaps: Array<[number, number]> } }

/** Best line for any of `values` within `tol`, skipping `ignore`d values. */
function lineOffset(lines: readonly SnapLine[], values: readonly number[], tol: number, ignore: readonly number[] = []): AxisLine | undefined {
    let best: AxisLine | undefined
    for (const v of values) {
        for (let k = lowerBound(lines, v - tol); k < lines.length && lines[k].value <= v + tol; k++) {
            const value = lines[k].value
            if (ignore.some(x => Math.abs(x - value) <= EPS)) continue
            const d = value - v
            if (!best || Math.abs(d) < Math.abs(best.d)) best = { value, d }
        }
    }
    return best
}

/** Neighbours of `box` on `axis`: boxes overlapping it on the other axis,
 *  sorted by position. */
function row(box: Box, boxes: readonly IdBox[], axis: Axis): Box[] {
    const o = other(axis)
    return boxes.map(b => b.box).filter(b => overlaps(b, box, o)).sort((p, q) => lo(p, axis) - lo(q, axis))
}

/** Equal-spacing offset on `axis`: centred between two neighbours, or
 *  continuing a neighbouring pair's gap. */
function spacingOffset(box: Box, boxes: readonly IdBox[], axis: Axis, tol: number): AxisSnap | undefined {
    const r = row(box, boxes, axis)
    const before = r.filter(b => hi(b, axis) <= lo(box, axis) + tol)
    const after = r.filter(b => lo(b, axis) >= hi(box, axis) - tol)
    const size = hi(box, axis) - lo(box, axis)
    let best: AxisSnap | undefined
    const offer = (target: number, gaps: Array<[number, number]>) => {
        const d = target - lo(box, axis)
        if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, spacing: { gaps } }
    }
    const L = before.length ? before.reduce((p, q) => hi(q, axis) > hi(p, axis) ? q : p) : undefined
    const R = after.length ? after.reduce((p, q) => lo(q, axis) < lo(p, axis) ? q : p) : undefined
    if (L && R) {
        const t = (hi(L, axis) + lo(R, axis) - size) / 2
        offer(t, [[hi(L, axis), t], [t + size, lo(R, axis)]])
    }
    if (L) {
        const L2 = before.filter(b => hi(b, axis) <= lo(L, axis)).reduce<Box | undefined>((p, q) => !p || hi(q, axis) > hi(p, axis) ? q : p, undefined)
        if (L2) {
            const g = lo(L, axis) - hi(L2, axis)
            const t = hi(L, axis) + g
            offer(t, [[hi(L2, axis), lo(L, axis)], [hi(L, axis), t]])
        }
    }
    if (R) {
        const R2 = after.filter(b => lo(b, axis) >= hi(R, axis)).reduce<Box | undefined>((p, q) => !p || lo(q, axis) < lo(p, axis) ? q : p, undefined)
        if (R2) {
            const g = lo(R2, axis) - hi(R, axis)
            const t = lo(R, axis) - g - size
            offer(t, [[t + size, lo(R, axis)], [hi(R, axis), lo(R2, axis)]])
        }
    }
    return best
}

/** Guides for every value of `values` that sits on a target line; `sources`
 *  collects the snapped members. */
function guidesAt(axis: Axis, values: readonly number[], span: Box, targets: SnapTargets, sources?: Set<string>): Guide[] {
    const lines = axis === "x" ? targets.xs : targets.ys
    const o = other(axis)
    const out = new Map<number, Guide>()
    for (const v of values) {
        for (const l of lines) {
            if (Math.abs(l.value - v) > EPS) continue
            if (l.source !== FRAME) sources?.add(l.source)
            const src = targets.byId.get(l.source)!
            const from = Math.min(lo(span, o), lo(src, o))
            const to = Math.max(hi(span, o), hi(src, o))
            const key = Math.round(l.value * 1000)
            const g = out.get(key)
            if (g) { g.from = Math.min(g.from, from); g.to = Math.max(g.to, to) }
            else out.set(key, { axis, value: l.value, from, to })
        }
    }
    return [...out.values()]
}

/** Distance from `box` to a member it snapped to on `axis`, measured across
 *  (on the other axis), through their shared span. None when they overlap. */
function gapTo(box: Box, src: Box, axis: Axis): GapMark | undefined {
    const o = other(axis)
    const at = (Math.max(lo(box, axis), lo(src, axis)) + Math.min(hi(box, axis), hi(src, axis))) / 2
    if (hi(src, o) <= lo(box, o) - EPS) return { axis: o, from: hi(src, o), to: lo(box, o), at, equal: false }
    if (lo(src, o) >= hi(box, o) + EPS) return { axis: o, from: hi(box, o), to: lo(src, o), at, equal: false }
    return undefined
}

function snapAxis(box: Box, targets: SnapTargets, opts: SnapOptions, axis: Axis): { d: number; snapped: boolean; line?: AxisLine; spacing?: Array<[number, number]> } {
    if (opts.objects) {
        const lines = axis === "x" ? targets.xs : targets.ys
        const line = lineOffset(lines, [lo(box, axis), mid(box, axis), hi(box, axis)], opts.tolerance, opts.ignore?.[axis])
        const sp = spacingOffset(box, targets.boxes, axis, opts.tolerance)
        if (line && (!sp || Math.abs(line.d) <= Math.abs(sp.d))) return { d: line.d, snapped: true, line }
        if (sp) return { d: sp.d, snapped: true, spacing: sp.spacing!.gaps }
    }
    if (opts.pixel) return { d: Math.round(lo(box, axis)) - lo(box, axis), snapped: false }
    return { d: 0, snapped: false }
}

/** Snap a moving box (at its raw, unsnapped position) to the targets. */
export function snapMove(box: Box, targets: SnapTargets, opts: SnapOptions): MoveSnap {
    const sx = snapAxis(box, targets, opts, "x")
    const sy = snapAxis(box, targets, opts, "y")
    const moved = shift(shift(box, "x", sx.d), "y", sy.d)
    const guides: Guide[] = []
    const gaps: GapMark[] = []
    for (const [axis, s] of [["x", sx], ["y", sy]] as const) {
        if (!s.snapped) continue
        if (s.spacing) {
            const at = mid(moved, other(axis))
            for (const [from, to] of s.spacing) gaps.push({ axis, from, to, at, equal: true })
        } else {
            const sources = new Set<string>()
            guides.push(...guidesAt(axis, [lo(moved, axis), mid(moved, axis), hi(moved, axis)], moved, targets, sources))
            if (opts.distances === false) continue
            // The nearest snapped member only: one mark per axis.
            let best: GapMark | undefined
            for (const id of sources) {
                const g = gapTo(moved, targets.byId.get(id)!, axis)
                if (g && (!best || g.to - g.from < best.to - best.from)) best = g
            }
            if (best) gaps.push(best)
        }
    }
    // A distance mark over an equal-spacing one's span is the same gap: the
    // pink mark shows it (one axis snapped by spacing, the other lined up).
    const same = (a: GapMark, b: GapMark) => a.axis === b.axis && Math.abs(a.from - b.from) < EPS && Math.abs(a.to - b.to) < EPS
    const shown = gaps.filter(g => g.equal || !gaps.some(e => e.equal && same(e, g)))
    return { dx: sx.d, dy: sy.d, guides, gaps: shown, lines: { x: sx.line, y: sy.line } }
}

/**
 * Snap a point that can only move along `dir` (a resize edge, a corner held
 * to its ratio, a rotated box's handle): it goes where its line meets the
 * nearest x or y target, the smaller move along the line winning, and never
 * leaves the line. A target counts within `tolerance` along the line, so a
 * line nearly parallel to it doesn't run far to reach it. Along (1, 0) it is
 * snapPoint on x alone. A zero `dir` snaps nothing.
 */
export function snapPointAlong(x: number, y: number, dir: { x: number; y: number }, targets: SnapTargets, opts: SnapOptions): PointSnap {
    const out: PointSnap = { x, y, guides: [], gaps: [], lines: {} }
    const len = Math.hypot(dir.x, dir.y)
    if (len < 1e-9) return out
    const u = { x: dir.x / len, y: dir.y / len }
    let best: { axis: Axis; line: AxisLine; t: number } | undefined
    if (opts.objects) {
        for (const axis of ["x", "y"] as const) {
            const c = Math.abs(u[axis])
            if (c < 1e-9) continue
            const line = lineOffset(axis === "x" ? targets.xs : targets.ys, [axis === "x" ? x : y], opts.tolerance * c, opts.ignore?.[axis])
            if (!line) continue
            const t = line.d / u[axis]
            if (!best || Math.abs(t) < Math.abs(best.t)) best = { axis, line, t }
        }
    }
    let t = 0
    if (best) {
        t = best.t
        out.lines[best.axis] = best.line
    } else if (opts.pixel) {
        const axis: Axis = Math.abs(u.x) >= Math.abs(u.y) ? "x" : "y"
        const v = axis === "x" ? x : y
        t = (Math.round(v) - v) / u[axis]
    }
    out.x = x + t * u.x
    out.y = y + t * u.y
    // The axis that snapped lands exactly on its line.
    if (best) {
        if (best.axis === "x") out.x = best.line.value
        else out.y = best.line.value
        const pt: Box = { minX: out.x, minY: out.y, maxX: out.x, maxY: out.y }
        out.guides.push(...guidesAt(best.axis, [best.line.value], pt, targets))
    }
    return out
}

/** Snap a point (resize handle, draw corner) on the given axes. */
export function snapPoint(x: number, y: number, targets: SnapTargets, opts: SnapOptions, axes: { x: boolean; y: boolean } = { x: true, y: true }): PointSnap {
    const out: PointSnap = { x, y, guides: [], gaps: [], lines: {} }
    for (const axis of ["x", "y"] as const) {
        if (!axes[axis]) continue
        const v = axis === "x" ? x : y
        let nv = v
        const line = opts.objects ? lineOffset(axis === "x" ? targets.xs : targets.ys, [v], opts.tolerance, opts.ignore?.[axis]) : undefined
        if (line) {
            nv = v + line.d
            out.lines[axis] = line
        } else if (opts.pixel) nv = Math.round(v)
        if (axis === "x") out.x = nv
        else out.y = nv
    }
    const pt: Box = { minX: out.x, minY: out.y, maxX: out.x, maxY: out.y }
    for (const axis of ["x", "y"] as const) {
        if (axes[axis] && opts.objects) out.guides.push(...guidesAt(axis, [axis === "x" ? out.x : out.y], pt, targets))
    }
    return out
}

/** The distance marks for a box that has settled where a snap put one of its
 *  edges (a resize, a draw): for each snapped axis value, the nearest member
 *  whose line it is, measured across. The Frame's own lines get none. */
export function snappedGaps(box: Box, values: Partial<Record<Axis, number>>, targets: SnapTargets): GapMark[] {
    const out: GapMark[] = []
    for (const axis of ["x", "y"] as const) {
        const v = values[axis]
        if (v === undefined) continue
        let best: GapMark | undefined
        for (const l of axis === "x" ? targets.xs : targets.ys) {
            if (Math.abs(l.value - v) > EPS || l.source === FRAME) continue
            const g = gapTo(box, targets.byId.get(l.source)!, axis)
            if (g && (!best || g.to - g.from < best.to - best.from)) best = g
        }
        if (best) out.push(best)
    }
    return out
}
