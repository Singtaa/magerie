// Ellipse arcs, as Figma's Arc tool: Start, Sweep and Ratio on an ellipse.
// Ratio 0 is a pie, between 0 and 1 a ring, and 1 the open arc alone (our
// addition: Figma's 100% ring is zero-width). The anchors stay what draws;
// these make them, and read the ellipse back from them.
//
// Every contour is four cubics of Sweep / 4, so two arcs of one kind have
// the same anchors (Shape keys between them fit), and each cubic spans at
// most 90°. The ends are cos / sin of the typed angle, so Sweep 60 ends at
// 60° exactly.

import type { VectorAnchor, EllipseArc } from "../graph-model"
import { morphAnchors } from "./morph"
import type { EllipseFrame } from "./types"

export const FULL_ELLIPSE_ARC: EllipseArc = { start: 0, sweep: 360, ratio: 0 }

const SEGMENTS = 4
/** Under this the sweep is held at it: a zero sweep has no shape to read back. */
const MIN_SWEEP = 0.1

type Kind = "full" | "fullRing" | "pie" | "ring" | "open"

function clampArc(a: EllipseArc): EllipseArc {
    const s = Number.isFinite(a.sweep) ? Math.max(-360, Math.min(360, a.sweep)) : 360
    const sweep = Math.abs(s) < MIN_SWEEP ? (s < 0 ? -MIN_SWEEP : MIN_SWEEP) : s
    const ratio = Number.isFinite(a.ratio) ? Math.max(0, Math.min(1, a.ratio)) : 0
    return { start: Number.isFinite(a.start) ? a.start : 0, sweep, ratio }
}

function kindOf(a: EllipseArc): Kind {
    const full = Math.abs(a.sweep) >= 360
    if (full) return a.ratio > 0 && a.ratio < 1 ? "fullRing" : "full"
    return a.ratio <= 0 ? "pie" : a.ratio >= 1 ? "open" : "ring"
}

/** The outer contour's angles, in degrees: four on a full turn, five on a part. */
function outerAngles(a: EllipseArc, full: boolean): number[] {
    const n = full ? SEGMENTS : SEGMENTS + 1
    const step = (full ? 360 * Math.sign(a.sweep) : a.sweep) / SEGMENTS
    return Array.from({ length: n }, (_, i) => a.start + step * i)
}

const rad = (d: number) => d * Math.PI / 180
/** cos / sin with the axis zeros exact, so a quarter turn lands on the axis. */
const cosD = (d: number) => { const v = Math.cos(rad(d)); return Math.abs(v) < 1e-15 ? 0 : v }
const sinD = (d: number) => { const v = Math.sin(rad(d)); return Math.abs(v) < 1e-15 ? 0 : v }

/** One run of anchors along the ellipse at `scale` of its radii, from
 *  `angles[0]`, each handle k times the tangent. `back` runs it the other way. */
function run(f: EllipseFrame, angles: number[], scale: number, k: number): VectorAnchor[] {
    return angles.map(t => {
        const c = cosD(t), s = sinD(t)
        const tx = -f.rx * scale * s * k, ty = f.ry * scale * c * k
        return { x: f.cx + f.rx * scale * c, y: f.cy + f.ry * scale * s, inDx: -tx, inDy: -ty, outDx: tx, outDy: ty }
    })
}

/** Ends of an open run: straight in at the first, straight out at the last. */
function cornerEnds(r: VectorAnchor[]): VectorAnchor[] {
    r[0] = { ...r[0], inDx: 0, inDy: 0, corner: true }
    const n = r.length - 1
    r[n] = { ...r[n], outDx: 0, outDy: 0, corner: true }
    return r
}

/** The anchors of an ellipse's arc. */
export function arcAnchors(f: EllipseFrame, arc: EllipseArc): { anchors: VectorAnchor[]; closed: boolean } {
    const a = clampArc(arc)
    const kind = kindOf(a)
    const full = kind === "full" || kind === "fullRing"
    const angles = outerAngles(a, full)
    const seg = (full ? 360 * Math.sign(a.sweep) : a.sweep) / SEGMENTS
    const k = 4 / 3 * Math.tan(rad(seg) / 4)
    const outer = run(f, angles, 1, k)
    if (kind === "full") return { anchors: outer, closed: true }
    if (kind === "open") return { anchors: cornerEnds(outer), closed: false }
    if (kind === "pie") {
        const centre: VectorAnchor = { x: f.cx, y: f.cy, inDx: 0, inDy: 0, outDx: 0, outDy: 0, corner: true }
        return { anchors: [centre, ...cornerEnds(outer)], closed: true }
    }
    // The inner run goes back: from the end angle to the start, its handles turned round.
    const inner = run(f, angles.slice().reverse(), a.ratio, -k)
    if (kind === "fullRing") {
        inner[0] = { ...inner[0], newSubpath: true }
        return { anchors: [...outer, ...inner], closed: true }
    }
    return { anchors: [...cornerEnds(outer), ...cornerEnds(inner)], closed: true }
}

/** Where the outer contour sits in the anchor list, and how long the list is. */
function layout(kind: Kind): { first: number; count: number; total: number } {
    switch (kind) {
        case "full": return { first: 0, count: 4, total: 4 }
        case "fullRing": return { first: 0, count: 4, total: 8 }
        case "pie": return { first: 1, count: 5, total: 6 }
        case "ring": return { first: 0, count: 5, total: 10 }
        case "open": return { first: 0, count: 5, total: 5 }
    }
}

