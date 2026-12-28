// Trim path (Frame Keyframes v2, #635): cut a VectorPath to an arc-length
// range, the "draw-on" move every vector-animation tool documents first.
//
// `start` / `end` are fractions of each contour's length (0..1), `offset`
// is in turns; the trimmed range is [start + offset, end + offset] wrapped
// onto the contour, so an offset sweep walks a fixed-length window around a
// closed shape (After Effects / Lottie "Trim Paths", individual mode: every
// contour is trimmed on its own). The result is OPEN geometry (a trimmed
// closed contour becomes an arc); the identity trim returns the input.
//
// Arc length is measured on a flattening of each cubic (32 samples), which
// is what a renderer does too, so the cut lands where the stroke visually
// ends. Splitting a cubic uses de Casteljau, so the pieces are exact.

import type { VectorAnchor, TrimValue } from "../graph-model"
import type { TrimmedPath } from "./types"

export function isIdentityTrim(t: TrimValue | undefined): boolean {
    if (!t) return true
    // A full range is the whole contour whatever the offset (a rotated
    // start on a closed loop draws the same stroke).
    return t.start <= 0 && t.end >= 1
}

type P = { x: number; y: number }
export interface Cubic { p0: P; c1: P; c2: P; p3: P; length: number; table: number[] }

const SAMPLES = 32

function cubicAt(c: Cubic, t: number): P {
    const mt = 1 - t
    const a = mt * mt * mt, b = 3 * mt * mt * t, cc = 3 * mt * t * t, d = t * t * t
    return { x: a * c.p0.x + b * c.c1.x + cc * c.c2.x + d * c.p3.x, y: a * c.p0.y + b * c.c1.y + cc * c.c2.y + d * c.p3.y }
}

function makeCubic(a: VectorAnchor, b: VectorAnchor): Cubic {
    const c: Cubic = { p0: { x: a.x, y: a.y }, c1: { x: a.x + a.outDx, y: a.y + a.outDy }, c2: { x: b.x + b.inDx, y: b.y + b.inDy }, p3: { x: b.x, y: b.y }, length: 0, table: [0] }
    let prev = c.p0
    for (let i = 1; i <= SAMPLES; i++) {
        const p = cubicAt(c, i / SAMPLES)
        c.length += Math.hypot(p.x - prev.x, p.y - prev.y)
        c.table.push(c.length)
        prev = p
    }
    return c
}

/** Parameter t at which the cubic has covered `dist` of its length. */
function tAtLength(c: Cubic, dist: number): number {
    if (c.length <= 0) return 0
    if (dist <= 0) return 0
    if (dist >= c.length) return 1
    let lo = 0, hi = SAMPLES
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1
        if (c.table[mid] <= dist) lo = mid
        else hi = mid
    }
    const seg = c.table[hi] - c.table[lo]
    const f = seg > 0 ? (dist - c.table[lo]) / seg : 0
    return (lo + f) / SAMPLES
}

/** de Casteljau split into [0,t] and [t,1]. */
function split(c: Cubic, t: number): [Cubic, Cubic] {
    const lerp = (a: P, b: P) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
    const p01 = lerp(c.p0, c.c1), p12 = lerp(c.c1, c.c2), p23 = lerp(c.c2, c.p3)
    const p012 = lerp(p01, p12), p123 = lerp(p12, p23)
    const m = lerp(p012, p123)
    const left: Cubic = { p0: c.p0, c1: p01, c2: p012, p3: m, length: 0, table: [] }
    const right: Cubic = { p0: m, c1: p123, c2: p23, p3: c.p3, length: 0, table: [] }
    return [left, right]
}

/** The sub-curve of `c` between length fractions a..b of the cubic. */
function slice(c: Cubic, ta: number, tb: number): Cubic {
    if (ta <= 0 && tb >= 1) return c
    let cur = c
    if (tb < 1) cur = split(cur, tb)[0]
    if (ta > 0) {
        const t2 = tb < 1 ? (tb > 0 ? ta / tb : 0) : ta
        cur = split(cur, t2)[1]
    }
    return cur
}

/** Cubics of one contour (the closing segment included for closed paths). */
function contourCubics(anchors: readonly VectorAnchor[], closed: boolean): Cubic[] {
    const out: Cubic[] = []
    for (let i = 0; i < anchors.length - 1; i++) out.push(makeCubic(anchors[i], anchors[i + 1]))
    if (closed && anchors.length > 1) out.push(makeCubic(anchors[anchors.length - 1], anchors[0]))
    return out
}

/** Anchors for a run of cubics that share endpoints. */
function cubicsToAnchors(cs: readonly Cubic[]): VectorAnchor[] {
    if (cs.length === 0) return []
    const out: VectorAnchor[] = []
    for (let i = 0; i < cs.length; i++) {
        const c = cs[i]
        const prev = cs[i - 1]
        out.push({
            x: c.p0.x, y: c.p0.y,
            inDx: prev ? prev.c2.x - prev.p3.x : 0, inDy: prev ? prev.c2.y - prev.p3.y : 0,
            outDx: c.c1.x - c.p0.x, outDy: c.c1.y - c.p0.y,
        })
    }
    const last = cs[cs.length - 1]
    out.push({ x: last.p3.x, y: last.p3.y, inDx: last.c2.x - last.p3.x, inDy: last.c2.y - last.p3.y, outDx: 0, outDy: 0 })
    return out
}

