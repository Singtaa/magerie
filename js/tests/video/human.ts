// Human stroke motion for demo clips.
//
// The recorder used to emit ONE untimed pointer sample per rendered frame, at
// `path(easedProgress)`. Three things made that read as machine-drawn:
//
//  1. NO TIMESTAMP. Without one, StrokeCoordinator fell back to `Date.now()`,
//     the recorder's WALL clock, and a recorded frame costs far more than the
//     16.67ms of virtual time it stands for: two takes of one 600-frame shot
//     ran 23ms and 55ms of wall per frame, so the engine saw 72% and 30% of
//     the authored speed. Everything velocity-driven read that number: the
//     1-Euro filter (brush/interpolation.ts) flattens slow strokes, and the
//     end-taper gate (StrokeCoordinator, 80 brush-diameters/sec for a full
//     taper) and the velocity dynamics row saw a machine-dependent speed.
//
//     The timestamps alone did not fix it (#672): they are stamped on the
//     injected events and counted on the take line (`timed=`), but
//     `usePainting`'s P2a drain calls `strokeTo(..., undefined)` and
//     `beginStroke` does the same, on purpose: dab births share the clock the
//     width catch-up ticks on, and NSEvent's since-boot epoch broke that
//     pairing into a needle tail (#395). What puts a take on virtual time is
//     the STROKE CLOCK: `StrokeCoordinator`'s constructor `clock`, which the
//     recorder points at the take's frame clock, so births, catch-up, settle
//     and lift age together.
//
//  2. 60 SAMPLES/SEC. Real pen input is 120-240Hz; one sample per frame turns
//     a fast stroke into a polyline the filter has nothing real to smooth in.
//     Each frame now emits several sub-frame samples, each with its own
//     timestamp, without advancing the virtual clock.
//
//  3. NO MOTOR STRUCTURE. `path(s)` at one global ease has one smooth
//     velocity hump (none at the default linear ease). Human reaching is a sum
//     of overlapping MINIMUM-JERK submovements: a ballistic primary that
//     usually overshoots, then one or two smaller corrections. That gives the
//     asymmetric speed profile, the small course corrections and the fast
//     lift a flick ends on.
//
// The engine already had an explicit-time replay mode (`timeExplicit`),
// velocity as a dynamics source and a velocity-gated end taper: it was
// starved, not out-modelled. So the fix lives here in the shot layer, and the
// brush engine is untouched.
//
// Everything is deterministic and seeded: same shot, same frames.

import type { Ease } from "./types"

/** How a stroke is driven. `feel` picks the submovement decomposition; the
 *  rest are per-stroke overrides for when a beat needs something specific. */
export type StrokeFeel = "flick" | "draw" | "deliberate" | "squiggle"

export interface Motion {
    feel: StrokeFeel
    /** Pointer samples per rendered frame. Real tablets run 120-240Hz; at
     *  60fps, 4 gives 240Hz. Cheap: injection is not what a frame costs. */
    subSamples?: number
    /** Low-frequency hand tremor, in normalized canvas units (the paint path's
     *  own [0,1] space). LOW frequency on purpose: per-sample jitter reads as
     *  a rendering glitch rather than a hand (README, "Nothing perfect"). */
    tremor?: number
    /** Ballistic overshoot of the primary submovement, as a fraction of the
     *  stroke. The correction submovements pull it back. */
    overshoot?: number
    /** "speed" derives pressure from the sampled speed (fast = lighter, with
     *  a lag, which is what a real hand does). "authored" keeps whatever
     *  `path()` returned. */
    pressure?: "speed" | "authored"
    seed?: number
}

export interface HumanSample {
    u: number
    v: number
    pressure: number
    /** Seconds, on the recorder's VIRTUAL clock. Monotonic; the engine uses
     *  deltas only. */
    timestamp: number
}

// Deterministic noise

/** mulberry32. Small, fast, and stable across platforms, which matters
 *  because a take re-rendered on Windows must match the Mac one. */
function rng(seed: number): () => number {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6d2b79f5) >>> 0
        let t = Math.imul(a ^ (a >>> 15), 1 | a)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

