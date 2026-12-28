// magerie.anim pure-helper unit tests (#422 P3).
//
// These are the bake-reproducibility contract in test form: every helper is a
// pure function of its arguments, so identical args MUST give identical results
// (no RNG / wall clock). Also pins the documented shapes: easing clamps its
// domain, envelope's ramp boundaries, typewriter's reveal boundaries, and that
// shake stays bounded by amp and decorrelates by seed.

import { describe, test, expect } from "./framework"
import { scriptAnim } from "../src/nodes/scriptapi"

const { ease, envelope, shake, typewriter } = scriptAnim

describe("magerie.anim.ease (#422 P3)", () => {
    const curves = ["linear", "inQuad", "outQuad", "inOutQuad", "inCubic", "outCubic", "inOutCubic", "outBack", "outElastic"] as const

    test("every curve maps the endpoints 0 -> 0 and 1 -> 1", () => {
        // outBack / outElastic reach the endpoints within float epsilon, not bit-exact.
        for (const name of curves) {
            expect(Math.abs(ease[name](0)) < 1e-9).toBe(true)
            expect(Math.abs(ease[name](1) - 1) < 1e-9).toBe(true)
        }
    })

    test("the domain is clamped to 0..1 (no overshoot from out-of-range input)", () => {
        for (const name of curves) {
            expect(ease[name](-5)).toBe(ease[name](0))   // below 0 clamps to the 0 result
            expect(ease[name](5)).toBe(ease[name](1))    // above 1 clamps to the 1 result
        }
    })

    test("monotone curves are increasing across the domain", () => {
        // outBack / outElastic overshoot by design, so exclude them here.
        for (const name of ["linear", "inQuad", "outQuad", "inOutQuad", "inCubic", "outCubic", "inOutCubic"] as const) {
            let prev = -Infinity
            for (let i = 0; i <= 10; i++) {
                const v = ease[name](i / 10)
                expect(v >= prev - 1e-9).toBe(true)
                prev = v
            }
        }
    })
})

describe("magerie.anim.envelope (#422 P3)", () => {
    test("ramps up over fadeIn, holds, ramps down ending at duration", () => {
        const o = { fadeIn: 0.5, fadeOut: 0.5, duration: 2 }
        expect(envelope(0, o)).toBe(0)          // fade-in start
        expect(envelope(0.25, o)).toBe(0.5)     // mid fade-in
        expect(envelope(0.5, o)).toBe(1)        // fully in
        expect(envelope(1, o)).toBe(1)          // hold
        expect(envelope(1.75, o)).toBe(0.5)     // mid fade-out
        expect(envelope(2, o)).toBe(0)          // fade-out end
    })

    test("no fades -> always 1; result is clamped to 0..1", () => {
        expect(envelope(0, { duration: 2 })).toBe(1)
        expect(envelope(1, { duration: 2 })).toBe(1)
        // Past the end with a fadeOut clamps to 0, never negative.
        expect(envelope(3, { fadeOut: 0.5, duration: 2 })).toBe(0)
    })

    test("deterministic", () => {
        const o = { fadeIn: 0.3, fadeOut: 0.3, duration: 2 }
        expect(envelope(1.9, o)).toBe(envelope(1.9, o))
    })
})

describe("magerie.anim.typewriter (#422 P3)", () => {
    test("reveals cps chars/sec after delay, clamped to the string", () => {
        expect(typewriter("hello", 0, { cps: 10 })).toBe("")       // n = 0
        expect(typewriter("hello", 0.35, { cps: 10 })).toBe("hel") // floor(3.5)
        expect(typewriter("hello", 100, { cps: 10 })).toBe("hello") // clamped to length
    })

    test("nothing shows before delay", () => {
        expect(typewriter("hello", 0.25, { cps: 10, delay: 0.5 })).toBe("")
        // Use binary-exact times (0.75, 0.5): (0.75 - 0.5) * 10 = 2.5 -> 2 chars.
        expect(typewriter("hello", 0.75, { cps: 10, delay: 0.5 })).toBe("he")
    })

    test("defaults (cps 20, delay 0) and determinism", () => {
        expect(typewriter("abcd", 0.1)).toBe("ab")   // 0.1 * 20 = 2
        expect(typewriter("abcd", 0.1)).toBe(typewriter("abcd", 0.1))
    })
})

describe("magerie.anim.shake (#422 P3)", () => {
    test("stays bounded by amp on both axes across time", () => {
        const amp = 3
        for (let i = 0; i <= 40; i++) {
            const t = i / 10
            const { x, y } = shake(t, { amp, seed: 1 })
            expect(Math.abs(x) <= amp + 1e-9).toBe(true)
            expect(Math.abs(y) <= amp + 1e-9).toBe(true)
        }
    })

    test("deterministic: identical args -> identical result", () => {
        const a = shake(0.7, { freq: 12, amp: 2, seed: 5 })
        const b = shake(0.7, { freq: 12, amp: 2, seed: 5 })
        expect(a.x).toBe(b.x)
        expect(a.y).toBe(b.y)
    })

    test("different seeds decorrelate (do not sync)", () => {
        const a = shake(0.7, { seed: 1 })
        const b = shake(0.7, { seed: 2 })
        expect(a.x !== b.x || a.y !== b.y).toBe(true)
    })

    test("x and y differ (independent axes)", () => {
        const { x, y } = shake(0.33, { seed: 7 })
        expect(x !== y).toBe(true)
    })
})
