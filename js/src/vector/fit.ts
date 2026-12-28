// Freehand -> editable cubic-bezier fit.
//
// This is the one genuinely new algorithm the vector domain needs (#350): turn
// a dense run of pointer samples into a sparse, editable set of cubic anchors.
// Everything else (rendering, hit-testing, tessellation) already ships natively.
//
// Approach:
//   1. Dedupe samples closer than `minSampleDistance` (Schneider needs distinct
//      points with non-zero chord length).
//   2. Detect hard corners via Douglas-Peucker feature points + a turn-angle
//      threshold, so an intentional sharp corner (a freehand rectangle, an L)
//      is preserved instead of rounded.
//   3. Fit each corner-bounded run with Schneider's least-squares cubic fit
//      (Graphics Gems, Philip J. Schneider 1990), recursively subdividing at the
//      worst-error sample until every cubic is within `errorTolerance`.
//   4. Stitch the cubics into a VectorAnchor[] with relative in/out handles;
//      run-boundary joins are marked `corner: true`.
//
// The fit runs ONCE per committed stroke (not per frame), so the per-sample
// sqrt/Newton cost is irrelevant; what matters is bounded anchor counts (a
// filled freehand path with hundreds of vertices is the documented ~400ms/frame
// tessellator trap - see node-graph/penStrokes.ts).

import type { VectorAnchor } from "../graph-model"
import type { FitOptions, Point } from "./types"

const DEFAULT_OPTIONS: Required<FitOptions> = {
    errorTolerance: 2.5,
    cornerAngleThreshold: 1.0,
    minSampleDistance: 0.75,
}

const MAX_REPARAM_ITERATIONS = 4

// Internal alias for the public Point shape (keeps the math terse below).
type Pt = Point

/** A cubic bezier segment: [start, controlOut, controlIn, end]. */
type Cubic = [Pt, Pt, Pt, Pt]

// tiny 2D vector helpers (local, to keep the vector domain self-contained)

const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y })
const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y })
const scale = (a: Pt, s: number): Pt => ({ x: a.x * s, y: a.y * s })
const dot = (a: Pt, b: Pt): number => a.x * b.x + a.y * b.y
const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y)

function normalize(a: Pt): Pt {
    const len = Math.hypot(a.x, a.y)
    return len > 1e-12 ? { x: a.x / len, y: a.y / len } : { x: 0, y: 0 }
}

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v
}

// Public entry point

/**
 * Fit a freehand sample run to editable cubic anchors. Returns world-space
 * anchors with relative handles. `closed` is honored by the caller (we always
 * fit the open run; the closing segment is implied by VectorPath.closed).
 */
export function fitAnchors(
    input: ReadonlyArray<Pt>,
    options?: FitOptions,
): VectorAnchor[] {
    const opts = { ...DEFAULT_OPTIONS, ...options }
    const pts = dedupe(input, opts.minSampleDistance)

    if (pts.length === 0) return []
    if (pts.length === 1) return [pointAnchor(pts[0])]
    if (pts.length === 2) {
        const segs: Cubic[] = []
        fitCubic(pts, 0, 1, leftTangent(pts, 0), rightTangent(pts, 1), opts.errorTolerance, segs)
        return segmentsToAnchors(segs, new Set())
    }

    // Corner-bounded runs: [0, ...corners, n-1].
    const corners = detectCorners(pts, opts.errorTolerance, opts.cornerAngleThreshold)
    const splits = [0, ...corners, pts.length - 1]

    const segments: Cubic[] = []
    const cornerJoins = new Set<number>() // segment index k => join after seg k is a corner
    for (let s = 0; s < splits.length - 1; s++) {
        const a = splits[s]
        const b = splits[s + 1]
        const runSegs: Cubic[] = []
        fitCubic(pts, a, b, leftTangent(pts, a), rightTangent(pts, b), opts.errorTolerance, runSegs)
        for (const seg of runSegs) segments.push(seg)
        // Every run except the last ends at a hard corner shared with the next run.
        if (s < splits.length - 2 && segments.length > 0) {
            cornerJoins.add(segments.length - 1)
        }
    }

    return segmentsToAnchors(segments, cornerJoins)
}

