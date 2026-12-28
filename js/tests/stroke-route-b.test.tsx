// Route B (#770, docs/native-stroke-engine.md § "Route B timing"): the
// coordinator's timing as a function of the input alone. Pure JS: the
// coordinator is driven the way usePainting drives it (samples queued on
// arrival, drained by the next frame, then tickCatchup at the frame's clock;
// the lift drains and ends; settle frames after), and its dab stream is
// compared across display rates. The dab-stream oracle's js-routeb engine
// holds the same claim through the real app path.

import { describe, test, expect } from "./framework"
import { setStrokeRouteB, isStrokeRouteB, RefireSchedule, REFIRE_SLICES, STROKE_ROUTE_B_DEFAULT, strokeEngineDefaults } from "../src/brush"
import type { BrushSettings } from "../src/brush"
import { coordinatorOn, forEachStrokeEngine } from "./test-helpers"
import type { StrokeEngineName } from "./test-helpers"

// The release alone

/** Fires per frame in the steady state: every grid instant evaluates `n`
 *  items, frames run at `hz` from t0, each running every key up to its clock. */
function firesPerFrame(n: number, hz: number): number[] {
    const sched = new RefireSchedule<number>(1000)
    const counts: number[] = []
    for (let i = 1; i <= hz; i++) {
        let fired = 0
        sched.run(1000 + (i * 1000) / hz, true, () => Array.from({ length: n }, (_, j) => j), () => { fired++ })
        counts.push(fired)
    }
    // Skip the first grid period: R(1) has no predecessor still releasing.
    return counts.slice(Math.ceil(hz / 60))
}

describe("route B release (#770)", () => {
    test("n re-fires run n, n/2, 5n/12 and n/4 a frame at 60, 120, 144 and 240 Hz", () => {
        const n = 120
        const want: Array<[number, number]> = [[60, n], [120, n / 2], [144, (5 * n) / 12], [240, n / 4]]
        for (const [hz, per] of want) {
            const counts = firesPerFrame(n, hz)
            expect(counts.length).toBeGreaterThan(30)
            expect(`${hz} Hz: ${[...new Set(counts)].join(",")}`).toBe(`${hz} Hz: ${per}`)
        }
    })

    test("S(12k) is G(k) bit for bit, and slices partition R(k) newest first", () => {
        const sched = new RefireSchedule<number>(1234.5)
        for (let k = 1; k < 2000; k++) {
            if (sched.releaseTime(k * REFIRE_SLICES) !== sched.gridTime(k)) throw new Error(`S(12*${k}) != G(${k})`)
        }
        // 25 items over 12 slices: ceil(j * 25 / 12) cuts, every item once, in order.
        const order: number[] = []
        sched.run(sched.gridTime(1), true, () => Array.from({ length: 25 }, (_, j) => 24 - j), x => order.push(x))
        sched.drain(x => order.push(x))
        expect(order.join(",")).toBe(Array.from({ length: 25 }, (_, j) => 24 - j).join(","))
    })

    test("equal keys: an evaluation runs first, and its slice 0 before a birth at the same key", () => {
        const sched = new RefireSchedule<string>(0)
        const g1 = sched.gridTime(1)
        sched.birth(g1, "birth@G1")
        const seen: string[] = []
        // 12 items: one per slice, so slice 0 (keyed G(1) itself) holds R1#0.
        sched.run(g1, true, k => Array.from({ length: 12 }, (_, j) => `R${k}#${j}`), x => seen.push(x))
        expect(seen.join(" ")).toBe("R1#0 birth@G1")
        // The other 11 slices wait for their own instants.
        expect(sched.pending).toBe(11)
    })

    test("a lone re-fire runs at G(k) itself (slice 0 is never empty)", () => {
        const sched = new RefireSchedule<string>(0)
        const seen: string[] = []
        sched.run(sched.gridTime(1), true, k => [`R${k}#tip`], x => seen.push(x))
        expect(seen.join(" ")).toBe("R1#tip")
        expect(sched.pending).toBe(0)
    })
})

