// Regression guard for the #38 input-smoothing lag.
//
// The 1-Euro POSITION filter's `beta` (speed -> responsiveness) was pinned to
// ~0.006, so the adaptive cutoff barely rose with speed and the filter acted as
// a near-fixed ~2.5 Hz low-pass: the rendered line trailed the pen by ~9 px at
// normal speed and MORE the faster you drew. No test measured lag, so the bug
// shipped green. These tests pin the *behaviour* (lag stays small; higher
// `smoothing` reads as genuinely smoother) so the constants can't silently
// regress. We test positionFilterParams through the real OneEuroFilter, both
// exported from the brush module entry point.

import { describe, test, expect } from "./framework"
import { coordinatorOn, forEachStrokeEngine } from "./test-helpers"
import { OneEuroFilter, OneEuroFilter2D, positionFilterParams } from "../src/brush"
import type { BrushSettings, Dab } from "../src/brush/types"

// Steady-state spatial lag (px) the smoothed point trails the pen over a
// straight constant-velocity move. Mirrors the live path: 120 Hz samples.
function steadyLag(smoothing: number, speedPxPerSec: number, hz = 120, durSec = 1.5): number {
    const { minCutoff, beta } = positionFilterParams(smoothing)
    const f = new OneEuroFilter(minCutoff, beta)
    const dt = 1 / hz
    let raw = 0, t = 0
    f.reset(raw, t)
    let lag = 0
    const n = Math.floor(durSec * hz)
    for (let i = 1; i <= n; i++) {
        t += dt
        raw += speedPxPerSec * dt
        lag = raw - f.filter(raw, t)
    }
    return lag
}

// Surviving amplitude (px) of a 10 Hz / 1.5 px wobble riding a 120 px/s drift,
// after filtering — i.e. how much hand tremor still leaks through.
function tremorResidual(smoothing: number, hz = 120): number {
    const { minCutoff, beta } = positionFilterParams(smoothing)
    const f = new OneEuroFilter(minCutoff, beta)
    const dt = 1 / hz, drift = 120, amp = 1.5, freq = 10
    let t = 0
    f.reset(0, 0)
    const res: number[] = []
    for (let i = 1; i <= 2.0 * hz; i++) {
        t += dt
        const raw = drift * t + amp * Math.sin(2 * Math.PI * freq * t)
        const sm = f.filter(raw, t)
        if (t > 0.8) res.push(sm - drift * t) // detrend by the known drift
    }
    const mean = res.reduce((a, b) => a + b, 0) / res.length
    let mn = Infinity, mx = -Infinity
    for (const r of res) { const d = r - mean; if (d < mn) mn = d; if (d > mx) mx = d }
    return (mx - mn) / 2
}

describe("brush input-smoothing lag (#38)", () => {
    // The actual brushes in use: default 0.15, Inker 0.30, Fineliner 0.40.
    test("normal-speed lag is small for the in-use smoothing levels (was ~9px)", () => {
        for (const sm of [0.15, 0.30, 0.40]) {
            const lag = steadyLag(sm, 800)
            expect(lag).toBeLessThan(5) // pre-fix: ~9px
        }
    })

    test("lag does not blow up at fast speed (the 1-Euro filter snaps to the pen)", () => {
        // Pre-fix the lag GREW with speed (~14px at fast). It must stay bounded.
        for (const sm of [0.15, 0.30, 0.40]) {
            expect(steadyLag(sm, 2500)).toBeLessThan(6)
        }
    })

    test("beta is meaningful: lag barely grows from normal to fast speed", () => {
        // Pre-fix: fast/normal ~= 1.5x (lag chased speed). Fixed: near-flat.
        const normal = steadyLag(0.30, 800)
        const fast = steadyLag(0.30, 2500)
        expect(fast).toBeLessThan(normal * 1.6)
    })

    test("higher smoothing reads as genuinely smoother (knob not inert/inverted)", () => {
        // Correct sign: more smoothing => more lag (line trails more, corners
        // rounded more). A heavy 1.0 brush must be clearly laggier than 0.15.
        expect(steadyLag(1.0, 800)).toBeGreaterThan(steadyLag(0.15, 800) + 2)
    })

    test("still attenuates slow-speed tremor (didn't just disable smoothing)", () => {
        // Raw wobble is 1.5px; the filter must remove a real chunk of it. The
        // lag/tremor tradeoff is fundamental, so we only require partial kill.
        expect(tremorResidual(0.30)).toBeLessThan(1.5 * 0.9)
    })
})

// Peak deviation (px) of a filtered path from a true circle of radius R - i.e.
// how far the smoothing pulls the stroke off a curve. The OneEuroFilter2D
// (shared cutoff) must stay glued to the arc; independent per-axis filters
// desync and wobble ~10px off it (the #248 waviness on curves).
function arcDeviation(filterPoint: (x: number, y: number, t: number) => { x: number; y: number }): number {
    const R = 300, hz = 200, speed = 1500
    const dt = 1 / hz, omega = speed / R
    let peak = 0
    for (let i = 0; i < 300; i++) {
        const ang = omega * (i * dt)
        const out = filterPoint(R * Math.cos(ang), R * Math.sin(ang), i * dt)
        if (i > 5) peak = Math.max(peak, Math.abs(Math.sqrt(out.x ** 2 + out.y ** 2) - R))
    }
    return peak
}

