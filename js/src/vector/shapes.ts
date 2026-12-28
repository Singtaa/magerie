// Primitive shape generators (#350 Phase 3): rect / ellipse / line / polygon /
// star as editable VectorAnchor sets. Shapes are ordinary VectorPaths, so they render (Phase 1),
// edit (Phase 2 anchor/handle chrome), and persist exactly like freehand paths.
// World-space coordinates throughout.

import type { VectorAnchor } from "../graph-model"
import type { Point, ShapeMode, ShapeOptions, ShapeResult } from "./types"

/** Cubic bezier circle constant: handle length = radius * KAPPA per quarter. */
const KAPPA = 0.5522847498307936

/** Axis-aligned rectangle: 4 corner anchors, no handles, closed. */
export function rectAnchors(x: number, y: number, w: number, h: number): VectorAnchor[] {
    const corner = (ax: number, ay: number): VectorAnchor => ({ x: ax, y: ay, inDx: 0, inDy: 0, outDx: 0, outDy: 0, corner: true })
    return [
        corner(x, y),
        corner(x + w, y),
        corner(x + w, y + h),
        corner(x, y + h),
    ]
}

/**
 * Ellipse centered at (cx, cy) with radii (rx, ry): 4 smooth anchors at the
 * axis extremes with tangent handles (the standard 4-cubic approximation).
 * Traced clockwise starting from the right extreme.
 */
export function ellipseAnchors(cx: number, cy: number, rx: number, ry: number): VectorAnchor[] {
    const hx = rx * KAPPA
    const hy = ry * KAPPA
    return [
        { x: cx + rx, y: cy, inDx: 0, inDy: -hy, outDx: 0, outDy: hy },   // right
        { x: cx, y: cy + ry, inDx: hx, inDy: 0, outDx: -hx, outDy: 0 },   // bottom
        { x: cx - rx, y: cy, inDx: 0, inDy: hy, outDx: 0, outDy: -hy },   // left
        { x: cx, y: cy - ry, inDx: -hx, inDy: 0, outDx: hx, outDy: 0 },   // top
    ]
}

/** Straight line: 2 corner anchors, no handles, open. */
export function lineAnchors(x0: number, y0: number, x1: number, y1: number): VectorAnchor[] {
    return [
        { x: x0, y: y0, inDx: 0, inDy: 0, outDx: 0, outDy: 0, corner: true },
        { x: x1, y: y1, inDx: 0, inDy: 0, outDx: 0, outDy: 0, corner: true },
    ]
}

/** `to` turned about `from` to the nearest 45° step, its distance kept.
 *  The axis zeros are exact, so a level line stays level. */
export function stepTo45(from: Point, to: Point): Point {
    const dx = to.x - from.x
    const dy = to.y - from.y
    const len = Math.hypot(dx, dy)
    if (len < 1e-6) return to
    const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
    const unit = (v: number) => (Math.abs(v) < 1e-9 ? 0 : v)
    return { x: from.x + len * unit(Math.cos(ang)), y: from.y + len * unit(Math.sin(ang)) }
}

/** Polygon sides and star points: 3 to 60. */
export const SHAPE_COUNT_MIN = 3
export const SHAPE_COUNT_MAX = 60

export const DEFAULT_SHAPE_OPTIONS: Required<ShapeOptions> = { sides: 3, points: 5, innerRatio: 0.382 }

const clampCount = (n: number): number =>
    Math.max(SHAPE_COUNT_MIN, Math.min(SHAPE_COUNT_MAX, Math.round(Number.isFinite(n) ? n : SHAPE_COUNT_MIN)))
const clampRatio = (r: number): number => Math.max(0.05, Math.min(1, Number.isFinite(r) ? r : DEFAULT_SHAPE_OPTIONS.innerRatio))

/** Unit vertices: `count` corners round the centre, the first straight up,
 *  then clockwise on screen. With `inner`, a vertex at that radius sits
 *  between each pair. */
function unitVertices(count: number, inner?: number): Point[] {
    const n = clampCount(count)
    const out: Point[] = []
    const steps = inner === undefined ? n : 2 * n
    for (let i = 0; i < steps; i++) {
        const r = inner !== undefined && i % 2 === 1 ? inner : 1
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / steps
        out.push({ x: r * Math.cos(a), y: r * Math.sin(a) })
    }
    return out
}

