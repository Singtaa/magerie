// Signal channel math (docs/signal-design.md): the pure array ops every signal
// node is a wrapper over. Unit-level on purpose - a channel is a value, so its
// behaviour is testable without a pipeline, a clock, or an audio file.

import { describe, test, expect } from "./framework"
import {
    EMPTY_CHANNEL, isUsableChannel, makeChannel, sampleChannel, mapChannel,
    resampleChannel, overlayChannel, constantChannel, smoothChannel,
    remapChannel, gateChannel, pruneCollinear,
} from "../src/signal"

const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol

describe("Signal channels: sampling", () => {
    test("linear between samples, HOLD outside the span", () => {
        const ch = makeChannel([0, 1, 0], 1)          // t = 0, 1, 2
        expect(ch.duration).toBe(3)
        expect(sampleChannel(ch, 0)).toBe(0)
        expect(near(sampleChannel(ch, 0.5), 0.5)).toBe(true)
        expect(sampleChannel(ch, 1)).toBe(1)
        expect(near(sampleChannel(ch, 1.5), 0.5)).toBe(true)
        // Hold, not wrap and not zero.
        expect(sampleChannel(ch, -10)).toBe(0)
        expect(sampleChannel(ch, 99)).toBe(0)
    })

    test("start offsets the whole channel", () => {
        const ch = makeChannel([0, 1], 1, 5)
        expect(sampleChannel(ch, 5)).toBe(0)
        expect(sampleChannel(ch, 6)).toBe(1)
        expect(sampleChannel(ch, 0)).toBe(0)          // before start: holds values[0]
    })

    test("an unusable channel returns the caller's fallback, not zero", () => {
        expect(isUsableChannel(EMPTY_CHANNEL)).toBe(false)
        expect(sampleChannel(EMPTY_CHANNEL, 1, 0.75)).toBe(0.75)
        expect(sampleChannel(null, 1, -3)).toBe(-3)
        expect(makeChannel([], 30)).toBe(EMPTY_CHANNEL)
        expect(makeChannel([1, 2], 0)).toBe(EMPTY_CHANNEL)
    })
})

describe("Signal channels: shaping", () => {
    test("map keeps the timing, resample keeps the span", () => {
        const ch = makeChannel([0, 1, 2, 3], 2)       // 2 s at 2 Hz
        const doubled = mapChannel(ch, v => v * 2)
        expect(doubled.hz).toBe(2)
        expect(doubled.values).toEqual([0, 2, 4, 6])
        const up = resampleChannel(ch, 4)
        expect(up.hz).toBe(4)
        expect(near(up.duration, 2)).toBe(true)
        expect(near(sampleChannel(up, 0.5), sampleChannel(ch, 0.5), 1e-3)).toBe(true)
    })

    test("overlay lays a source into its slot and takes the max", () => {
        const base = constantChannel(0, 2, 0, 4)      // 4 s of silence at 2 Hz
        const burst = makeChannel([1, 1], 2, 2)       // 1 s of 1.0 starting at t=2
        const out = overlayChannel(base, burst)
        expect(sampleChannel(out, 0)).toBe(0)
        expect(sampleChannel(out, 2)).toBe(1)
        expect(sampleChannel(out, 3.5)).toBe(0)
    })

    test("smooth on a channel is a pure function: the same t reads the same value", () => {
        const ch = makeChannel([0, 1, 1, 0, 0, 1], 10)
        const a = smoothChannel(ch, 0.5)
        const b = smoothChannel(ch, 0.5)
        expect(a.values).toEqual(b.values)
        // It smooths (the step is no longer instant) but stays bounded.
        expect(a.values[1] < 1).toBe(true)
        expect(a.values.every(v => v >= 0 && v <= 1)).toBe(true)
    })

    test("remap on a channel matches the scalar math, clamped", () => {
        const ch = makeChannel([0, 0.5, 1, 2], 1)
        const out = remapChannel(ch, 0, 1, 10, 20, true)
        expect(out.values).toEqual([10, 15, 20, 20])
        const loose = remapChannel(ch, 0, 1, 10, 20, false)
        expect(loose.values[3]).toBe(30)
    })
})

