// Line-end heads (#847): an open arrow, a filled triangle or a dot on an open
// path's first and last anchor.
//
// ONE function for every surface (the board's committed layer, the playback
// lane, the edit overlay, the Frame raster, Lottie export), applied to the
// geometry AS DRAWN - after morph, transform and trim - so a draw-on trim
// carries its head along the line.
//
// A head is FILLED geometry in the stroke's paint, a second shape beside the
// stroke. The stroke is cut back by arc length so its end, cap included, sits
// inside the head: uncut, a butt or square end pokes through the triangle's
// tip. The overlap left is under one square stroke width, so a fading member
// double-blends only there, which no one can see; no surface needs a
// compositing layer per head.
//
// Every size is a multiple of the stroke width and nothing else, so scaling a
// Frame (which scales the width) scales its heads exactly.

import type { VectorAnchor, VectorMarker, VectorStrokeCap, VectorStrokeJoin } from "../graph-model"
import { measureOpenContour, pointAtLength, sliceMeasured, type MeasuredContour } from "./trim"
import type { MarkedGeometry, MarkerStyle } from "./types"

/** In stroke widths. The arrow is the outline a stroked two-segment polyline
 *  would have, so it takes the path's own cap and join. */
const ARROW_ARM = 4.5
const ARROW_HALF_ANGLE = (35 * Math.PI) / 180
const TRIANGLE_LENGTH = 4.5
const TRIANGLE_HALF_WIDTH = 2.25
const DOT_RADIUS = 1.75

export function hasMarkers(style: { startMarker?: VectorMarker; endMarker?: VectorMarker }): boolean {
    return style.startMarker !== undefined || style.endMarker !== undefined
}

function reachOf(kind: VectorMarker | undefined, w: number): number {
    if (kind === "arrow") return (ARROW_ARM + 1) * w
    if (kind === "triangle") return Math.hypot(TRIANGLE_LENGTH, TRIANGLE_HALF_WIDTH) * w
    if (kind === "dot") return DOT_RADIUS * w
    return 0
}

/** How far a head reaches from its end point, 0 without heads: what a box
 *  around the stroke has to grow by to hold them. */
export function markerReach(style: MarkerStyle): number {
    if (!(style.strokeWidth > 0)) return 0
    return Math.max(reachOf(style.startMarker, style.strokeWidth), reachOf(style.endMarker, style.strokeWidth))
}

/** How much stroke a head hides: where the cut stroke ends, from the tip. */
function cutOf(kind: VectorMarker, w: number): number {
    const h = w / 2
    if (kind === "arrow") return h / Math.sin(ARROW_HALF_ANGLE)   // the inner notch
    if (kind === "triangle") return TRIANGLE_LENGTH * w - w / 4
    const r = DOT_RADIUS * w
    return Math.sqrt(r * r - h * h) - w / 4
}

/**
 * The stroke and its heads, or undefined when there is nothing to decorate: a
 * closed path, no head set, no width. The caller decides whether the stroke
 * paints at all; a head with no stroke paint draws nothing.
 *
 * SVG's rule for several contours: the start head goes on the first contour's
 * start, the end head on the last contour's end.
 */
export function applyMarkers(anchors: readonly VectorAnchor[], closed: boolean, style: MarkerStyle): MarkedGeometry | undefined {
    if (closed || !hasMarkers(style) || !(style.strokeWidth > 0) || anchors.length < 2) return undefined
    const w = style.strokeWidth
    const contours: Array<readonly VectorAnchor[]> = []
    let from = 0
    for (let i = 1; i <= anchors.length; i++) {
        if (i === anchors.length || anchors[i].newSubpath) { contours.push(anchors.slice(from, i)); from = i }
    }
    const firstMc = measureOpenContour(contours[0])
    const lastMc = contours.length === 1 ? firstMc : measureOpenContour(contours[contours.length - 1])
    const startCut = style.startMarker ? cutOf(style.startMarker, w) : 0
    const endCut = style.endMarker ? cutOf(style.endMarker, w) : 0

    const heads: VectorAnchor[] = []
    const addHead = (kind: VectorMarker, mc: MeasuredContour, atEnd: boolean, cut: number) => {
        const tip = atEnd ? mc.cubics[mc.cubics.length - 1]?.p3 : mc.cubics[0]?.p0
        if (!tip) return
        // Aimed along the chord from where the cut stroke ends, so on a
        // curved end the stroke enters the head's base square-on.
        const base = pointAtLength(mc, atEnd ? mc.length - cut : cut)
        let dx = tip.x - base.x, dy = tip.y - base.y
        if (Math.hypot(dx, dy) < 1e-9) {
            // A zero chord (a zero-length path, or one that loops back onto
            // its end): the end cubic's own tangent.
            const c = atEnd ? mc.cubics[mc.cubics.length - 1] : mc.cubics[0]
            for (const q of atEnd ? [c.c2, c.c1, c.p0] : [c.c1, c.c2, c.p3]) {
                dx = tip.x - q.x
                dy = tip.y - q.y
                if (Math.hypot(dx, dy) >= 1e-9) break
            }
        }
        const len = Math.hypot(dx, dy)
        if (kind !== "dot" && len < 1e-9) return
        const u = len < 1e-9 ? { x: 1, y: 0 } : { x: dx / len, y: dy / len }
        const local = kind === "arrow" ? arrowOutline(w, style.strokeCap ?? "round", style.strokeJoin ?? "round")
            : kind === "triangle" ? triangleOutline(w)
                : dotOutline(w)
        // Local +x is forward, +y the left normal.
        const nx = -u.y, ny = u.x
        for (let i = 0; i < local.length; i++) {
            const a = local[i]
            heads.push({
                x: tip.x + u.x * a.x + nx * a.y,
                y: tip.y + u.y * a.x + ny * a.y,
                inDx: u.x * a.inDx + nx * a.inDy, inDy: u.y * a.inDx + ny * a.inDy,
                outDx: u.x * a.outDx + nx * a.outDy, outDy: u.y * a.outDx + ny * a.outDy,
                ...(i === 0 && heads.length > 0 ? { newSubpath: true } : {}),
            })
        }
    }
    if (style.startMarker) addHead(style.startMarker, firstMc, false, startCut)
    if (style.endMarker) addHead(style.endMarker, lastMc, true, endCut)

    const out: VectorAnchor[] = []
    const push = (piece: VectorAnchor[]) => {
        if (piece.length < 2) return
        if (out.length > 0) piece[0] = { ...piece[0], newSubpath: true }
        out.push(...piece)
    }
    if (contours.length === 1) {
        push(sliceMeasured(firstMc, startCut, firstMc.length - endCut))
    } else {
        push(sliceMeasured(firstMc, startCut, firstMc.length))
        for (let i = 1; i < contours.length - 1; i++) {
            const c = contours[i].map(a => ({ ...a }))
            delete c[0].newSubpath
            push(c)
        }
        push(sliceMeasured(lastMc, 0, lastMc.length - endCut))
    }
    return { anchors: out, heads }
}

