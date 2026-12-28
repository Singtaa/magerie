import type { TrackCurve } from "./types"

/** Decades a "log" track from zero spans: its low end is max / 10^3. About
 *  Noise Scale's 3.7 (0.1..512), so the two drag alike. */
const FROM_ZERO_DECADES = 3

type Spread = "linear" | "log" | "logFromZero"

/** Log spacing needs a range at or above zero; a signed range stays linear. */
function spreadOf(min: number, max: number, curve: TrackCurve | undefined): Spread {
    if (curve !== "log" || !(max > min)) return "linear"
    if (min > 0) return "log"
    return min === 0 ? "logFromZero" : "linear"
}

/** A from-zero track is a log track over (lo .. max + lo), shifted down by
 *  lo: 0 at one end, max at the other, and each decade above lo the same
 *  length. */
function lowEnd(max: number): number {
    return max / Math.pow(10, FROM_ZERO_DECADES)
}

/** The value at a fraction (0..1) along a min..max track. On a "log" track
 *  each decade takes the same length, so a wide range (0.1..512, or 0..100
 *  from zero) keeps fine control at the low end. */
export function trackValueAt(min: number, max: number, curve: TrackCurve | undefined, fraction: number): number {
    const f = Math.max(0, Math.min(1, fraction))
    switch (spreadOf(min, max, curve)) {
        case "log": return min * Math.pow(max / min, f)
        case "logFromZero": {
            const lo = lowEnd(max)
            return lo * (Math.pow(max / lo + 1, f) - 1)
        }
        default: return min + f * (max - min)
    }
}

/** Where a value sits along the track, 0..1, clamped: the inverse of
 *  trackValueAt. */
export function trackFractionOf(min: number, max: number, curve: TrackCurve | undefined, value: number): number {
    if (max === min) return 0
    let f: number
    switch (spreadOf(min, max, curve)) {
        case "log":
            f = Math.log(Math.max(value, min) / min) / Math.log(max / min)
            break
        case "logFromZero": {
            const lo = lowEnd(max)
            f = Math.log(Math.max(value, 0) / lo + 1) / Math.log(max / lo + 1)
            break
        }
        default:
            f = (value - min) / (max - min)
    }
    return Math.max(0, Math.min(1, f))
}

/** The track a range a person sets gets (the Number node's Min and Max):
 *  "log" when it starts at or above zero and spans three decades or more (of
 *  its step, from zero), so a 0..100 knob stays fine at the low end; else
 *  "linear", so a 0..1 knob moves evenly. */
export function curveForRange(min: number, max: number, step: number): TrackCurve {
    if (!(max > min) || min < 0) return "linear"
    const decades = min > 0 ? Math.log10(max / min) : Math.log10(max / step)
    return decades >= FROM_ZERO_DECADES ? "log" : "linear"
}