/** Map unit vertices onto the box, so the shape's own bounds are the box,
 *  as a rect's and an ellipse's are. Corner anchors, closed. */
function fitToBox(vs: Point[], x: number, y: number, w: number, h: number): VectorAnchor[] {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const v of vs) {
        minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x)
        minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y)
    }
    const sx = w / (maxX - minX)
    const sy = h / (maxY - minY)
    return vs.map(v => ({ x: x + (v.x - minX) * sx, y: y + (v.y - minY) * sy, inDx: 0, inDy: 0, outDx: 0, outDy: 0, corner: true }))
}

/** Width over height of a shape's own bounds when regular. */
function naturalAspect(vs: Point[]): number {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const v of vs) {
        minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x)
        minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y)
    }
    return (maxX - minX) / (maxY - minY)
}

/** Polygon with `sides` corners filling the box, a corner at top centre. */
export function polygonAnchors(x: number, y: number, w: number, h: number, sides: number): VectorAnchor[] {
    return fitToBox(unitVertices(sides), x, y, w, h)
}

/** Star with `points` tips filling the box, a tip at top centre. The inner
 *  corners sit at `innerRatio` of the tips' radius before the fit. */
export function starAnchors(x: number, y: number, w: number, h: number, points: number, innerRatio: number): VectorAnchor[] {
    return fitToBox(unitVertices(points, clampRatio(innerRatio)), x, y, w, h)
}

/**
 * Build a shape from a drag (start -> end corners). `shift` constrains: rect to
 * a square, ellipse to a circle, line to the nearest 45 degrees, polygon and
 * star to their regular form. The constrained box keeps the drag's sign so the
 * shape grows toward the cursor, and holds the cursor.
 * `fromCentre` (Alt): `start` is the centre, the shape mirrors the drag.
 * `opts` sets the polygon's sides and the star's points and depth.
 */
export function shapeFromDrag(mode: ShapeMode, start: Point, end: Point, shift: boolean, fromCentre = false, opts: ShapeOptions = {}): ShapeResult {
    if (mode === "line") {
        let ex = end.x
        let ey = end.y
        if (shift) {
            const p = stepTo45(start, end)
            ex = p.x
            ey = p.y
        }
        if (fromCentre) return { anchors: lineAnchors(2 * start.x - ex, 2 * start.y - ey, ex, ey), closed: false }
        return { anchors: lineAnchors(start.x, start.y, ex, ey), closed: false }
    }

    const sides = opts.sides ?? DEFAULT_SHAPE_OPTIONS.sides
    const points = opts.points ?? DEFAULT_SHAPE_OPTIONS.points
    const innerRatio = opts.innerRatio ?? DEFAULT_SHAPE_OPTIONS.innerRatio
    let dx = end.x - start.x
    let dy = end.y - start.y
    if (shift) {
        // Width over height of the regular form: 1 for a square or circle.
        const aspect = mode === "polygon" ? naturalAspect(unitVertices(sides))
            : mode === "star" ? naturalAspect(unitVertices(points, clampRatio(innerRatio)))
            : 1
        const h = Math.max(Math.abs(dy), Math.abs(dx) / aspect)
        dx = (dx < 0 ? -1 : 1) * h * aspect
        dy = (dy < 0 ? -1 : 1) * h
    }
    const x = fromCentre ? start.x - Math.abs(dx) : Math.min(start.x, start.x + dx)
    const y = fromCentre ? start.y - Math.abs(dy) : Math.min(start.y, start.y + dy)
    const w = Math.abs(dx) * (fromCentre ? 2 : 1)
    const h = Math.abs(dy) * (fromCentre ? 2 : 1)

    if (mode === "rect") {
        return { anchors: rectAnchors(x, y, w, h), closed: true }
    }
    if (mode === "polygon") return { anchors: polygonAnchors(x, y, w, h, sides), closed: true }
    if (mode === "star") return { anchors: starAnchors(x, y, w, h, points, innerRatio), closed: true }
    return { anchors: ellipseAnchors(x + w / 2, y + h / 2, w / 2, h / 2), closed: true }
}