/** Band-limited tremor: a few low-frequency sinusoids with seeded phases.
 *  Deliberately NOT white noise - see the header note on per-sample jitter. */
function makeTremor(seed: number): (t: number, axis: number) => number {
    const r = rng(seed)
    // 1.5-5Hz. Physiological tremor sits higher, but what reads as "a hand" in
    // a drawn line is the slower postural wander, not the 8-12Hz component.
    const comps = [0, 1].map(() => [0, 1, 2].map(() => ({
        f: 1.5 + r() * 3.5,
        p: r() * Math.PI * 2,
        a: 0.5 + r() * 0.5,
    })))
    return (t: number, axis: number) => {
        let sum = 0
        let norm = 0
        for (const c of comps[axis]) {
            sum += c.a * Math.sin(t * c.f * Math.PI * 2 + c.p)
            norm += c.a
        }
        return sum / norm
    }
}

// Minimum-jerk submovements

/** Flash-Hogan minimum-jerk position profile: the standard model for a
 *  point-to-point human reach. Zero velocity and acceleration at both ends,
 *  symmetric bell-shaped speed in between. */
function minJerk(tau: number): number {
    if (tau <= 0) return 0
    if (tau >= 1) return 1
    const t3 = tau * tau * tau
    return 10 * t3 - 15 * t3 * tau + 6 * t3 * tau * tau
}

interface Submovement {
    /** Onset, as a fraction of the step duration. May be negative or >1: a
     *  submovement that is still mid-flight when the pen lifts is exactly what
     *  makes a flick end fast. */
    at: number
    /** Nominal duration, as a fraction of the step duration. */
    dur: number
    /** Signed amplitude along the arc. Sums to ~1 over the stroke. */
    amp: number
}

/** The decomposition per feel. These are the whole aesthetic, so they are
 *  written as data rather than buried in branches.
 *
 *  The load-bearing distinction is whether the LAST submovement completes
 *  inside the step:
 *    - flick / squiggle: it does not, so the pen is still moving fast at lift
 *      and the engine's end-taper gate fires -> the stroke tapers to a point.
 *    - deliberate: it does, so the lift speed is near zero and the end stays
 *      blunt. Both are correct; they are different strokes. */
function decompose(feel: StrokeFeel, overshoot: number, r: () => number): Submovement[] {
    const j = (scale: number) => (r() - 0.5) * 2 * scale
    switch (feel) {
        case "flick":
            // One ballistic throw, nominally longer than the step so it is cut
            // off at speed. No correction: a flick is committed, not aimed.
            // dur is tuned so the step ends at ~0.56 of the submovement, just
            // past the minimum-jerk velocity peak (which sits at 0.5). The pen
            // therefore lifts at ~97% of peak speed, which is what carries the
            // end-taper gate over its 80 diam/sec threshold. Measured: at
            // dur 1.55 the lift was 62 diam/s (gate 0.78) and the flick ended
            // noticeably stubby.
            return [
                { at: -0.04 + j(0.02), dur: 1.85 + j(0.1), amp: 1.34 + j(0.05) },
            ]
        case "draw":
            // A primary that overshoots, then one correction back. The most
            // common shape for someone drawing a considered line at speed.
            return [
                { at: 0.0, dur: 0.72 + j(0.05), amp: 1 + overshoot + j(0.03) },
                { at: 0.55 + j(0.04), dur: 0.5 + j(0.05), amp: -overshoot + j(0.02) },
                { at: 0.78 + j(0.04), dur: 0.36 + j(0.04), amp: j(0.025) },
            ]
        case "deliberate":
            // Slow, loaded, fully settled. Three overlapping submovements that
            // all land inside the step: no taper, blunt confident end.
            return [
                { at: 0.0, dur: 0.55 + j(0.04), amp: 0.58 + j(0.04) },
                { at: 0.3 + j(0.03), dur: 0.5 + j(0.04), amp: 0.3 + j(0.03) },
                { at: 0.62 + j(0.03), dur: 0.38 + j(0.04), amp: 0.12 + j(0.02) },
            ]
        case "squiggle": {
            // A chain of small overlapping throws. Each one is a scribble
            // segment; the overlap is what keeps it from reading as N separate
            // strokes. The last runs past the end, so it lifts at speed.
            const n = 5
            const out: Submovement[] = []
            for (let i = 0; i < n; i++) {
                out.push({
                    at: (i / n) * 0.9 + j(0.02),
                    dur: 0.42 + j(0.06),
                    amp: 1 / n + j(0.05 / n),
                })
            }
            out[n - 1].dur = 0.9
            return out
        }
    }
}