// Preprocessing

function dedupe(input: ReadonlyArray<Pt>, minDist: number): Pt[] {
    const out: Pt[] = []
    for (const p of input) {
        if (out.length === 0 || dist(out[out.length - 1], p) >= minDist) {
            out.push({ x: p.x, y: p.y })
        }
    }
    return out
}

function pointAnchor(p: Pt): VectorAnchor {
    return { x: p.x, y: p.y, inDx: 0, inDy: 0, outDx: 0, outDy: 0, corner: true }
}

// Corner detection (Douglas-Peucker feature points + turn-angle threshold)

function detectCorners(pts: Pt[], epsilon: number, angleThreshold: number): number[] {
    const feature = simplifyIndices(pts, epsilon)
    const corners: number[] = []
    for (let j = 1; j < feature.length - 1; j++) {
        const prev = pts[feature[j - 1]]
        const cur = pts[feature[j]]
        const next = pts[feature[j + 1]]
        const d1 = normalize(sub(cur, prev))
        const d2 = normalize(sub(next, cur))
        const turn = Math.acos(clamp(dot(d1, d2), -1, 1))
        if (turn >= angleThreshold) corners.push(feature[j])
    }
    return corners
}

/** Douglas-Peucker simplification returning indices into `pts` (keeps endpoints). */
function simplifyIndices(pts: Pt[], epsilon: number): number[] {
    const n = pts.length
    if (n < 3) {
        const all: number[] = []
        for (let i = 0; i < n; i++) all.push(i)
        return all
    }
    const keep = new Array<boolean>(n).fill(false)
    keep[0] = true
    keep[n - 1] = true

    // Iterative stack to avoid deep recursion on long strokes.
    const stack: Array<[number, number]> = [[0, n - 1]]
    while (stack.length > 0) {
        const [a, b] = stack.pop()!
        let maxD = 0
        let maxI = -1
        for (let i = a + 1; i < b; i++) {
            const d = perpDistance(pts[i], pts[a], pts[b])
            if (d > maxD) {
                maxD = d
                maxI = i
            }
        }
        if (maxI >= 0 && maxD > epsilon) {
            keep[maxI] = true
            stack.push([a, maxI])
            stack.push([maxI, b])
        }
    }

    const out: number[] = []
    for (let i = 0; i < n; i++) if (keep[i]) out.push(i)
    return out
}

function perpDistance(p: Pt, a: Pt, b: Pt): number {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len2 = dx * dx + dy * dy
    if (len2 < 1e-12) return dist(p, a)
    const cross = (p.x - a.x) * dy - (p.y - a.y) * dx
    return Math.abs(cross) / Math.sqrt(len2)
}

// Schneider cubic fit

function leftTangent(pts: Pt[], end: number): Pt {
    return normalize(sub(pts[end + 1], pts[end]))
}

function rightTangent(pts: Pt[], end: number): Pt {
    return normalize(sub(pts[end - 1], pts[end]))
}

function centerTangent(pts: Pt[], center: number): Pt {
    const v1 = sub(pts[center - 1], pts[center])
    const v2 = sub(pts[center], pts[center + 1])
    return normalize({ x: (v1.x + v2.x) / 2, y: (v1.y + v2.y) / 2 })
}

/**
 * Recursively fit the sample run pts[first..last] to one-or-more cubics, each
 * within `error`, appending them to `out`. `tHat1`/`tHat2` are the unit
 * tangents at the run's endpoints (pointing into the run).
 */
