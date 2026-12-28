// VectorPath geometry helpers: SVG `d` emission, flattening, bounds, and the
// VectorPathStyle -> renderer PathStyle mapping.
//
// The native <Path> element (PathParser/PathTessellator/PathHitTest) renders and
// hit-tests the cubic `d` string GPU-first, so emitting a correct d-string is
// all the vector tool needs to draw. World-space coordinates throughout.

import { paintToSolid } from "../graph-model"
import type { VectorAnchor, VectorPath } from "../graph-model"
import type { PathStyle } from "../styles"
import type { Point, VectorBounds } from "./types"

// Round to 1/1000 of a world unit so d-strings stay compact (and QuickJS string
// building stays cheap) while keeping sub-pixel precision.
function fmt(n: number): string {
    const r = Math.round(n * 1000) / 1000
    return Object.is(r, -0) ? "0" : String(r)
}

const outPoint = (a: VectorAnchor): Point => ({ x: a.x + a.outDx, y: a.y + a.outDy })
const inPoint = (a: VectorAnchor): Point => ({ x: a.x + a.inDx, y: a.y + a.inDy })

/**
 * Build the SVG path `d` string for a VectorPath. Each pair of anchors becomes
 * one cubic `C` whose control points are the previous anchor's out-handle and
 * the next anchor's in-handle. Zero handles collapse the cubic to a straight
 * line, which is the correct rendering for a corner-to-corner segment.
 */
export function vectorPathToSvgPath(path: VectorPath): string {
    const a = path.anchors
    if (a.length === 0) return ""
    const parts: string[] = []
    for (const [s, e] of contourRanges(a)) {
        parts.push("M", fmt(a[s].x), fmt(a[s].y))
        for (let i = s + 1; i <= e; i++) {
            const c0 = outPoint(a[i - 1])
            const c1 = inPoint(a[i])
            parts.push("C", fmt(c0.x), fmt(c0.y), fmt(c1.x), fmt(c1.y), fmt(a[i].x), fmt(a[i].y))
        }
        if (path.closed && e > s) {
            const c0 = outPoint(a[e])
            const c1 = inPoint(a[s])
            parts.push("C", fmt(c0.x), fmt(c0.y), fmt(c1.x), fmt(c1.y), fmt(a[s].x), fmt(a[s].y), "Z")
        }
    }
    return parts.join(" ")
}

/**
 * Contour spans of a (possibly compound, #620) anchor list as inclusive
 * [start, end] index pairs. A single-contour path is one span. The FIRST
 * anchor never starts a new contour even if flagged.
 */
export function contourRanges(anchors: readonly VectorAnchor[]): Array<[number, number]> {
    const out: Array<[number, number]> = []
    if (anchors.length === 0) return out
    let start = 0
    for (let i = 1; i < anchors.length; i++) {
        if (anchors[i].newSubpath) {
            out.push([start, i - 1])
            start = i
        }
    }
    out.push([start, anchors.length - 1])
    return out
}

const lerp = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

function evalCubic(p0: Point, c0: Point, c1: Point, p3: Point, t: number): Point {
    const ab = lerp(p0, c0, t)
    const bc = lerp(c0, c1, t)
    const cd = lerp(c1, p3, t)
    const abc = lerp(ab, bc, t)
    const bcd = lerp(bc, cd, t)
    return lerp(abc, bcd, t)
}

/**
 * Flatten a VectorPath to a world-space polyline by sampling each cubic segment
 * `samplesPerSegment` times. Used by tests (fidelity checks) and later by the
 * rasterize-to-image bake (#350 Phase 4).
 */
export function flattenVectorPath(path: VectorPath, samplesPerSegment = 16): Point[] {
    const out: Point[] = []
    for (const poly of flattenVectorPathContours(path, samplesPerSegment)) out.push(...poly)
    return out
}

/**
 * Flatten each contour of a (possibly compound) path to its own polyline.
 * `flattenVectorPath` concatenates these; the bake needs them apart so a
 * hole can subtract instead of bridging to the outer ring.
 */
export function flattenVectorPathContours(path: VectorPath, samplesPerSegment = 16): Point[][] {
    const a = path.anchors
    const polys: Point[][] = []
    for (const [s, e] of contourRanges(a)) {
        const n = e - s + 1
        if (n === 1) { polys.push([{ x: a[s].x, y: a[s].y }]); continue }
        const out: Point[] = [{ x: a[s].x, y: a[s].y }]
        const segs = path.closed ? n : n - 1
        for (let k = 0; k < segs; k++) {
            const cur = a[s + k]
            const nxt = a[s + ((k + 1) % n)]
            const p0 = { x: cur.x, y: cur.y }
            const c0 = outPoint(cur)
            const c1 = inPoint(nxt)
            const p3 = { x: nxt.x, y: nxt.y }
            for (let t = 1; t <= samplesPerSegment; t++) {
                out.push(evalCubic(p0, c0, c1, p3, t / samplesPerSegment))
            }
        }
        polys.push(out)
    }
    return polys
}

/**
 * Conservative world-space bounds: the union of all anchor points and their
 * handle control points. A cubic lies within its control hull, so this is a
 * true (if slightly loose) bounding box - enough for selection/transform.
 */
export function vectorPathBounds(path: VectorPath): VectorBounds | null {
    const a = path.anchors
    if (a.length === 0) return null
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    const acc = (x: number, y: number) => {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
    }
    for (const anchor of a) {
        acc(anchor.x, anchor.y)
        acc(anchor.x + anchor.inDx, anchor.y + anchor.inDy)
        acc(anchor.x + anchor.outDx, anchor.y + anchor.outDy)
    }
    return { minX, minY, maxX, maxY }
}

/**
 * Map a VectorPath's style to the renderer's PathStyle. The literal unions are
 * structurally identical, so the string fields assign directly; "none" colors
 * pass through (the renderer treats "none" as absent fill/stroke).
 */
export function vectorStyleToPathStyle(path: VectorPath): PathStyle {
    const s = path.style
    const style: PathStyle = {
        // `PathElement` takes a colour, not a paint: a gradient renders as its
        // first stop until the board draws one for real (#639 A4). One call,
        // so when that lands there is one place to change.
        fill: paintToSolid(s.fill),
        stroke: paintToSolid(s.stroke),
        strokeWidth: s.strokeWidth,
        strokeCap: s.strokeCap ?? "round",
        strokeJoin: s.strokeJoin ?? "round",
        fillRule: s.fillRule ?? "nonzero",
    }
    if (s.strokeDasharray && s.strokeDasharray.length > 0) {
        style.strokeDasharray = s.strokeDasharray
    }
    return style
}