// Arc-length reparameterization

/** Sampling `path` at uniform `s` moves at the CURVE's parameter speed, which
 *  for anything but a straight line is not the hand's speed. We build a
 *  cumulative chord-length table once and invert it, so the submovement
 *  profile below controls real geometric speed. An author who deliberately
 *  encoded a speed warp into `path` keeps it by opting out (`pressure:
 *  "authored"` + feel "draw" still reparameterizes; see `arcLength: false`). */
function arcTable(path: (s: number) => { u: number; v: number }, n = 512) {
    const cum = new Float64Array(n + 1)
    let prev = path(0)
    for (let i = 1; i <= n; i++) {
        const p = path(i / n)
        cum[i] = cum[i - 1] + Math.hypot(p.u - prev.u, p.v - prev.v)
        prev = p
    }
    const total = cum[n] || 1
    for (let i = 0; i <= n; i++) cum[i] /= total
    return { cum, n, total }
}

/** Invert the table: arc fraction -> curve parameter s. */
function sAtArc(tbl: { cum: Float64Array; n: number }, arc: number): number {
    const a = Math.max(0, Math.min(1, arc))
    let lo = 0
    let hi = tbl.n
    while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (tbl.cum[mid] < a) lo = mid + 1
        else hi = mid
    }
    if (lo === 0) return 0
    const c0 = tbl.cum[lo - 1]
    const c1 = tbl.cum[lo]
    const f = c1 > c0 ? (a - c0) / (c1 - c0) : 0
    return (lo - 1 + f) / tbl.n
}

// The driver

const FEEL_DEFAULTS: Record<StrokeFeel, { tremor: number; overshoot: number; press: number }> = {
    // A flick is fast enough that tremor barely registers, and the hand is
    // ballistic rather than corrective. It is also the lightest stroke: you
    // do not lean on the pen while throwing it.
    flick: { tremor: 0.004, overshoot: 0.0, press: 0.62 },
    draw: { tremor: 0.008, overshoot: 0.055, press: 0.76 },
    // Slow strokes are where tremor actually shows, because the hand is
    // holding a position rather than throwing through it - and where the pen
    // is most loaded.
    deliberate: { tremor: 0.013, overshoot: 0.0, press: 0.94 },
    squiggle: { tremor: 0.006, overshoot: 0.0, press: 0.66 },
}

export interface StrokeDriver {
    /** Sample at a local time within the step, in seconds from its start. */
    at: (tLocal: number) => HumanSample
    /** Diagnostics for the measurement pass; not used for rendering. */
    debug: { arcLength: number }
}

/**
 * Build a driver for one paint step.
 *
 * `tStart` is the step's absolute start on the virtual clock, so emitted
 * timestamps are monotonic across the whole take (the engine only uses
 * deltas, but a step-local clock would go backwards between steps and the
 * 1-Euro filter would clamp a bogus dt).
 */
