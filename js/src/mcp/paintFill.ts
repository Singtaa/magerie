// Polygon fill synthesis for the MCP paint tool.
//
// A fill stroke ({ points, fill: true }) treats its points as a CLOSED
// polygon and expands into scan-line polylines the REAL stroke pipeline
// paints: the outline loop first, then horizontal scan segments in a zigzag.
// Consecutive pieces are connected into ONE polyline whenever the connector
// segment stays inside the polygon (midpoint + quarter-point tests), so a
// convex shape - the common case: bodies, eyes, beaks - lands as a SINGLE
// stroke and therefore a single undo entry. Concave shapes split into a few
// polylines where a connector would cross outside.
//
// The stroke engine interpolates dabs BETWEEN polyline points by `spacing`,
// so each scan segment needs only its two endpoints - a 512px-wide fill is
// ~2 points per line, not hundreds.

import type { PaintStrokePoint } from "./types"

/** Vertical distance between scan lines, as a fraction of the brush radius.
 *  1.0 = adjacent lines overlap by a full radius (solid coverage with the
 *  default hard round dab). */
const LINE_STEP_RADII = 1.0

/** Scan segments are inset from the polygon boundary by this fraction of the
 *  radius; the outline pass owns the boundary, the inset keeps interior dabs
 *  from doubling it up. */
const SEGMENT_INSET_RADII = 0.5

interface Pt { x: number; y: number }

/** Even-odd point-in-polygon (ray cast along +x). */
export function pointInPolygon(x: number, y: number, poly: readonly Pt[]): boolean {
    let inside = false
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const yi = poly[i].y, yj = poly[j].y
        if ((yi > y) !== (yj > y)) {
            const xCross = poly[i].x + ((y - yi) / (yj - yi)) * (poly[j].x - poly[i].x)
            if (x < xCross) inside = !inside
        }
    }
    return inside
}

/** X-intersections of the horizontal line at `y` with the polygon, sorted.
 *  Even-odd pairs form the interior segments. */
function scanIntersections(y: number, poly: readonly Pt[]): number[] {
    const xs: number[] = []
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i], b = poly[j]
        if ((a.y > y) !== (b.y > y)) {
            xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x))
        }
    }
    xs.sort((p, q) => p - q)
    return xs
}

/** True when the straight segment between two points stays inside the
 *  polygon (sampled at quarter points — exact clipping is overkill for
 *  deciding zigzag connectivity). */
function connectorInside(a: Pt, b: Pt, poly: readonly Pt[]): boolean {
    for (const t of [0.25, 0.5, 0.75]) {
        if (!pointInPolygon(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, poly)) return false
    }
    return true
}

/**
 * Expand a closed polygon into fill polylines for the stroke pipeline.
 * Returns [] when the polygon is degenerate (fewer than 3 points or zero
 * vertical extent). `radius` is the brush radius in canvas px.
 */
export function buildPolygonFillPolylines(points: readonly PaintStrokePoint[], radius: number): PaintStrokePoint[][] {
    if (points.length < 3) return []
    const poly: Pt[] = points.map(p => ({ x: p.x, y: p.y }))
    const r = Math.max(1, radius)

    let minY = Infinity, maxY = -Infinity
    for (const p of poly) {
        if (p.y < minY) minY = p.y
        if (p.y > maxY) maxY = p.y
    }
    if (!(maxY > minY)) return []

    // Outline loop (closed) — crisp boundary, and the seed of the zigzag.
    const outline: PaintStrokePoint[] = [...poly.map(p => ({ x: p.x, y: p.y, pressure: 1 })), { x: poly[0].x, y: poly[0].y, pressure: 1 }]

    const polylines: PaintStrokePoint[][] = []
    let current: PaintStrokePoint[] = outline

    const step = r * LINE_STEP_RADII
    const inset = r * SEGMENT_INSET_RADII
    let leftToRight = true
    for (let y = minY + step; y <= maxY - step * 0.25; y += step) {
        const xs = scanIntersections(y, poly)
        // Even-odd pairs; alternate the walk direction per line so adjacent
        // segments connect with short verticals (the zigzag).
        const segs: Array<[number, number]> = []
        for (let i = 0; i + 1 < xs.length; i += 2) {
            const x0 = xs[i] + inset, x1 = xs[i + 1] - inset
            if (x1 > x0) segs.push([x0, x1])
        }
        if (!leftToRight) segs.reverse()
        for (const [x0, x1] of segs) {
            const from = leftToRight ? x0 : x1
            const to = leftToRight ? x1 : x0
            const start: PaintStrokePoint = { x: from, y, pressure: 1 }
            const prev = current[current.length - 1]
            if (prev && connectorInside(prev, start, poly)) {
                current.push(start, { x: to, y, pressure: 1 })
            } else {
                if (current.length > 1) polylines.push(current)
                current = [start, { x: to, y, pressure: 1 }]
            }
            leftToRight = !leftToRight
        }
    }
    if (current.length > 1) polylines.push(current)
    return polylines
}

/** Total point count a fill expansion contributes (for the call cap). */
export function countFillPoints(polylines: readonly PaintStrokePoint[][]): number {
    let n = 0
    for (const line of polylines) n += line.length
    return n
}