// Outlines in a local frame: the tip at the origin, pointing along +x.

type Local = VectorAnchor

function pt(x: number, y: number): Local {
    return { x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }
}

/** Appends a circular arc from the last point (which must sit on the circle at
 *  angle a0) to angle a1, in cubic pieces of at most a quarter turn. */
function arcTo(list: Local[], cx: number, cy: number, r: number, a0: number, a1: number): void {
    const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 2) - 1e-9))
    const step = (a1 - a0) / n
    const k = (4 / 3) * Math.tan(step / 4) * r
    for (let i = 0; i < n; i++) {
        const a = a0 + step * i, b = a + step
        const prev = list[list.length - 1]
        prev.outDx = -Math.sin(a) * k
        prev.outDy = Math.cos(a) * k
        const end = pt(cx + Math.cos(b) * r, cy + Math.sin(b) * r)
        end.inDx = Math.sin(b) * k
        end.inDy = -Math.cos(b) * k
        list.push(end)
    }
}

function arrowOutline(w: number, cap: VectorStrokeCap, join: VectorStrokeJoin): Local[] {
    const h = w / 2
    const s = Math.sin(ARROW_HALF_ANGLE), c = Math.cos(ARROW_HALF_ANGLE)
    const A = ARROW_ARM * w
    // Arm i runs from the tip to E_i; o_i is its outward (forward-facing) normal.
    const e1 = { x: -A * c, y: A * s }, o1 = { x: s, y: c }, d1 = { x: -c, y: s }
    const e2 = { x: -A * c, y: -A * s }, o2 = { x: s, y: -c }, d2 = { x: -c, y: -s }
    const out: Local[] = [pt(e1.x + h * o1.x, e1.y + h * o1.y)]
    const capAround = (e: { x: number; y: number }, o: { x: number; y: number }, d: { x: number; y: number }, outward: boolean) => {
        // From the outer corner to the inner one (arm 1), or back (arm 2).
        const fromN = outward ? o : { x: -o.x, y: -o.y }
        const toN = outward ? { x: -o.x, y: -o.y } : o
        if (cap === "round") {
            const a0 = Math.atan2(fromN.y, fromN.x)
            let a1 = Math.atan2(toN.y, toN.x)
            // Always the half turn that passes through the arm's own direction.
            const ad = Math.atan2(d.y, d.x)
            const norm = (t: number) => ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
            a1 = norm(ad - a0) <= Math.PI ? a0 + Math.PI : a0 - Math.PI
            arcTo(out, e.x, e.y, h, a0, a1)
            return
        }
        if (cap === "square") {
            out.push(pt(e.x + h * fromN.x + h * d.x, e.y + h * fromN.y + h * d.y))
            out.push(pt(e.x + h * toN.x + h * d.x, e.y + h * toN.y + h * d.y))
        }
        out.push(pt(e.x + h * toN.x, e.y + h * toN.y))
    }
    capAround(e1, o1, d1, true)
    out.push(pt(-h / s, 0))                                  // the inner notch
    out.push(pt(e2.x - h * o2.x, e2.y - h * o2.y))
    capAround(e2, o2, d2, false)
    out.push(pt(h * o2.x, h * o2.y))                         // arm 2's outer edge at the tip
    if (join === "miter") {
        out.push(pt(h / s, 0))
        out.push(pt(h * o1.x, h * o1.y))
    } else if (join === "round") {
        arcTo(out, 0, 0, h, Math.atan2(o2.y, o2.x), Math.atan2(o1.y, o1.x))
    } else {
        out.push(pt(h * o1.x, h * o1.y))
    }
    return out
}

function triangleOutline(w: number): Local[] {
    const L = TRIANGLE_LENGTH * w, H = TRIANGLE_HALF_WIDTH * w
    return [pt(0, 0), pt(-L, H), pt(-L, -H)]
}

function dotOutline(w: number): Local[] {
    const r = DOT_RADIUS * w
    const out: Local[] = [pt(r, 0)]
    // Three quarters, then the closing quarter rides the first point's handle.
    arcTo(out, 0, 0, r, 0, (3 * Math.PI) / 2)
    const k = (4 / 3) * Math.tan(Math.PI / 8) * r
    out[out.length - 1].outDx = k
    out[out.length - 1].outDy = 0
    out[0].inDx = 0
    out[0].inDy = -k
    return out
}
