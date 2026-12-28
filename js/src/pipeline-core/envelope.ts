import type { EnvelopePoint } from "./types"
// Envelope sampling (#448): linear between t-sorted points, HOLD before the
// first and after the last. Shared by clip gain envelopes (volumeAtTime) and
// the Curve node (#466) so the two cannot drift.

const EPS = 1e-9

/** Writes `v` at `t`, replacing the point within `eps` of it, else inserting
 *  sorted: THE RULE's primitive (#467), a keyed control writes at the
 *  playhead. Returns a new array. */
export function setEnvelopePointAt(
    pts: readonly EnvelopePoint[],
    t: number,
    v: number,
    eps = 1e-6,
): EnvelopePoint[] {
    const i = pts.findIndex(p => Math.abs(p.t - t) <= eps)
    if (i >= 0) return pts.map((p, j) => (j === i ? { t: p.t, v } : p))
    return [...pts, { t, v }].sort((a, b) => a.t - b.t)
}

/** `fallback` with no points. Points must be t-sorted (editors sanitize on
 *  commit). */
export function sampleEnvelope(
    pts: readonly EnvelopePoint[] | undefined,
    t: number,
    fallback = 0,
): number {
    if (!pts || pts.length === 0) return fallback
    if (t <= pts[0].t) return pts[0].v
    const last = pts[pts.length - 1]
    if (t >= last.t) return last.v
    for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], b = pts[i + 1]
        if (t >= a.t && t <= b.t) {
            const span = b.t - a.t
            return span <= EPS ? b.v : a.v + (b.v - a.v) * ((t - a.t) / span)
        }
    }
    return last.v
}