/** Extract [a, b] (absolute lengths along the contour, a <= b) as anchors. */
function extractRange(cs: readonly Cubic[], a: number, b: number): VectorAnchor[] {
    if (b <= a) return []
    const pieces: Cubic[] = []
    let acc = 0
    for (const c of cs) {
        const s0 = acc, s1 = acc + c.length
        acc = s1
        if (s1 <= a || s0 >= b || c.length <= 0) continue
        const ta = a > s0 ? tAtLength(c, a - s0) : 0
        const tb = b < s1 ? tAtLength(c, b - s0) : 1
        if (tb <= ta) continue
        pieces.push(slice(c, ta, tb))
    }
    return cubicsToAnchors(pieces)
}

/**
 * Trim every contour of a path to the range. Returns open geometry with a
 * `newSubpath` flag on each contour start after the first; an empty range
 * yields no anchors (the member draws nothing). Identity returns the input
 * untouched (same array), so callers can skip re-emission.
 */
export function trimVectorPath(anchors: readonly VectorAnchor[], closed: boolean, trim: TrimValue): TrimmedPath {
    if (isIdentityTrim(trim)) return { anchors: anchors as VectorAnchor[], closed }
    const start = Math.max(0, Math.min(1, Math.min(trim.start, trim.end)))
    const end = Math.max(0, Math.min(1, Math.max(trim.start, trim.end)))
    const out: VectorAnchor[] = []
    // Split into contours (the importer's compound model).
    let contourStart = 0
    const contours: Array<readonly VectorAnchor[]> = []
    for (let i = 1; i <= anchors.length; i++) {
        if (i === anchors.length || anchors[i].newSubpath) { contours.push(anchors.slice(contourStart, i)); contourStart = i }
    }
    for (const contour of contours) {
        if (contour.length < 2) continue
        const cs = contourCubics(contour, closed)
        const total = cs.reduce((s, c) => s + c.length, 0)
        if (total <= 0 || end <= start) continue
        const off = trim.offset - Math.floor(trim.offset)
        const a = (start + off) % 1
        const bRaw = end + off
        // A window ending exactly on the seam ends at 1, not 0.
        const b = bRaw % 1 === 0 && bRaw > 0 ? 1 : bRaw % 1
        const full = end - start >= 1
        const pushPiece = (piece: VectorAnchor[]) => {
            if (piece.length < 2) return
            if (out.length > 0) piece[0] = { ...piece[0], newSubpath: true }
            out.push(...piece)
        }
        if (full) {
            // Whole contour, rotated to start at the offset: one open loop.
            if (closed && off > 0) {
                const cut = off * total
                pushPiece(cubicsToAnchors([...extractCubics(cs, cut, total), ...extractCubics(cs, 0, cut)]))
            } else {
                pushPiece(cubicsToAnchors(cs))
            }
            continue
        }
        if (a <= b) {
            pushPiece(extractRange(cs, a * total, b * total))
        } else if (closed) {
            // The window crosses the seam: one continuous arc.
            pushPiece(cubicsToAnchors([...extractCubics(cs, a * total, total), ...extractCubics(cs, 0, b * total)]))
        } else {
            pushPiece(extractRange(cs, a * total, total))
            pushPiece(extractRange(cs, 0, b * total))
        }
    }
    return { anchors: out, closed: false }
}

/** An OPEN contour's cubics with their lengths: what the line-end heads
 *  (markers.ts) cut and sample, on the same flattening the trim uses. */
export interface MeasuredContour {
    readonly cubics: readonly Cubic[]
    readonly length: number
}

export function measureOpenContour(contour: readonly VectorAnchor[]): MeasuredContour {
    const cubics = contourCubics(contour, false)
    return { cubics, length: cubics.reduce((s, c) => s + c.length, 0) }
}

/** The contour between arc lengths a..b, as anchors. */
export function sliceMeasured(mc: MeasuredContour, a: number, b: number): VectorAnchor[] {
    return extractRange(mc.cubics, a, b)
}

/** The point at arc length `dist`, clamped to the contour. */
export function pointAtLength(mc: MeasuredContour, dist: number): P {
    let acc = 0
    for (const c of mc.cubics) {
        if (c.length <= 0) continue
        if (dist <= acc + c.length) return cubicAt(c, tAtLength(c, dist - acc))
        acc += c.length
    }
    const last = mc.cubics[mc.cubics.length - 1]
    return last ? { ...last.p3 } : { x: 0, y: 0 }
}

function extractCubics(cs: readonly Cubic[], a: number, b: number): Cubic[] {
    const pieces: Cubic[] = []
    let acc = 0
    for (const c of cs) {
        const s0 = acc, s1 = acc + c.length
        acc = s1
        if (s1 <= a || s0 >= b || c.length <= 0) continue
        const ta = a > s0 ? tAtLength(c, a - s0) : 0
        const tb = b < s1 ? tAtLength(c, b - s0) : 1
        if (tb <= ta) continue
        pieces.push(slice(c, ta, tb))
    }
    return pieces
}