// The coordinator across display rates

type Ev = { op: "down" | "move"; at: number; x: number; y: number; p: number; ts: number } | { op: "up"; at: number } | { op: "tick"; at: number; k: number }
const EPOCH_S = 4000
const bez = (x0: number, y0: number, cx: number, cy: number, x1: number, y1: number) => (u: number): [number, number] => {
    const a = (1 - u) * (1 - u), b = 2 * u * (1 - u), c = u * u
    return [a * x0 + b * cx + c * x1, a * y0 + b * cy + c * y1]
}
const hump = (u: number) => 0.2 + 0.8 * 4 * u * (1 - u)
const PEN_GAPS = [4, 4, 5, 3, 4, 4, 9, 4, 4, 3, 5, 4, 4, 4, 2, 6, 4, 4]
const LATE_MS = [2, 5, 3, 6, 4]

interface StrokeSpec {
    hz: number; n: number; path: (u: number) => [number, number]
    time?: (i: number) => number; delay?: (i: number) => number; liftMs: number
    /** A silence of `ms` before sample `i` (the pen holds still, the device sends nothing). */
    gap?: { i: number; ms: number }
}
function stroke(s: StrokeSpec): Ev[] {
    const ev: Ev[] = []
    let last = 1000, shift = 0
    for (let i = 0; i < s.n; i++) {
        const u = i / (s.n - 1)
        if (s.gap && i === s.gap.i) shift = s.gap.ms
        const t = (s.time ? s.time(i) : 1000 + (i * 1000) / s.hz) + shift
        const at = s.delay ? t + s.delay(i) : t
        const [x, y] = s.path(u)
        ev.push({ op: i === 0 ? "down" : "move", at, x, y, p: hump(u), ts: EPOCH_S + t / 1000 })
        last = at
    }
    ev.push({ op: "up", at: last + s.liftMs })
    return ev
}
/** The input merged with frames at `hz` from `anchor`. `stall` drops the
 *  frames strictly inside it: one long frame (a loaded machine, a slow tick). */
function withTicks(input: Ev[], anchor: number, hz: number, stall?: { from: number; to: number }): Ev[] {
    let end = -Infinity
    for (const e of input) end = Math.max(end, e.at)
    const all = input.map((e, i) => ({ e, key: 0, i }))
    for (let k = 1; ; k++) {
        const at = anchor + (k * 1000) / hz
        if (at > end) break
        if (stall && at > stall.from && at < stall.to) continue
        all.push({ e: { op: "tick", at, k }, key: 1, i: k })
    }
    all.sort((a, b) => a.e.at - b.e.at || a.key - b.key || a.i - b.i)
    return all.map(a => a.e)
}

/** usePainting's order, minus the canvas: the dab stream as fired, and how
 *  frames cut it (`cuts[i]` is the stream's length when frame `i` ended). */
