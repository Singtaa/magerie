// Cubic-bezier easing (Frame Keyframes, #631). The CSS `cubic-bezier(x1, y1,
// x2, y2)` form: a curve from (0,0) to (1,1) whose x is time progress and y is
// value progress. x is solved with Newton-Raphson and a bisection fallback
// (the standard WebKit UnitBezier approach); y is NOT clamped, so a handle with
// y > 1 or y < 0 overshoots - that is how bounce and anticipation are authored
// in every keyframe tool, and how Lottie / Rive files express them.
//
// No allocation on the hot path once a curve is built.

import type { KeyEase } from "../node-types"
import type { EaseFn } from "./types"

const NEWTON_ITERATIONS = 8
const NEWTON_MIN_SLOPE = 0.001
const SUBDIVISION_PRECISION = 1e-7
const SUBDIVISION_MAX_ITERATIONS = 24

function a(a1: number, a2: number): number { return 1 - 3 * a2 + 3 * a1 }
function b(a1: number, a2: number): number { return 3 * a2 - 6 * a1 }
function c(a1: number): number { return 3 * a1 }

/** The bezier polynomial for one axis at parameter u. */
function calc(u: number, a1: number, a2: number): number {
    return ((a(a1, a2) * u + b(a1, a2)) * u + c(a1)) * u
}

function slope(u: number, a1: number, a2: number): number {
    return 3 * a(a1, a2) * u * u + 2 * b(a1, a2) * u + c(a1)
}

/** x1/x2 are clamped to [0, 1] (a curve must be a function of time); y is
 *  free. */
export function cubicBezierEase(x1: number, y1: number, x2: number, y2: number): EaseFn {
    const cx1 = Math.max(0, Math.min(1, x1))
    const cx2 = Math.max(0, Math.min(1, x2))
    // Both control points on the diagonal: linear.
    if (cx1 === y1 && cx2 === y2) return (x: number) => x

    const solveU = (x: number): number => {
        // Newton first: fast where the slope is healthy.
        let u = x
        for (let i = 0; i < NEWTON_ITERATIONS; i++) {
            const s = slope(u, cx1, cx2)
            if (Math.abs(s) < NEWTON_MIN_SLOPE) break
            const err = calc(u, cx1, cx2) - x
            if (Math.abs(err) < SUBDIVISION_PRECISION) return u
            u -= err / s
        }
        // Bisection fallback: always converges on [0, 1].
        let lo = 0
        let hi = 1
        u = x
        for (let i = 0; i < SUBDIVISION_MAX_ITERATIONS; i++) {
            const err = calc(u, cx1, cx2) - x
            if (Math.abs(err) < SUBDIVISION_PRECISION) break
            if (err > 0) hi = u
            else lo = u
            u = (lo + hi) / 2
        }
        return u
    }

    return (x: number) => {
        if (x <= 0) return 0
        if (x >= 1) return 1
        return calc(solveU(x), y1, y2)
    }
}

/** The tool-wide default for a new segment (every reference tool's default). */
export const EASE_IN_OUT: KeyEase = { kind: "bezier", x1: 0.42, y1: 0, x2: 0.58, y2: 1 }

const easeCache = new Map<string, EaseFn>()

/** Progress 0..1 (unclamped for overshooting beziers) for a segment easing. */
export function easeProgress(ease: KeyEase | undefined, p: number): number {
    const e = ease ?? EASE_IN_OUT
    switch (e.kind) {
        case "linear": return p <= 0 ? 0 : p >= 1 ? 1 : p
        case "hold": return p >= 1 ? 1 : 0
        case "bezier": {
            const key = `${e.x1},${e.y1},${e.x2},${e.y2}`
            let fn = easeCache.get(key)
            if (!fn) {
                fn = cubicBezierEase(e.x1, e.y1, e.x2, e.y2)
                // Bounded cache: authored curves are few; imports can be many.
                if (easeCache.size > 512) easeCache.clear()
                easeCache.set(key, fn)
            }
            return fn(p)
        }
    }
}