function fitCubic(
    pts: Pt[],
    first: number,
    last: number,
    tHat1: Pt,
    tHat2: Pt,
    error: number,
    out: Cubic[],
): void {
    const nPts = last - first + 1

    if (nPts === 2) {
        const d = dist(pts[last], pts[first]) / 3
        const p0 = pts[first]
        const p3 = pts[last]
        out.push([p0, add(p0, scale(tHat1, d)), add(p3, scale(tHat2, d)), p3])
        return
    }

    let u = chordLengthParameterize(pts, first, last)
    let bez = generateBezier(pts, first, last, u, tHat1, tHat2)
    let result = computeMaxError(pts, first, last, bez, u)

    if (result.maxError < error) {
        out.push(bez)
        return
    }

    // Close enough: try a few Newton-Raphson reparameterizations before splitting.
    if (result.maxError < error * 4) {
        for (let i = 0; i < MAX_REPARAM_ITERATIONS; i++) {
            const uPrime = reparameterize(pts, first, last, u, bez)
            bez = generateBezier(pts, first, last, uPrime, tHat1, tHat2)
            result = computeMaxError(pts, first, last, bez, uPrime)
            if (result.maxError < error) {
                out.push(bez)
                return
            }
            u = uPrime
        }
    }

    // Still too far: split at the worst sample and recurse.
    const tHatCenter = centerTangent(pts, result.splitPoint)
    fitCubic(pts, first, result.splitPoint, tHat1, tHatCenter, error, out)
    fitCubic(pts, result.splitPoint, last, scale(tHatCenter, -1), tHat2, error, out)
}

/** Least-squares fit for the two handle lengths along the fixed endpoint tangents. */
function generateBezier(
    pts: Pt[],
    first: number,
    last: number,
    u: number[],
    tHat1: Pt,
    tHat2: Pt,
): Cubic {
    const nPts = last - first + 1
    const p0 = pts[first]
    const p3 = pts[last]

    let c00 = 0
    let c01 = 0
    let c11 = 0
    let x0 = 0
    let x1 = 0

    for (let i = 0; i < nPts; i++) {
        const ui = u[i]
        const omu = 1 - ui
        const b0 = omu * omu * omu
        const b1 = 3 * ui * omu * omu
        const b2 = 3 * ui * ui * omu
        const b3 = ui * ui * ui

        const a0 = scale(tHat1, b1)
        const a1 = scale(tHat2, b2)

        c00 += dot(a0, a0)
        c01 += dot(a0, a1)
        c11 += dot(a1, a1)

        // tmp = sample - (the part of the bezier fixed by the endpoints)
        const fixed = add(scale(p0, b0 + b1), scale(p3, b2 + b3))
        const tmp = sub(pts[first + i], fixed)

        x0 += dot(a0, tmp)
        x1 += dot(a1, tmp)
    }

    const det = c00 * c11 - c01 * c01
    let alpha1 = 0
    let alpha2 = 0
    if (Math.abs(det) > 1e-12) {
        alpha1 = (x0 * c11 - c01 * x1) / det
        alpha2 = (c00 * x1 - x0 * c01) / det
    }

    // Negative/degenerate handle lengths: fall back to the Wu-Barsky heuristic
    // (handles at 1/3 of the chord), which is well-behaved for short runs.
    const segLength = dist(p3, p0)
    const epsilon = 1e-6 * segLength
    if (alpha1 < epsilon || alpha2 < epsilon) {
        const d = segLength / 3
        return [p0, add(p0, scale(tHat1, d)), add(p3, scale(tHat2, d)), p3]
    }

    return [p0, add(p0, scale(tHat1, alpha1)), add(p3, scale(tHat2, alpha2)), p3]
}

function chordLengthParameterize(pts: Pt[], first: number, last: number): number[] {
    const u: number[] = [0]
    for (let i = first + 1; i <= last; i++) {
        u.push(u[u.length - 1] + dist(pts[i], pts[i - 1]))
    }
    const total = u[u.length - 1] || 1
    for (let i = 0; i < u.length; i++) u[i] /= total
    return u
}

