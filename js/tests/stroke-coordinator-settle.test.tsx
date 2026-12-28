// Post-lift taper settle (#552) — StrokeCoordinator unit pins.
//
// The settle must be a pure RE-TIMING of freezeCatchup: identical final ink
// (same per-dab target formula), reached over frames instead of one. The
// final ink is a function of the stroke's timing too (the taper starts at
// the newest dab older than the catch-up window), so every stroke here runs
// on a clock the test moves: two runs compared see the same timeline. On
// the wall clock a stall in one run and not the other (a loaded machine)
// moved its taper start.

import { describe, test, expect } from "./framework"
import { coordinatorOn, forEachStrokeEngine } from "./test-helpers"
import type { StrokeEngineName } from "./test-helpers"
import type { BrushSettings, Dab, DabCallback, StrokeCoordinatorLike } from "../src/brush/types"

const TAPER_SETTINGS: BrushSettings = {
    size: 20,
    color: { r: 1, g: 0, b: 0 },
    opacity: 1.0,
    spacing: 0.1,
    blendMode: "normal",
    smoothing: 0,
    // The MAL-Inker-style size-only taper: long zones, deep size ramp.
    taperStartLength: 0.25,
    taperEndLength: 0.4,
    taperSize: 0.9,
    taperOpacity: 0,
    taperPressure: 0,
    taperTip: 0,
}

function collector(): { dabs: Dab[]; callback: DabCallback } {
    const dabs: Dab[] = []
    return { dabs, callback: (d: Dab) => { dabs.push({ ...d }) } }
}

/** Per-position MAX fired size/opacity — what max-alpha keeps on canvas. */
function inkByPos(dabs: Dab[]): Map<string, { size: number; opacity: number }> {
    const m = new Map<string, { size: number; opacity: number }>()
    for (const d of dabs) {
        const k = `${d.x.toFixed(3)},${d.y.toFixed(3)}`
        const prev = m.get(k)
        if (!prev) m.set(k, { size: d.size, opacity: d.dabOpacity })
        else {
            prev.size = Math.max(prev.size, d.size)
            prev.opacity = Math.max(prev.opacity, d.dabOpacity)
        }
    }
    return m
}

/** The coordinator's clock, moved by the test. */
interface TestClock { now: () => number; advance: (ms: number) => void }
function testClock(): TestClock {
    let t = 1_000_000
    return { now: () => t, advance: ms => { t += ms } }
}
// A fast flick: ten samples inside the 60 ms catch-up window, so its body
// has not grown at the lift and the settle has work to show.
const SAMPLE_MS = 1

/** A coordinator on `engine` with its own test clock. */
function timedCoordinator(engine: StrokeEngineName, onDab: DabCallback): { c: StrokeCoordinatorLike; clock: TestClock } {
    const clock = testClock()
    return { c: coordinatorOn(engine, onDab, undefined, clock.now), clock }
}

/** Identical stroke on a fresh coordinator; same strokeId = same rng.
 *  `stall`: ms the input stops for before sample 5, a loaded frame. */
function runStroke(c: StrokeCoordinatorLike, clock: TestClock, settle: boolean, stall = 0): void {
    c.setCatchupEnabled(true)
    c.setSettleEnabled(settle)
    c.beginStroke(0, 0, 1.0, TAPER_SETTINGS, "settle-pin")
    for (let i = 1; i <= 10; i++) {
        clock.advance(SAMPLE_MS + (i === 5 ? stall : 0))
        c.strokeTo(i * 30, 0, 1.0)
    }
    c.endStroke()
}

