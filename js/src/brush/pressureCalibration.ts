// Machine-level pen-pressure curve. Driver curves, Windows Ink quantization
// and grip all reach us before the brush does; one curve per machine makes a
// brush feel the same on every rig.
//
// Applied at the input boundary (usePainting), never in the coordinator: so
// recordings store calibrated values and replay matches for free, scripted
// strokes bypass it by construction, and the brush's own pressureCurve stays
// purely artistic. A module singleton with a prebuilt LUT, so the hot path
// never touches React; the setting is AppSettings.penPressureCalibration.

import type { CurvePoint } from "./types"
import { buildCurveLUT, sampleCurveLUT } from "./curve"

/** Fewer samples than this is not a distribution, it's a wobble. */
export const MIN_CALIBRATION_SAMPLES = 200

/** Minimum p5..p95 spread. Below this the artist never varied pressure, so a
 *  fit would amplify noise into a violent curve. */
const MIN_CALIBRATION_RANGE = 0.1

const MIN_ANCHOR_GAP = 0.04

/** A fit this close to the identity line is not worth storing. */
const IDENTITY_EPSILON = 0.03

let lut: Float32Array | null = null

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v
}

/** Undefined clears it. Builds the LUT once, so calibratePressure is a lookup. */
export function setPressureCalibration(points: CurvePoint[] | undefined): void {
    lut = points && points.length >= 2 ? buildCurveLUT(points) : null
}

export function hasPressureCalibration(): boolean {
    return lut !== null
}

/**
 * Only an explicit OS pen event calibrates. Not the device-class question: a
 * mouse is flat 1.0, touch has no force, trackpad force classes as "mouse",
 * and scripted / programmatic strokes class as "pen" but state their
 * pressures on purpose, which a curve fitted to a hand would distort.
 */
export function shouldCalibrateStroke(pointerType: string | undefined): boolean {
    return pointerType === "pen"
}

/** Per input event: identity and allocation-free when unset. */
export function calibratePressure(raw: number): number {
    if (lut === null) return raw
    return sampleCurveLUT(lut, clamp(raw, 0, 1))
}

/**
 * Histogram equalization reduced to three points: the artist's habitual
 * light / medium / hard pressures (p5 / p50 / p95) map to 0.05 / 0.5 / 0.95,
 * with the ends pinned so zero stays zero and a mash stays full. null when
 * the samples can't support a fit, or the fit is within noise of identity.
 */
export function fitPressureCalibration(samples: number[]): CurvePoint[] | null {
    const clean = samples.filter(s => Number.isFinite(s) && s > 0 && s <= 1).sort((a, b) => a - b)
    if (clean.length < MIN_CALIBRATION_SAMPLES) return null

    const pct = (p: number): number => clean[clamp(Math.round((clean.length - 1) * p), 0, clean.length - 1)]
    let lo = pct(0.05)
    let mid = pct(0.5)
    let hi = pct(0.95)
    if (hi - lo < MIN_CALIBRATION_RANGE) return null

    // Strictly increasing, clear of the pinned ends.
    lo = clamp(lo, MIN_ANCHOR_GAP, 1 - 3 * MIN_ANCHOR_GAP)
    mid = clamp(mid, lo + MIN_ANCHOR_GAP, 1 - 2 * MIN_ANCHOR_GAP)
    hi = clamp(hi, mid + MIN_ANCHOR_GAP, 1 - MIN_ANCHOR_GAP)

    const nearIdentity = Math.abs(lo - 0.05) < IDENTITY_EPSILON
        && Math.abs(mid - 0.5) < IDENTITY_EPSILON
        && Math.abs(hi - 0.95) < IDENTITY_EPSILON
    if (nearIdentity) return null

    return [
        { x: 0, y: 0 },
        { x: lo, y: 0.05 },
        { x: mid, y: 0.5 },
        { x: hi, y: 0.95 },
        { x: 1, y: 1 },
    ]
}

/**
 * Moves the interior anchors' OUTPUT levels by delta (positive = "Lighter":
 * less force for the same output). The inputs, the artist's measured range,
 * stay put. With no curve, nudges an identity-anchored one.
 */
export function nudgePressureCalibration(points: CurvePoint[] | null | undefined, delta: number): CurvePoint[] {
    const base = points && points.length >= 2
        ? points
        : [{ x: 0, y: 0 }, { x: 0.05, y: 0.05 }, { x: 0.5, y: 0.5 }, { x: 0.95, y: 0.95 }, { x: 1, y: 1 }]
    const last = base.length - 1
    let prevY = 0
    return base.map((p, i) => {
        if (i === 0 || i === last) return { ...p }
        // Monotone, with headroom below 1 for the remaining points.
        const y = clamp(p.y + delta, prevY + 1e-3, 1 - (last - i) * 1e-3)
        prevY = y
        return { x: p.x, y }
    })
}
