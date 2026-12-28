// Lottie property sampling, shared by the importer and its group reading
// (#995): a property's keys, its value at a frame (eases, holds, legacy end
// markers, spatial tangents walked at constant speed), and its key times.

import { cubicBezierEase } from "../pipeline-core"
import type { KeyEase } from "../node-types"
import type { LottieKeyframe, LottieProperty } from "./types"

export const num = (v: unknown, fallback: number): number => (typeof v === "number" && isFinite(v) ? v : fallback)
export const vec = (v: unknown): number[] => Array.isArray(v) ? v.map(n => num(n, 0)) : typeof v === "number" ? [v] : []

export function isAnimated<V>(p: LottieProperty<V> | undefined): boolean {
    if (!p) return false
    if (p.s && (p.x || p.y)) return isAnimated(p.x) || isAnimated(p.y)
    return p.a === 1 || (Array.isArray(p.k) && p.k.length > 0 && typeof (p.k as unknown[])[0] === "object" && (p.k as LottieKeyframe<V>[])[0] !== null && "t" in ((p.k as LottieKeyframe<V>[])[0] as object))
}

/** The keyframes of an animated property (empty for static). */
export function keyframesOf<V>(p: LottieProperty<V> | undefined): LottieKeyframe<V>[] {
    if (!p || !isAnimated(p)) return []
    return (p.k as LottieKeyframe<V>[]).filter(k => k && typeof k.t === "number")
}

export function segmentEase<V>(k: LottieKeyframe<V>): KeyEase | undefined {
    if (k.h === 1) return { kind: "hold" }
    const ox = vec(k.o?.x)[0], oy = vec(k.o?.y)[0], ix = vec(k.i?.x)[0], iy = vec(k.i?.y)[0]
    if ([ox, oy, ix, iy].some(n => n === undefined || !isFinite(n))) return { kind: "linear" }
    if (ox === 0 && oy === 0 && ix === 1 && iy === 1) return { kind: "linear" }
    return { kind: "bezier", x1: ox, y1: oy, x2: ix, y2: iy }
}

/** Sample a numeric-vector property at a FRAME time. */
export function sampleVec(p: LottieProperty | undefined, frame: number, fallback: number[]): number[] {
    if (!p) return fallback
    if (p.s && (p.x || p.y)) {
        return [sampleVec(p.x as LottieProperty | undefined, frame, [fallback[0] ?? 0])[0], sampleVec(p.y as LottieProperty | undefined, frame, [fallback[1] ?? 0])[0]]
    }
    if (!isAnimated(p)) return vec(p.k).length > 0 ? vec(p.k) : fallback
    const keys = keyframesOf(p)
    if (keys.length === 0) return fallback
    // A key without `s` is the legacy END marker: its value is the previous
    // key's `e`. Reading the previous key's start would put the layer back
    // at its first pose on the last frame.
    const valueOf = (k: LottieKeyframe, prev?: LottieKeyframe): number[] => vec(k.s ?? prev?.e ?? k.e)
    if (frame <= keys[0].t) return valueOf(keys[0])
    for (let i = 0; i < keys.length - 1; i++) {
        const k0 = keys[i], k1 = keys[i + 1]
        if (frame < k0.t || frame >= k1.t) continue
        const a = valueOf(k0, keys[i - 1])
        const b = k1.s !== undefined ? vec(k1.s) : vec(k0.e)
        if (b.length === 0) return a
        const span = k1.t - k0.t
        let s = span > 0 ? (frame - k0.t) / span : 1
        const ease = segmentEase(k0)
        if (ease?.kind === "hold") s = 0
        else if (ease?.kind === "bezier") s = cubicBezierEase(ease.x1, ease.y1, ease.x2, ease.y2)(s)
        // Spatial position: the segment is a cubic through s + to and e + ti,
        // walked at constant SPEED (lottie-web's arc-length tables), not at
        // the parameter. Without the tangents the point would run the chord.
        const to = vec(k0.to), ti = vec(k0.ti)
        if (a.length >= 2 && (to.some(v => v !== 0) || ti.some(v => v !== 0))) {
            const p1 = [a[0] + (to[0] ?? 0), a[1] + (to[1] ?? 0)], p2 = [(b[0] ?? a[0]) + (ti[0] ?? 0), (b[1] ?? a[1]) + (ti[1] ?? 0)]
            const at = (u: number) => { const m = 1 - u; return [m * m * m * a[0] + 3 * m * m * u * p1[0] + 3 * m * u * u * p2[0] + u * u * u * (b[0] ?? a[0]), m * m * m * a[1] + 3 * m * m * u * p1[1] + 3 * m * u * u * p2[1] + u * u * u * (b[1] ?? a[1])] }
            const N = 32, len: number[] = [0]
            let prev = at(0)
            for (let i = 1; i <= N; i++) { const q = at(i / N); len.push(len[i - 1] + Math.hypot(q[0] - prev[0], q[1] - prev[1])); prev = q }
            const target = s * len[N]
            let u = s
            if (len[N] > 0) { let i = 1; while (i < N && len[i] < target) i++; const seg = len[i] - len[i - 1]; u = (i - 1 + (seg > 0 ? (target - len[i - 1]) / seg : 0)) / N }
            const q = at(u)
            return a.map((av, j) => (j < 2 ? q[j] : av + ((b[j] ?? av) - av) * s))
        }
        return a.map((av, j) => av + ((b[j] ?? av) - av) * s)
    }
    const last = keys[keys.length - 1]
    return valueOf(last, keys[keys.length - 2])
}

export const sampleNum = (p: LottieProperty<number> | undefined, frame: number, fallback: number): number =>
    sampleVec(p as LottieProperty | undefined, frame, [fallback])[0] ?? fallback

/** Frame times at which a property has keys (empty when static). */
export function keyFrames<V>(p: LottieProperty<V> | undefined): number[] {
    if (!p) return []
    if (p.s && (p.x || p.y)) return [...keyFrames(p.x), ...keyFrames(p.y)]
    return keyframesOf(p).map(k => k.t)
}
