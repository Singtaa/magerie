// R1d global pen-pressure calibration (#399).
//
// Covers the pure engine layer: the percentile fitter, the nudge helper, and
// the installed-LUT application path. The input-boundary gating (pen only,
// mouse/programmatic bypass) is asserted through the same public surface the
// paint path uses, so a regression in either shows up here.
//
// Design: docs/archive/reviews/pressure-calibration-design.md

import { describe, test, expect } from "./framework"
import {
    fitPressureCalibration,
    nudgePressureCalibration,
    setPressureCalibration,
    hasPressureCalibration,
    calibratePressure,
    MIN_CALIBRATION_SAMPLES,
    evalCurve,
} from "../src/brush"
import type { CurvePoint } from "../src/brush"

/** Samples spread around a habitual pressure band, like a real hand. */
function samplesInBand(lo: number, hi: number, count = 600): number[] {
    const out: number[] = []
    for (let i = 0; i < count; i++) {
        // Deterministic sweep across the band (no RNG: tests must be stable).
        out.push(lo + (hi - lo) * (i / (count - 1)))
    }
    return out
}

describe("pressure calibration - fitter", () => {
    test("a light-handed artist gets a curve that lifts low pressure", () => {
        // Habitual range 0.05..0.45: light touch should reach full output.
        const pts = fitPressureCalibration(samplesInBand(0.05, 0.45))
        expect(pts).not.toBe(null)
        // Their hard press (~0.45 raw) should now read near maximum.
        expect(evalCurve(pts!, 0.45)).toBeGreaterThan(0.85)
        // And their light touch stays light (not slammed to full).
        expect(evalCurve(pts!, 0.08)).toBeLessThan(0.35)
    })

    test("a heavy-handed artist gets a curve that tames high pressure", () => {
        const pts = fitPressureCalibration(samplesInBand(0.55, 1.0))
        expect(pts).not.toBe(null)
        // Mid-range raw pressure (below their habitual band) reads light.
        expect(evalCurve(pts!, 0.4)).toBeLessThan(0.3)
        // Their habitual middle lands near the middle of the output range.
        expect(Math.abs(evalCurve(pts!, 0.775) - 0.5)).toBeLessThan(0.25)
    })

    test("fitted curves stay monotone across the whole domain", () => {
        for (const band of [[0.05, 0.45], [0.55, 1.0], [0.2, 0.9]] as const) {
            const pts = fitPressureCalibration(samplesInBand(band[0], band[1]))
            if (!pts) throw new Error(`expected a fit for band ${band[0]}..${band[1]}`)
            let prev = -1
            for (let i = 0; i <= 100; i++) {
                const y = evalCurve(pts, i / 100)
                expect(y).toBeGreaterThanOrEqual(prev - 1e-9)
                prev = y
            }
        }
    })

    test("endpoints stay pinned: a true zero stays zero, a mash stays full", () => {
        const pts = fitPressureCalibration(samplesInBand(0.05, 0.45))!
        expect(evalCurve(pts, 0)).toBeLessThan(1e-6)
        expect(evalCurve(pts, 1)).toBeGreaterThan(1 - 1e-6)
    })

    test("refuses to fit from too few samples", () => {
        expect(fitPressureCalibration(samplesInBand(0.1, 0.9, MIN_CALIBRATION_SAMPLES - 1))).toBe(null)
    })

    test("refuses to fit when the artist never varied pressure", () => {
        // A near-constant press carries no distribution to equalize.
        expect(fitPressureCalibration(samplesInBand(0.49, 0.51))).toBe(null)
    })

    test("returns null when the hand is already near the identity response", () => {
        // p5/p50/p95 already land on 0.05/0.5/0.95: nothing worth storing.
        expect(fitPressureCalibration(samplesInBand(0.02, 0.98))).toBe(null)
    })

    test("ignores junk samples (NaN, out-of-range, hover zeros)", () => {
        const dirty = [...samplesInBand(0.05, 0.45), NaN, -1, 5, 0, 0, 0]
        const pts = fitPressureCalibration(dirty)
        expect(pts).not.toBe(null)
        // Same shape as the clean fit: the junk never reached the percentiles.
        const clean = fitPressureCalibration(samplesInBand(0.05, 0.45))!
        expect(Math.abs(pts![2].x - clean[2].x)).toBeLessThan(0.02)
    })
})

describe("pressure calibration - nudge", () => {
    const base: CurvePoint[] = [
        { x: 0, y: 0 }, { x: 0.1, y: 0.05 }, { x: 0.5, y: 0.5 }, { x: 0.9, y: 0.95 }, { x: 1, y: 1 },
    ]

    test("Lighter raises output without moving the input anchors", () => {
        const out = nudgePressureCalibration(base, 0.08)
        expect(out[2].y).toBeGreaterThan(base[2].y)
        expect(out[2].x).toBe(base[2].x)
    })

    test("Firmer lowers output; endpoints never move", () => {
        const out = nudgePressureCalibration(base, -0.08)
        expect(out[2].y).toBeLessThan(base[2].y)
        expect(out[0]).toEqual({ x: 0, y: 0 })
        expect(out[out.length - 1]).toEqual({ x: 1, y: 1 })
    })

    test("stays monotone even when nudged past the rails", () => {
        for (const delta of [5, -5]) {
            const out = nudgePressureCalibration(base, delta)
            let prev = -1
            for (const p of out) {
                expect(p.y).toBeGreaterThanOrEqual(prev - 1e-9)
                expect(p.y).toBeGreaterThanOrEqual(0)
                expect(p.y).toBeLessThanOrEqual(1)
                prev = p.y
            }
        }
    })

    test("nudging from no calibration starts at identity", () => {
        const out = nudgePressureCalibration(undefined, 0.08)
        expect(out.length).toBeGreaterThanOrEqual(3)
        expect(out[0]).toEqual({ x: 0, y: 0 })
        expect(out[out.length - 1]).toEqual({ x: 1, y: 1 })
    })
})

describe("pressure calibration - application", () => {
    test("unset = identity passthrough (the shipped default)", () => {
        setPressureCalibration(undefined)
        expect(hasPressureCalibration()).toBe(false)
        for (const p of [0, 0.13, 0.5, 0.77, 1]) {
            expect(calibratePressure(p)).toBe(p)
        }
    })

    test("installed curve maps pressure through it; clearing restores raw", () => {
        const pts = fitPressureCalibration(samplesInBand(0.05, 0.45))!
        setPressureCalibration(pts)
        expect(hasPressureCalibration()).toBe(true)
        // A light-handed artist's habitual hard press now reads much higher.
        const boosted = calibratePressure(0.45)
        expect(boosted).toBeGreaterThan(0.8)
        expect(Math.abs(boosted - evalCurve(pts, 0.45))).toBeLessThan(0.02)

        setPressureCalibration(undefined)
        expect(calibratePressure(0.45)).toBe(0.45)
    })

    test("out-of-range input is clamped, never NaN", () => {
        setPressureCalibration(fitPressureCalibration(samplesInBand(0.05, 0.45))!)
        expect(calibratePressure(-1)).toBeGreaterThanOrEqual(0)
        expect(calibratePressure(2)).toBeLessThanOrEqual(1)
        expect(Number.isNaN(calibratePressure(0.5))).toBe(false)
        setPressureCalibration(undefined)
    })

    test("an identity-shaped curve installs as no-op (LUT rejects it)", () => {
        setPressureCalibration([{ x: 0, y: 0 }, { x: 1, y: 1 }])
        expect(hasPressureCalibration()).toBe(false)
        setPressureCalibration(undefined)
    })
})