describe("Signal channels: gate", () => {
    const opts = { threshold: 0.5, hysteresis: 0.2, attackMs: 0, releaseMs: 0, holdMs: 0 }

    test("opens above the threshold and closes below threshold - hysteresis", () => {
        // 0.4 is below the OPEN point but above the CLOSE point (0.3), so once
        // open it must stay open - that is what hysteresis buys.
        const ch = makeChannel([0, 0.6, 0.4, 0.2, 0], 1000)
        const g = gateChannel(ch, opts)
        expect(g.values[0]).toBe(0)
        expect(g.values[1]).toBe(1)
        expect(g.values[2]).toBe(1)     // still open: 0.4 > 0.3
        expect(g.values[3]).toBe(0)     // closed: 0.2 < 0.3
    })

    test("hold keeps it open across a gap, then it closes", () => {
        // 10 Hz: one sample is 100 ms, so holdMs 250 spans two quiet samples.
        const ch = makeChannel([1, 0, 0, 0, 0], 10)
        const g = gateChannel(ch, { ...opts, holdMs: 250 })
        expect(g.values[0]).toBe(1)
        expect(g.values[1]).toBe(1)     // held
        expect(g.values[2]).toBe(1)     // held
        expect(g.values[4]).toBe(0)     // hold spent
    })

    test("attack and release ramp instead of switching", () => {
        const ch = makeChannel([1, 1, 1, 0, 0, 0, 0], 10)   // 100 ms per sample
        const g = gateChannel(ch, { ...opts, attackMs: 200, releaseMs: 200, holdMs: 0 })
        expect(g.values[0] > 0 && g.values[0] < 1).toBe(true)    // ramping up
        expect(g.values[0] < g.values[1]).toBe(true)
        expect(g.values[2]).toBe(1)                               // fully open
        expect(g.values[3] < 1 && g.values[3] > 0).toBe(true)    // ramping down
        expect(g.values.every(v => v >= 0 && v <= 1)).toBe(true)
    })

    test("a silent channel never opens", () => {
        const g = gateChannel(makeChannel(new Array(50).fill(0.02), 30), opts)
        expect(g.values.every(v => v === 0)).toBe(true)
    })
})

describe("Signal channels: pruning", () => {
    test("a flat run collapses to its endpoints; a corner survives", () => {
        const flat = Array.from({ length: 20 }, (_, i) => ({ t: i, v: 0 }))
        const pruned = pruneCollinear(flat, k => k.t, k => [k.v], 1e-3)
        expect(pruned.length).toBe(2)

        const stepped = [
            { t: 0, v: 0 }, { t: 1, v: 0 }, { t: 2, v: 1 }, { t: 3, v: 1 },
        ]
        const kept = pruneCollinear(stepped, k => k.t, k => [k.v], 1e-3)
        // The two corners plus the endpoints; nothing here is on a line.
        expect(kept.length).toBe(4)
    })

    test("pruning preserves the sampled shape within eps", () => {
        const ramp = Array.from({ length: 60 }, (_, i) => ({ t: i / 30, v: i / 59 }))
        const pruned = pruneCollinear(ramp, k => k.t, k => [k.v], 1 / 512)
        expect(pruned.length < ramp.length).toBe(true)
        // Reconstruct at the original times by linear interpolation.
        const at = (t: number) => {
            if (t <= pruned[0].t) return pruned[0].v
            const last = pruned[pruned.length - 1]
            if (t >= last.t) return last.v
            for (let i = 0; i + 1 < pruned.length; i++) {
                const a = pruned[i], b = pruned[i + 1]
                if (t >= a.t && t <= b.t) return a.v + (b.v - a.v) * ((t - a.t) / (b.t - a.t))
            }
            return last.v
        }
        for (const k of ramp) expect(Math.abs(at(k.t) - k.v) <= 1 / 256).toBe(true)
    })
})