/** Least squares of v = c + r * u. */
function fitLine(u: number[], v: number[]): { c: number; r: number } | null {
    const n = u.length
    const su = u.reduce((s, x) => s + x, 0), sv = v.reduce((s, x) => s + x, 0)
    const suu = u.reduce((s, x) => s + x * x, 0), suv = u.reduce((s, x, i) => s + x * v[i], 0)
    const det = n * suu - su * su
    if (Math.abs(det) < 1e-12) return null
    return { r: (n * suv - su * sv) / det, c: (sv * suu - su * suv) / det }
}

/**
 * The ellipse that `anchors` are the arc of, read back from the outer
 * contour at its known angles. Null when they are not that arc: another
 * kind, a point edit, or a shear (the points leave the ellipse).
 */
export function fitEllipseFrame(anchors: readonly VectorAnchor[], arc: EllipseArc): EllipseFrame | null {
    const a = clampArc(arc)
    const kind = kindOf(a)
    const { first, count, total } = layout(kind)
    if (anchors.length !== total) return null
    const angles = outerAngles(a, kind === "full" || kind === "fullRing")
    const pts = anchors.slice(first, first + count)
    const cs = angles.map(cosD), ss = angles.map(sinD)
    const fx = fitLine(cs, pts.map(p => p.x)), fy = fitLine(ss, pts.map(p => p.y))
    if (!fx || !fy) return null
    const f = { cx: fx.c, cy: fy.c, rx: fx.r, ry: fy.r }
    const size = Math.max(Math.abs(f.rx), Math.abs(f.ry), 1)
    if (Math.abs(f.rx) < 1e-9 * size || Math.abs(f.ry) < 1e-9 * size) return null
    // Every anchor, not only the fitted ones, must be where this ellipse puts it.
    const made = arcAnchors(f, a).anchors
    const tol = 1e-6 * size
    for (let i = 0; i < total; i++) {
        if (Math.abs(made[i].x - anchors[i].x) > tol || Math.abs(made[i].y - anchors[i].y) > tol) return null
    }
    return f
}

/**
 * The arc as it looks: a mirrored ellipse (a negative radius) runs its
 * angles the other way round, so Start and Sweep are shown mirrored. The
 * same mapping takes a shown arc back to the stored one.
 */
export function arcForDisplay(f: EllipseFrame, arc: EllipseArc): EllipseArc {
    let { start, sweep } = arc
    if (f.rx < 0) { start = 180 - start; sweep = -sweep }
    if (f.ry < 0) { start = -start; sweep = -sweep }
    return { start, sweep, ratio: arc.ratio }
}

const mod360 = (d: number) => ((d % 360) + 360) % 360

/** The point at angle `t` (degrees) on the ellipse, at `scale` of its radii. */
export function ellipsePoint(f: EllipseFrame, t: number, scale = 1): { x: number; y: number } {
    return { x: f.cx + f.rx * scale * cosD(t), y: f.cy + f.ry * scale * sinD(t) }
}

/** The angle (degrees, 0 to 360) of the ellipse's point in line with (x, y)
 *  from its centre: what the arc's handles read under the pointer. */
export function ellipseAngleAt(f: EllipseFrame, x: number, y: number): number {
    return mod360(Math.atan2((y - f.cy) / f.ry, (x - f.cx) / f.rx) * 180 / Math.PI)
}

/**
 * The arc with one end moved to angle `t`; the other end stays. The sweep
 * keeps its way round and its end sits under `t`, so it can pass the start.
 * An end dropped on the other is a full turn when it was most of one.
 */
export function arcWithEnd(arc: EllipseArc, end: "start" | "end", t: number): EllipseArc {
    const dir = arc.sweep < 0 ? -1 : 1
    const from = end === "start" ? mod360(t) : arc.start
    const to = end === "start" ? arc.start + arc.sweep : t
    let span = mod360(dir * (to - from))
    if (span < MIN_SWEEP || span > 360 - MIN_SWEEP) span = Math.abs(arc.sweep) > 180 ? 360 : MIN_SWEEP
    return { start: from, sweep: dir * span, ratio: arc.ratio }
}

/** The Ratio a point gives: how far out it sits, 0 to 1, along the line
 *  from the centre to the middle of the arc. With `draw` (the ellipse's
 *  space to where it is drawn), (x, y) is a drawn point and the line is
 *  taken as drawn, so the Ratio dot lands on the point of its line nearest
 *  the pointer even where a group sizes x and y unevenly. */
export function arcRatioAt(
    f: EllipseFrame, arc: EllipseArc, x: number, y: number,
    draw?: (p: { x: number; y: number }) => { x: number; y: number },
): number {
    const at = draw ?? ((p: { x: number; y: number }) => p)
    const c = at({ x: f.cx, y: f.cy }), mid = at(ellipsePoint(f, arc.start + arc.sweep / 2))
    const vx = mid.x - c.x, vy = mid.y - c.y
    const r = ((x - c.x) * vx + (y - c.y) * vy) / (vx * vx + vy * vy)
    return Math.max(0, Math.min(1, r))
}

/**
 * A path's outline as a pose draws it, before its transform and trim. A
 * keyed arc is made again on the ellipse read from the base anchors, so a
 * tween runs round it; it can change the anchor count (a pie to a ring), so
 * it is not a delta. Otherwise the morph delta over the base anchors.
 */
export function posedAnchors(
    p: { anchors: readonly VectorAnchor[]; closed: boolean; arc?: EllipseArc },
    o?: { anchors?: readonly VectorAnchor[]; arc?: EllipseArc },
): { anchors: VectorAnchor[]; closed: boolean } {
    if (o?.arc && p.arc) {
        const f = fitEllipseFrame(p.anchors, p.arc)
        if (f) return arcAnchors(f, o.arc)
    }
    return { anchors: morphAnchors(p.anchors, o?.anchors), closed: p.closed }
}