function reparameterize(pts: Pt[], first: number, last: number, u: number[], bez: Cubic): number[] {
    const out: number[] = []
    for (let i = first; i <= last; i++) {
        out.push(newtonRaphson(bez, pts[i], u[i - first]))
    }
    return out
}

/** One Newton-Raphson step toward the closest-parameter on `bez` for `p`. */
function newtonRaphson(bez: Cubic, p: Pt, u: number): number {
    // First and second derivative control points.
    const q1: Pt[] = []
    for (let i = 0; i <= 2; i++) q1.push(scale(sub(bez[i + 1], bez[i]), 3))
    const q2: Pt[] = []
    for (let i = 0; i <= 1; i++) q2.push(scale(sub(q1[i + 1], q1[i]), 2))

    const qu = evalBezier(bez, u)
    const q1u = evalBezier2(q1, u)
    const q2u = lerp(q2[0], q2[1], u)

    const num = (qu.x - p.x) * q1u.x + (qu.y - p.y) * q1u.y
    const den = q1u.x * q1u.x + q1u.y * q1u.y + (qu.x - p.x) * q2u.x + (qu.y - p.y) * q2u.y
    if (Math.abs(den) < 1e-12) return u
    return u - num / den
}

function computeMaxError(
    pts: Pt[],
    first: number,
    last: number,
    bez: Cubic,
    u: number[],
): { maxError: number; splitPoint: number } {
    let maxError = 0
    let splitPoint = first + Math.floor((last - first) / 2)
    for (let i = first + 1; i < last; i++) {
        const onCurve = evalBezier(bez, u[i - first])
        const d = dist(onCurve, pts[i])
        if (d >= maxError) {
            maxError = d
            splitPoint = i
        }
    }
    return { maxError, splitPoint }
}

const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

/** Evaluate a cubic via de Casteljau. */
function evalBezier(c: Cubic, t: number): Pt {
    const ab = lerp(c[0], c[1], t)
    const bc = lerp(c[1], c[2], t)
    const cd = lerp(c[2], c[3], t)
    const abc = lerp(ab, bc, t)
    const bcd = lerp(bc, cd, t)
    return lerp(abc, bcd, t)
}

/** Evaluate a quadratic (3 control points) via de Casteljau. */
function evalBezier2(c: Pt[], t: number): Pt {
    const ab = lerp(c[0], c[1], t)
    const bc = lerp(c[1], c[2], t)
    return lerp(ab, bc, t)
}

// Cubic segments -> VectorAnchor[]

function segmentsToAnchors(segments: Cubic[], cornerJoins: Set<number>): VectorAnchor[] {
    const m = segments.length
    if (m === 0) return []

    const anchors: VectorAnchor[] = []

    // First anchor: out-handle from the first segment's first control point.
    const s0 = segments[0]
    anchors.push({
        x: s0[0].x,
        y: s0[0].y,
        inDx: 0,
        inDy: 0,
        outDx: s0[1].x - s0[0].x,
        outDy: s0[1].y - s0[0].y,
    })

    for (let k = 0; k < m; k++) {
        const seg = segments[k]
        const point = seg[3]
        const inDx = seg[2].x - point.x
        const inDy = seg[2].y - point.y
        const isCorner = cornerJoins.has(k)

        if (k === m - 1) {
            anchors.push({
                x: point.x,
                y: point.y,
                inDx,
                inDy,
                outDx: 0,
                outDy: 0,
                ...(isCorner ? { corner: true } : {}),
            })
        } else {
            const next = segments[k + 1]
            anchors.push({
                x: point.x,
                y: point.y,
                inDx,
                inDy,
                outDx: next[1].x - point.x,
                outDy: next[1].y - point.y,
                ...(isCorner ? { corner: true } : {}),
            })
        }
    }

    return anchors
}