forEachStrokeEngine("StrokeCoordinator taper settle (#552)", (engine) => {
    /** The freeze's ink and the settle's, run to its end, for one timeline:
     *  `stallA` / `stallB` the stall each run's input has before sample 5. */
    function freezeAndSettle(stallA: number, stallB: number): { inkA: Map<string, { size: number; opacity: number }>; inkB: Map<string, { size: number; opacity: number }> } {
        const a = collector()
        const ra = timedCoordinator(engine, a.callback)
        runStroke(ra.c, ra.clock, false, stallA)
        expect(ra.c.isSettling).toBe(false)

        const b = collector()
        const rb = timedCoordinator(engine, b.callback)
        runStroke(rb.c, rb.clock, true, stallB)
        expect(rb.c.isSettling).toBe(true)
        // Far-future tick: everything reaches its target and settling ends.
        expect(rb.c.settleTick(rb.clock.now() + 100000)).toBe(false)
        expect(rb.c.isSettling).toBe(false)
        return { inkA: inkByPos(a.dabs), inkB: inkByPos(b.dabs) }
    }

    function expectSameInk(inkA: Map<string, { size: number; opacity: number }>, inkB: Map<string, { size: number; opacity: number }>): void {
        expect(inkB.size).toBe(inkA.size)
        let compared = 0
        for (const [k, va] of inkA) {
            const vb = inkB.get(k)
            if (!vb) throw new Error(`settle missing dab position ${k}`)
            if (Math.abs(vb.size - va.size) > 1e-6 || Math.abs(vb.opacity - va.opacity) > 1e-6) {
                throw new Error(`settle final differs at ${k}: size ${vb.size} vs ${va.size}, opacity ${vb.opacity} vs ${va.opacity}`)
            }
            compared++
        }
        // Liveness: the stroke produced a real dab set to compare.
        expect(compared).toBeGreaterThan(10)
    }

    test("settle final ink is byte-identical to the instant freeze", () => {
        const { inkA, inkB } = freezeAndSettle(0, 0)
        expectSameInk(inkA, inkB)
    })

    test("a stall mid-stroke, the same in both runs: the settle still ends on the freeze's ink", () => {
        const { inkA, inkB } = freezeAndSettle(200, 200)
        expectSameInk(inkA, inkB)
    })

    // The red this suite's wall clock gave under load: the ink follows the
    // stroke's timing, so one run's stall is another input.
    test("a stall in one run only moves its taper: the ink is the timing's, not the clock's", () => {
        const { inkA, inkB } = freezeAndSettle(0, 200)
        let differs = 0
        for (const [k, va] of inkA) {
            const vb = inkB.get(k)
            if (vb && Math.abs(vb.size - va.size) > 1e-6) differs++
        }
        expect(differs, "dabs whose final size moved with the stall").toBeGreaterThan(0)
    })

    test("intermediate ticks grow monotonically and stay under the finals", () => {
        const b = collector()
        const { c: cb, clock } = timedCoordinator(engine, b.callback)
        runStroke(cb, clock, true)
        const liftDabCount = b.dabs.length
        const t0 = clock.now()

        let prev = inkByPos(b.dabs)
        let sawPartialTick = false
        for (const dt of [30, 60, 90, 200000]) {
            const still = cb.settleTick(t0 + dt)
            if (still) sawPartialTick = true
            const cur = inkByPos(b.dabs)
            for (const [k, pv] of prev) {
                const cv = cur.get(k)!
                if (cv.size + 1e-9 < pv.size || cv.opacity + 1e-9 < pv.opacity) {
                    throw new Error(`settle shrank ink at ${k} (dt=${dt})`)
                }
            }
            prev = cur
        }
        expect(cb.isSettling).toBe(false)
        // Liveness gates: the settle actually spanned multiple ticks and
        // actually fired dabs after lift.
        expect(sawPartialTick).toBe(true)
        expect(b.dabs.length).toBeGreaterThan(liftDabCount)
    })

    test("finishSettle fast-forwards to the exact freeze finals", () => {
        const a = collector()
        const ra = timedCoordinator(engine, a.callback)
        runStroke(ra.c, ra.clock, false)

        const b = collector()
        const { c: cb, clock } = timedCoordinator(engine, b.callback)
        runStroke(cb, clock, true)
        cb.finishSettle()
        expect(cb.isSettling).toBe(false)
        // Idempotent.
        cb.finishSettle()

        const inkA = inkByPos(a.dabs)
        const inkB = inkByPos(b.dabs)
        for (const [k, va] of inkA) {
            const vb = inkB.get(k)
            if (!vb || Math.abs(vb.size - va.size) > 1e-6) {
                throw new Error(`finishSettle final differs at ${k}`)
            }
        }
    })

    test("a tap resolves instantly (full dab, no settle phase)", () => {
        const b = collector()
        const cb = coordinatorOn(engine, b.callback)
        cb.setCatchupEnabled(true)
        cb.setSettleEnabled(true)
        cb.beginStroke(50, 50, 1.0, TAPER_SETTINGS, "settle-tap")
        cb.endStroke()
        expect(cb.isSettling).toBe(false)
        // The tap fired at the full envelope (Procreate dot behavior).
        const maxSize = Math.max(...b.dabs.map(d => d.size))
        expect(maxSize).toBeGreaterThan(TAPER_SETTINGS.size * 0.99)
    })

    test("explicit-timestamp (replay) strokes never settle", () => {
        const b = collector()
        const cb = coordinatorOn(engine, b.callback)
        cb.setCatchupEnabled(true)
        cb.setSettleEnabled(true)
        cb.beginStroke(0, 0, 1.0, TAPER_SETTINGS, "settle-replay", 100.0)
        for (let i = 1; i <= 10; i++) cb.strokeTo(i * 30, 0, 1.0, 100.0 + i * 0.01)
        cb.endStroke()
        expect(cb.isSettling).toBe(false)
    })

    test("settle disabled keeps today's instant resolve", () => {
        const b = collector()
        const { c: cb, clock } = timedCoordinator(engine, b.callback)
        runStroke(cb, clock, false)
        expect(cb.isSettling).toBe(false)
        expect(cb.settleTick(clock.now() + 1000)).toBe(false)
    })
})