function play(engine: StrokeEngineName, events: Ev[], anchor: number, hz: number, brush: BrushSettings, settle: boolean): { dabs: string[]; frames: number; cuts: number[] } {
    let clock = events[0].at
    const dabs: string[] = []
    const c = coordinatorOn(engine, d => { dabs.push(`${d.x} ${d.y} ${d.size} ${d.dabOpacity} ${d.rotation} ${d.final}`) }, undefined, () => clock)
    let pending: Array<{ x: number; y: number; p: number; ts: number }> = []
    let off = 0, k = 0, frames = 0
    const cuts: number[] = []
    let active = false, settling = false
    // livePointerCatchup.sampleTime's mapping: the event clock pinned to the
    // stroke clock at the down.
    const drain = () => {
        for (const s of pending) c.strokeTo(s.x, s.y, s.p, undefined, 0, 0, (s.ts * 1000 + off) / 1000)
        pending = []
    }
    const frame = () => {
        frames++
        if (active) { drain(); c.tickCatchup(clock) } else if (settling) settling = c.settleTick(clock)
        cuts.push(dabs.length)
    }
    for (const e of events) {
        clock = e.at
        if (e.op === "down") {
            off = clock - e.ts * 1000
            c.setCatchupEnabled(true)
            c.setSettleEnabled(settle)
            c.beginStroke(e.x, e.y, e.p, brush, "route-b#1", undefined, 0, 0, "pen")
            active = true
        } else if (e.op === "move") {
            pending.push(e)
        } else if (e.op === "up") {
            drain()
            c.endStroke()
            active = false
            settling = c.isSettling
        } else if (e.op === "tick") {
            k = e.k
            frame()
        }
    }
    while (settling) {
        if (++k > 2000) throw new Error("the settle never ended")
        clock = anchor + (k * 1000) / hz
        frame()
    }
    return { dabs, frames, cuts }
}

const INK = { r: 0.1, g: 0.2, b: 0.7 }
/** Pen Taper End Length 1: a 150 ms catch-up. The dab oracle's TAPERED. */
const TAPERED: BrushSettings = { size: 8, color: INK, opacity: 1, spacing: 0.1, blendMode: "normal", taperEndLength: 1, taperSize: 0.8, taperTip: 0.1 }
const S_PATH = bez(30, 40, 240, 128, 40, 220)

interface Family { name: string; rates: Array<{ hz: number; phase?: number }>; spec: StrokeSpec; brush: BrushSettings; settle: boolean }
const FAMILIES: Family[] = [
    // The dab oracle's three tick-rate families (its known-red list).
    { name: "plain", rates: [{ hz: 10 }, { hz: 20 }, { hz: 30 }, { hz: 120 }, { hz: 144 }, { hz: 240 }, { hz: 60, phase: 7 }], spec: { hz: 240, n: 96, path: S_PATH, liftMs: 2 }, brush: TAPERED, settle: false },
    {
        name: "births on a jittered clock", rates: [{ hz: 10 }, { hz: 20 }, { hz: 30 }, { hz: 120 }, { hz: 144 }, { hz: 240 }],
        spec: (() => { const t = [1000]; for (let i = 1; i < 80; i++) t.push(t[i - 1] + PEN_GAPS[i % PEN_GAPS.length]); return { hz: 240, n: 80, path: bez(20, 30, 300, 128, 20, 230), time: (i: number) => t[i], liftMs: 3 } })(),
        brush: { ...TAPERED, size: 20 }, settle: false,
    },
    { name: "late samples", rates: [{ hz: 10 }, { hz: 20 }, { hz: 30 }, { hz: 120 }, { hz: 144 }, { hz: 240 }], spec: { hz: 240, n: 96, path: S_PATH, delay: i => LATE_MS[i % LATE_MS.length], liftMs: 2 }, brush: TAPERED, settle: false },
    // Beyond the oracle: the pause barrier, the settle, and both with late input.
    { name: "a 120 ms pause mid-stroke", rates: [{ hz: 10 }, { hz: 20 }, { hz: 30 }, { hz: 120 }, { hz: 144 }, { hz: 240 }], spec: { hz: 240, n: 96, path: S_PATH, liftMs: 2, gap: { i: 40, ms: 120 } }, brush: TAPERED, settle: false },
    { name: "the settle after the lift", rates: [{ hz: 10 }, { hz: 20 }, { hz: 30 }, { hz: 120 }, { hz: 144 }, { hz: 240 }], spec: { hz: 240, n: 96, path: S_PATH, liftMs: 2 }, brush: TAPERED, settle: true },
    { name: "late samples around a 200 ms pause, then the settle", rates: [{ hz: 10 }, { hz: 20 }, { hz: 30 }, { hz: 120 }, { hz: 144 }, { hz: 240 }], spec: { hz: 240, n: 96, path: S_PATH, delay: i => LATE_MS[i % LATE_MS.length], liftMs: 2, gap: { i: 50, ms: 200 } }, brush: TAPERED, settle: true },
]

