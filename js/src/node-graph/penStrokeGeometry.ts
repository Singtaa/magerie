// Pen stroke geometry helpers — bounding boxes and rect-overlap tests used
// for selecting and box-selecting strokes. All coordinates are world-space.

import type { PenStroke } from "../graph-model"

export interface StrokeBBox {
    minX: number
    minY: number
    maxX: number
    maxY: number
}

/** Axis-aligned rect in world-space; same shape as StrokeBBox. */
export type WorldRect = StrokeBBox

/**
 * World-space bbox of a stroke. Pads by `size/2` on each side so the bbox
 * reflects the stroke's drawn extent (round caps included), not just the raw
 * sample points.
 */
export function getStrokeBBox(stroke: PenStroke): StrokeBBox {
    const pts = stroke.points
    const pad = stroke.size / 2
    if (pts.length === 0) {
        return { minX: 0, minY: 0, maxX: 0, maxY: 0 }
    }
    let minX = pts[0].x
    let minY = pts[0].y
    let maxX = pts[0].x
    let maxY = pts[0].y
    for (let i = 1; i < pts.length; i++) {
        const p = pts[i]
        if (p.x < minX) minX = p.x
        else if (p.x > maxX) maxX = p.x
        if (p.y < minY) minY = p.y
        else if (p.y > maxY) maxY = p.y
    }
    return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad }
}

export function rectsIntersect(a: WorldRect, b: WorldRect): boolean {
    return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY
}

export function pointInRect(x: number, y: number, rect: WorldRect): boolean {
    return x >= rect.minX && x <= rect.maxX && y >= rect.minY && y <= rect.maxY
}

/**
 * Liang-Barsky segment-vs-axis-aligned-rect intersection test.
 * Returns true if any portion of the segment [(x1,y1)-(x2,y2)] lies inside
 * or on the rect. Endpoint-inside is treated as an intersection.
 */
export function segmentIntersectsRect(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    rect: WorldRect,
): boolean {
    if (pointInRect(x1, y1, rect) || pointInRect(x2, y2, rect)) return true

    const dx = x2 - x1
    const dy = y2 - y1
    let tmin = 0
    let tmax = 1

    const p = [-dx, dx, -dy, dy]
    const q = [x1 - rect.minX, rect.maxX - x1, y1 - rect.minY, rect.maxY - y1]

    for (let i = 0; i < 4; i++) {
        if (p[i] === 0) {
            if (q[i] < 0) return false
        } else {
            const t = q[i] / p[i]
            if (p[i] < 0) {
                if (t > tmax) return false
                if (t > tmin) tmin = t
            } else {
                if (t < tmin) return false
                if (t < tmax) tmax = t
            }
        }
    }
    return tmin <= tmax
}

/**
 * True if the stroke overlaps the rect at all — partial overlap counts.
 *
 * Three-stage test tuned for realistic hand-drawn strokes:
 *   1. bbox fast-reject (cheap, eliminates most strokes far from the rect)
 *   2. any sample point inside the rect (catches 99% of dense strokes)
 *   3. any segment crosses the rect (catches the rare long-straight-stroke
 *      case where both endpoints sit outside but the segment cuts through)
 *
 * `cachedBBox` can be passed to skip re-computing the stroke's bbox when the
 * caller is iterating many strokes against a moving selection rect.
 */
export function strokeOverlapsRect(
    stroke: PenStroke,
    rect: WorldRect,
    cachedBBox?: StrokeBBox,
): boolean {
    const bbox = cachedBBox ?? getStrokeBBox(stroke)
    if (!rectsIntersect(bbox, rect)) return false

    const pts = stroke.points
    if (pts.length === 0) return false
    if (pts.length === 1) return pointInRect(pts[0].x, pts[0].y, rect)

    for (let i = 0; i < pts.length; i++) {
        if (pointInRect(pts[i].x, pts[i].y, rect)) return true
    }
    for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]
        const b = pts[i + 1]
        if (segmentIntersectsRect(a.x, a.y, b.x, b.y, rect)) return true
    }
    return false
}