export function strokeDriver(
    path: (s: number) => { u: number; v: number; pressure?: number },
    dur: number,
    motion: Motion,
    tStart: number,
): StrokeDriver {
    const d = FEEL_DEFAULTS[motion.feel]
    const seed = motion.seed ?? 0x5eed
    const r = rng(seed)
    const tremorAmp = motion.tremor ?? d.tremor
    const overshoot = motion.overshoot ?? d.overshoot
    const subs = decompose(motion.feel, overshoot, r)
    const tremor = makeTremor(seed ^ 0x9e37)
    const tbl = arcTable(s => path(s))

    // Normalize so the submovements land exactly on 1 at the end of the step.
    // A flick's primary is truncated mid-flight, so its raw sum at tau=1 is
    // well under its amplitude; without this the stroke would stop short of
    // the authored endpoint and the shape would be wrong.
    const rawAtEnd = subs.reduce((acc, m) => acc + m.amp * minJerk((1 - m.at) / m.dur), 0)
    const norm = rawAtEnd !== 0 ? 1 / rawAtEnd : 1

    const arcAt = (tau: number) => {
        let sum = 0
        for (const m of subs) sum += m.amp * minJerk((tau - m.at) / m.dur)
        return sum * norm
    }

    // Mean geometric speed over the stroke, in normalized units/sec. The
    // pressure model measures against this rather than an absolute number.
    const meanSpeed = dur > 0 ? tbl.total / dur : 0
    const basePress = d.press

    // Pressure lags speed: a hand loads the nib after it has committed to a
    // direction, and unloads as it lifts. One-pole, stepped at sample rate.
    let pLag = -1

    const at = (tLocal: number): HumanSample => {
        const tau = Math.max(0, Math.min(1, dur > 0 ? tLocal / dur : 1))
        const arc = arcAt(tau)
        const s = sAtArc(tbl, arc)
        const p = path(s)

        // Speed in normalized units/sec, from the profile rather than from
        // finite differences of the emitted samples: differencing would fold
        // the tremor into the speed estimate and make pressure buzz.
        const h = 1 / 240
        const arcRate = dur > 0
            ? Math.abs(arcAt(Math.min(1, tau + h)) - arcAt(Math.max(0, tau - h))) / (2 * h * dur)
            : 0
        const speed = arcRate * tbl.total

        let pressure: number
        if (motion.pressure === "authored" && p.pressure !== undefined) {
            pressure = p.pressure
        } else {
            // Fast = lighter, but RELATIVE to this stroke's own mean speed,
            // not against an absolute constant. Speed here is in normalized
            // canvas units/sec, so an absolute threshold would make pressure
            // depend on how long the authored path happens to be: the same
            // gesture drawn across a bigger canvas would come out lighter for
            // no reason. Against the stroke's own mean, the modulation stays
            // about where the hand sped up or slowed WITHIN the stroke, and
            // the overall weight comes from `feel` instead.
            const rel = meanSpeed > 0 ? speed / meanSpeed : 1
            const target = basePress * (1.16 - 0.16 * Math.min(2, rel))
            pLag = pLag < 0 ? target : pLag + (target - pLag) * 0.18
            // The lead-in is short and the lift sharper than the entry, which
            // is the asymmetry a real stroke has.
            const leadIn = Math.min(1, tau / 0.06)
            const liftOff = Math.min(1, (1 - tau) / 0.04)
            pressure = Math.max(0.02, pLag * leadIn * (0.35 + 0.65 * liftOff))
        }

        // Tremor rides on the stroke's own time, so a slow stroke gets more
        // visible wander per unit length than a fast one - which is correct.
        const tAbs = tStart + tLocal
        return {
            u: p.u + tremorAmp * tremor(tAbs, 0),
            v: p.v + tremorAmp * tremor(tAbs, 1),
            pressure: Math.max(0, Math.min(1, pressure)),
            timestamp: tAbs,
        }
    }

    return { at, debug: { arcLength: tbl.total } }
}

/** Legacy path: exactly what the recorder did before, kept so a shot can be
 *  rendered both ways for comparison and so existing shots are untouched. */
export function legacyDriver(
    path: (s: number) => { u: number; v: number; pressure?: number },
    dur: number,
    ease: Ease | undefined,
    applyEase: (k: Ease | undefined, u: number) => number,
): StrokeDriver {
    return {
        at: (tLocal: number) => {
            const p = path(applyEase(ease, dur > 0 ? tLocal / dur : 1))
            // No timestamp on purpose: the legacy take let the engine fall
            // back to Date.now(). Reproducing that is the point of the A/B.
            return { u: p.u, v: p.v, pressure: p.pressure ?? 1, timestamp: NaN }
        },
        debug: { arcLength: 0 },
    }
}