function firstDiff(a: string[], b: string[]): string | null {
    let i = 0
    while (i < a.length && i < b.length && a[i] === b[i]) i++
    return i === a.length && i === b.length ? null : `dab ${i} of ${b.length} (60 Hz has ${a.length})`
}

function compareFamily(engine: StrokeEngineName, f: Family): string[] {
    const base = play(engine, withTicks(stroke(f.spec), 1000, 60), 1000, 60, f.brush, f.settle)
    expect(base.dabs.length).toBeGreaterThan(100)
    const diffs: string[] = []
    for (const r of f.rates) {
        const anchor = 1000 + (r.phase ?? 0)
        const run = play(engine, withTicks(stroke(f.spec), anchor, r.hz), anchor, r.hz, f.brush, f.settle)
        const d = firstDiff(base.dabs, run.dabs)
        if (d) diffs.push(`${f.name} at ${r.hz} Hz${r.phase ? ` +${r.phase} ms` : ""}: ${d}`)
    }
    return diffs
}

forEachStrokeEngine("route B across display rates (#770)", (engine) => {
    test("route B on: every family commits its 60 Hz stream at every rate", () => {
        setStrokeRouteB(true)
        try {
            const diffs = FAMILIES.flatMap(f => compareFamily(engine, f))
            expect(diffs.join("\n")).toBe("")
        } finally {
            setStrokeRouteB(STROKE_ROUTE_B_DEFAULT)
        }
    })

    test("the release spreads each grid instant's re-fires evenly: n a frame at 60 Hz, 6n at 10, n/2 at 120, 5n/12 at 144, n/4 at 240", () => {
        // A straight stroke at constant speed and full pressure, sampled at
        // 240 Hz and delivered 20 ms early so neither the watermark nor the
        // Catmull-Rom cap holds a frame back: each frame runs exactly the
        // slices keyed up to its clock, 720 / hz of the 12. Mid-stroke every
        // grid instant evaluates n or n + 1 re-fires, so a frame carries
        // n x 60 / hz of them, give or take one per grid instant it spans
        // (six at 10 Hz), and nothing is skipped.
        const events: Ev[] = []
        for (let i = 0; i < 480; i++) {
            const t = 1000 + (i * 1000) / 240
            events.push({ op: i === 0 ? "down" : "move", at: i === 0 ? t : Math.max(1000, t - 20), x: 20 + i * 2, y: 100, p: 1, ts: EPOCH_S + t / 1000 })
        }
        events.push({ op: "up", at: events[events.length - 1].at + 2 })
        /** Re-fires (a dab at a position already drawn) per frame, for the
         *  frames between 400 and 1600 ms into the stroke. */
        const refires = (hz: number): number[] => {
            const r = play(engine, withTicks(events, 1000, hz), 1000, hz, TAPERED, false)
            const seen = new Set<string>()
            const counts: number[] = []
            let from = 0
            r.cuts.forEach((to, i) => {
                let n = 0
                for (let j = from; j < to; j++) {
                    const at = r.dabs[j].split(" ", 2).join(" ")
                    if (seen.has(at)) n++
                    else seen.add(at)
                }
                from = to
                const t = ((i + 1) * 1000) / hz
                if (t >= 400 && t <= 1600) counts.push(n)
            })
            return counts
        }
        const mean = (xs: number[]) => xs.reduce((a, x) => a + x, 0) / xs.length
        const n = mean(refires(60))
        expect(n).toBeGreaterThan(24)
        for (const hz of [10, 60, 120, 144, 240]) {
            const counts = refires(hz)
            expect(counts.length).toBeGreaterThan(hz / 10)
            const even = Math.max(...counts) - Math.min(...counts) <= Math.max(1, 60 / hz)
            expect(even ? "even" : `${hz} Hz: ${[...new Set(counts)].join(",")} re-fires a frame`).toBe("even")
            expect(Math.abs(mean(counts) * hz / 60 - n)).toBeLessThan(0.05 * n)
        }
    })

    test("one 100 ms frame mid-stroke (a loaded machine) commits the steady 120 Hz stream", () => {
        setStrokeRouteB(true)
        try {
            const diffs: string[] = []
            for (const f of FAMILIES) {
                const steady = play(engine, withTicks(stroke(f.spec), 1000, 120), 1000, 120, f.brush, f.settle)
                const hitch = play(engine, withTicks(stroke(f.spec), 1000, 120, { from: 1150, to: 1250 }), 1000, 120, f.brush, f.settle)
                expect(hitch.frames).toBeLessThan(steady.frames)
                const d = firstDiff(steady.dabs, hitch.dabs)
                if (d) diffs.push(`${f.name}: ${d}`)
            }
            expect(diffs.join("\n")).toBe("")
        } finally {
            setStrokeRouteB(STROKE_ROUTE_B_DEFAULT)
        }
    })

    test("a sample taken below the horizon frames already ran is born at W: where below it was taken does not matter", () => {
        // From sample 40 on, delivery stalls 100 ms behind the pen: the input
        // goes quiet, W follows the frame clock, and frames run to about 67 ms
        // past sample 40's time before it arrives. Samples 40-47 (33 ms of
        // pen time) arrive below that horizon, so each is born at W and its
        // own time no longer reaches the stream: moving them 3 ms earlier
        // commits the same stream. Liveness: the stall does change the stream
        // against on-time delivery.
        setStrokeRouteB(true)
        try {
            const base: StrokeSpec = { hz: 240, n: 96, path: S_PATH, liftMs: 2 }
            const stalled: StrokeSpec = { ...base, delay: i => (i >= 40 ? 100 : 0) }
            const earlier: StrokeSpec = { ...stalled, time: i => 1000 + (i * 1000) / 240 - (i >= 40 && i <= 47 ? 3 : 0) }
            const run = (spec: StrokeSpec) => play(engine, withTicks(stroke(spec), 1000, 120), 1000, 120, TAPERED, false).dabs
            const late = run(stalled)
            expect(firstDiff(run(base), late)).not.toBe(null)
            expect(firstDiff(late, run(earlier))).toBe(null)
        } finally {
            setStrokeRouteB(STROKE_ROUTE_B_DEFAULT)
        }
    })

    test("a timestamp that runs backwards or repeats is born at the newest sample's time, as before the late rule", () => {
        // Samples 41 and 42 carry times at or before sample 40's: a device
        // glitch, on time, above the executed horizon. Each is born at the
        // newest sample's time, so the stream equals the one where both carry
        // sample 40's time exactly. Liveness: the glitch is not a no-op (the
        // stream differs from the clean stroke).
        setStrokeRouteB(true)
        try {
            const t = (i: number) => 1000 + (i * 1000) / 240
            const glitch = (t41: number, t42: number): StrokeSpec => ({ hz: 240, n: 96, path: S_PATH, liftMs: 2, time: i => (i === 41 ? t41 : i === 42 ? t42 : t(i)), delay: i => (i === 41 ? t(41) - t41 : i === 42 ? t(42) - t42 : 0) })
            const run = (spec: StrokeSpec) => play(engine, withTicks(stroke(spec), 1000, 120), 1000, 120, TAPERED, false).dabs
            const clamped = run(glitch(t(40), t(40)))
            expect(firstDiff(run({ hz: 240, n: 96, path: S_PATH, liftMs: 2 }), clamped)).not.toBe(null)
            expect(firstDiff(clamped, run(glitch(t(40) - 3, t(40))))).toBe(null)
            expect(firstDiff(clamped, run(glitch(t(40), t(40) - 2)))).toBe(null)
        } finally {
            setStrokeRouteB(STROKE_ROUTE_B_DEFAULT)
        }
    })

    test("a sample timed before the pen-down is born at the pen-down: how far before does not matter", () => {
        // The first frame comes after the down; a sample whose time is below
        // T0 is below the horizon the down itself ran.
        setStrokeRouteB(true)
        try {
            const at = (before: number): StrokeSpec => ({ hz: 240, n: 96, path: S_PATH, liftMs: 2, time: i => (i === 1 ? 1000 - before : 1000 + (i * 1000) / 240), delay: i => (i === 1 ? before + 4 : 0) })
            const run = (spec: StrokeSpec) => play(engine, withTicks(stroke(spec), 1000, 60), 1000, 60, TAPERED, false).dabs
            const a = run(at(5))
            expect(a.length).toBeGreaterThan(100)
            expect(firstDiff(a, run(at(20)))).toBe(null)
        } finally {
            setStrokeRouteB(STROKE_ROUTE_B_DEFAULT)
        }
    })

    test("route B off: today's engine still differs by rate in every family (the oracle's known red)", () => {
        // The liveness of the test above: these inputs do separate the rates.
        setStrokeRouteB(false)
        try {
            for (const f of FAMILIES) {
                expect(`${f.name}: ${compareFamily(engine, f).length}`).toBe(`${f.name}: ${f.rates.length}`)
            }
        } finally {
            setStrokeRouteB(STROKE_ROUTE_B_DEFAULT)
        }
    })

    test("the switch starts from the environment's default, and an untapered stroke is the same stream either way", () => {
        const env = (name: string) => magerie.getenv?.(name)
        expect(STROKE_ROUTE_B_DEFAULT).toBe(strokeEngineDefaults(env("MAGERIE_STROKE_ENGINE"), env("MAGERIE_STROKE_ROUTE")).routeB)
        expect(isStrokeRouteB()).toBe(STROKE_ROUTE_B_DEFAULT)
        // An untapered brush has no catch-up, so route B never engages: births
        // fire on production, in input order, at every rate.
        const plain: BrushSettings = { size: 8, color: INK, opacity: 1, spacing: 0.1, blendMode: "normal" }
        setStrokeRouteB(true)
        try {
            const spec: StrokeSpec = { hz: 240, n: 96, path: S_PATH, liftMs: 2 }
            const on = play(engine, withTicks(stroke(spec), 1000, 120), 1000, 120, plain, false)
            setStrokeRouteB(false)
            const off = play(engine, withTicks(stroke(spec), 1000, 120), 1000, 120, plain, false)
            expect(on.dabs.length).toBeGreaterThan(100)
            expect(firstDiff(off.dabs, on.dabs)).toBe(null)
        } finally {
            setStrokeRouteB(STROKE_ROUTE_B_DEFAULT)
        }
    })
})

describe("stroke engine defaults (#770)", () => {
    test("native with route B; MAGERIE_STROKE_ENGINE=js is today's whole engine; MAGERIE_STROKE_ROUTE bisects either way", () => {
        // [MAGERIE_STROKE_ENGINE, MAGERIE_STROKE_ROUTE, native, route B]
        const matrix: Array<[string | undefined, string | undefined, boolean, boolean]> = [
            [undefined, undefined, true, true],
            ["", "", true, true],
            ["js", "", false, false],
            ["", "a", true, false],
            ["js", "b", false, true],
            ["", "b", true, true],
            ["js", "a", false, false],
            ["native", "", true, true],
            ["", "c", true, true],
        ]
        const got = matrix.map(([e, r]) => {
            const d = strokeEngineDefaults(e, r)
            return `${e}/${r}: native=${d.native} routeB=${d.routeB}`
        })
        expect(got).toEqual(matrix.map(([e, r, n, b]) => `${e}/${r}: native=${n} routeB=${b}`))
    })
})
