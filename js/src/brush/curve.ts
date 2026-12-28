// Pressure response curve: a monotone cubic Hermite (Fritsch-Carlson) through
// the points. Unlike Catmull-Rom it never overshoots, so the output stays in
// [0,1] between handles. Per-dab spline evaluation is too slow in QuickJS at
// ~20k dabs/sec, so callers bake a LUT once per stroke.

import type { CurvePoint } from "./types"

// Indistinguishable from the analytic spline at pressure precision.
const LUT_SIZE = 256

function isIdentity(points: readonly CurvePoint[]): boolean {
    return points.length === 2
        && points[0].x === 0 && points[0].y === 0
        && points[1].x === 1 && points[1].y === 1
}

/** Sorted by x, first of each duplicate x kept: a vertical pair divides by
 *  zero in the secant. */
function sanitize(points: readonly CurvePoint[]): CurvePoint[] {
    const sorted = [...points].sort((a, b) => a.x - b.x)
    const out: CurvePoint[] = []
    for (const p of sorted) {
        if (out.length > 0 && Math.abs(p.x - out[out.length - 1].x) < 1e-9) continue
        out.push({ x: p.x, y: p.y })
    }
    return out
}

/** `points` sanitized (sorted, unique x), length >= 2. Per-dab callers use
 *  the LUT instead. */
export function evalCurve(points: readonly CurvePoint[], x: number): number {
    const n = points.length
    const cx = Math.max(0, Math.min(1, x))
    if (cx <= points[0].x) return clamp01(points[0].y)
    if (cx >= points[n - 1].x) return clamp01(points[n - 1].y)

    const dx: number[] = new Array(n - 1)
    const slope: number[] = new Array(n - 1)
    for (let i = 0; i < n - 1; i++) {
        dx[i] = points[i + 1].x - points[i].x
        slope[i] = (points[i + 1].y - points[i].y) / dx[i]
    }

    // Fritsch-Carlson: average the neighbouring secants, then clamp so each
    // segment stays monotone.
    const m: number[] = new Array(n)
    m[0] = slope[0]
    m[n - 1] = slope[n - 2]
    for (let i = 1; i < n - 1; i++) {
        if (slope[i - 1] * slope[i] <= 0) {
            m[i] = 0 // local extremum
        } else {
            m[i] = (slope[i - 1] + slope[i]) / 2
        }
    }
    for (let i = 0; i < n - 1; i++) {
        if (slope[i] === 0) {
            m[i] = 0
            m[i + 1] = 0
            continue
        }
        const a = m[i] / slope[i]
        const b = m[i + 1] / slope[i]
        const h = a * a + b * b
        if (h > 9) {
            const t = 3 / Math.sqrt(h)
            m[i] = t * a * slope[i]
            m[i + 1] = t * b * slope[i]
        }
    }

    let i = 0
    while (i < n - 1 && cx > points[i + 1].x) i++
    const h = dx[i]
    const t = (cx - points[i].x) / h
    const t2 = t * t
    const t3 = t2 * t
    const h00 = 2 * t3 - 3 * t2 + 1
    const h10 = t3 - 2 * t2 + t
    const h01 = -2 * t3 + 3 * t2
    const h11 = t3 - t2
    const y = h00 * points[i].y + h10 * h * m[i] + h01 * points[i + 1].y + h11 * h * m[i + 1]
    return clamp01(y)
}

/** null for identity or unusable points: callers then pass the input through
 *  unchanged, so brushes without a curve stay byte-identical. */
export function buildCurveLUT(points: readonly CurvePoint[] | undefined): Float32Array | null {
    if (!points || points.length < 2) return null
    if (isIdentity(points)) return null
    const pts = sanitize(points)
    if (pts.length < 2 || isIdentity(pts)) return null
    const lut = new Float32Array(LUT_SIZE)
    for (let i = 0; i < LUT_SIZE; i++) {
        lut[i] = evalCurve(pts, i / (LUT_SIZE - 1))
    }
    return lut
}

export function sampleCurveLUT(lut: Float32Array, x: number): number {
    const c = Math.max(0, Math.min(1, x))
    const f = c * (lut.length - 1)
    const i = Math.floor(f)
    if (i >= lut.length - 1) return lut[lut.length - 1]
    const frac = f - i
    return lut[i] * (1 - frac) + lut[i + 1] * frac
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v
}