describe("brush input-smoothing waviness on curves (#248)", () => {
    test("the 2D (shared-cutoff) filter stays glued to a curve", () => {
        // The actual production path: position is smoothed by OneEuroFilter2D.
        // It must track a 300px arc to within a couple px - no off-curve wobble.
        const { minCutoff, beta } = positionFilterParams(0.15)
        const f = new OneEuroFilter2D(minCutoff, beta)
        expect(arcDeviation((x, y, t) => f.filter(x, y, t))).toBeLessThan(2)
    })

    test("independent per-axis filters would wobble off the curve (the bug we fixed)", () => {
        // Guard the rationale: two independent OneEuroFilters (the old approach)
        // desync on curves and pull many px off the arc. If this ever stops
        // being true, the 2D filter is no longer necessary.
        const { minCutoff, beta } = positionFilterParams(0.15)
        const fx = new OneEuroFilter(minCutoff, beta)
        const fy = new OneEuroFilter(minCutoff, beta)
        const perAxis = arcDeviation((x, y, t) => ({ x: fx.filter(x, t), y: fy.filter(y, t) }))
        expect(perAxis).toBeGreaterThan(5)
        // And the 2D filter must be dramatically better on the same curve.
        const { minCutoff: mc, beta: b } = positionFilterParams(0.15)
        const f2 = new OneEuroFilter2D(mc, b)
        expect(arcDeviation((x, y, t) => f2.filter(x, y, t))).toBeLessThan(perAxis / 4)
    })

    test("same-millisecond burst samples are not swallowed (polygonal fast circles, #248)", () => {
        // Live timestamps come from Date.now() inside the frame handler: a
        // 180-200 Hz pen on a 120 Hz display delivers same-millisecond event
        // pairs. Pre-fix, dt collapsed to ~0 and the smoothing alpha with it,
        // so the second sample of each pair barely moved the filter - fast
        // strokes advanced only at frame gaps and rendered as chords
        // (polygonal big circles). The dt floor makes every sample count.
        const { minCutoff, beta } = positionFilterParams(0.3)
        const f = new OneEuroFilter2D(minCutoff, beta)
        f.reset(0, 0, 1.0)
        f.filter(10, 0, 1.008)                  // frame 1
        const first = f.filter(20, 0, 1.016)    // frame 2, first of the pair
        const second = f.filter(30, 0, 1.016)   // same-ms second of the pair
        // The burst sample must pull the filter a real distance toward the
        // newest position, not ~0 (pre-fix this delta was < 0.01px).
        expect(second.x - first.x).toBeGreaterThan(1)
    })
})

// #767: the live path queues pointer samples and drains them once per frame.
// Every sample drained in one frame used to reach the filter with the same
// "now" (the drain's), so the first took the whole frame gap and the rest hit
// the dt floor: the smoothing and the speed estimate depended on how many
// samples the device packed into a frame, not on the motion. With each
// sample's own time (strokeTo's sampleTime), a burst-drained stroke smooths
// exactly like the same samples delivered one by one.
forEachStrokeEngine("smoothing reads each sample's own time (#767)", (engine) => {
    const SETTINGS: BrushSettings = {
        size: 6, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.1, blendMode: "normal", smoothing: 0.4,
    }
    const DT_MS = 2          // a 500 Hz pen
    const FRAME_MS = 16      // drained at 60 Hz: 8 samples per frame
    const N = 96
    const at = (i: number) => ({ x: 20 + i * 3, y: 100 + 25 * Math.sin(i / 7) })

    function run(mode: "even" | "burst" | "burst-timed"): Dab[] {
        const dabs: Dab[] = []
        let clockMs = 1000
        const c = coordinatorOn(engine, (d: Dab) => { dabs.push({ ...d }) }, undefined, () => clockMs)
        const p0 = at(0)
        c.beginStroke(p0.x, p0.y, 1, SETTINGS)
        const t0 = clockMs
        for (let i = 1; i <= N; i++) {
            const takenMs = t0 + i * DT_MS
            // even: the clock reads each sample's time. burst: the clock
            // only moves at frame boundaries, as the per-frame drain sees it.
            clockMs = mode === "even" ? takenMs : t0 + Math.ceil((i * DT_MS) / FRAME_MS) * FRAME_MS
            const p = at(i)
            c.strokeTo(p.x, p.y, 1, undefined, 0, 0, mode === "burst-timed" ? takenMs / 1000 : undefined)
        }
        c.endStroke()
        return dabs
    }
    const maxGap = (a: Dab[], b: Dab[]): number => {
        let m = 0
        for (let i = 0; i < Math.min(a.length, b.length); i++) m = Math.max(m, Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y))
        return a.length === b.length ? m : Infinity
    }

    test("a burst-drained stroke with sample times paints the evenly delivered stroke", () => {
        const even = run("even")
        expect(even.length).toBeGreaterThan(20)
        // Discrimination: the untimed burst really does differ.
        expect(maxGap(even, run("burst"))).toBeGreaterThan(0.5)
        expect(maxGap(even, run("burst-timed"))).toBeLessThan(1e-6)
    })
})
