// Frame States P2 (#538): the lifted anim math + duration/bounce springs.
// scriptapi/anim delegates here (script-anim-v2 pins that surface); these pins
// cover what is NEW: the WWDC23 (duration, bounce) parametrization and presets.

import { describe, test, expect } from "./framework"
import { springDB, SPRING_PRESETS } from "../src/pipeline-core"

function near(a: number, b: number, eps = 1e-6) {
    expect(Math.abs(a - b) < eps).toBe(true)
}

describe("pipeline-core anim: springDB (duration/bounce)", () => {
    test("0 before start, settles at 1 well past the perceptual duration", () => {
        expect(springDB(0, { duration: 0.5 })).toBe(0)
        expect(springDB(-1, { duration: 0.5 })).toBe(0)
        near(springDB(5, { duration: 0.5, bounce: 0 }), 1, 1e-4)
        near(springDB(5, { duration: 0.5, bounce: 0.5 }), 1, 1e-2)
    })

    test("bounce 0 is smooth (never exceeds 1); positive bounce overshoots", () => {
        let maxSmooth = 0
        let maxBouncy = 0
        for (let t = 0; t <= 3; t += 0.01) {
            maxSmooth = Math.max(maxSmooth, springDB(t, { duration: 0.5, bounce: 0 }))
            maxBouncy = Math.max(maxBouncy, springDB(t, { duration: 0.5, bounce: 0.5 }))
        }
        expect(maxSmooth <= 1 + 1e-9).toBe(true)
        expect(maxBouncy > 1.05).toBe(true)
    })

    test("deterministic: same inputs, same output (bake == Play)", () => {
        expect(springDB(0.123, { duration: 0.6, bounce: 0.35 })).toBe(springDB(0.123, { duration: 0.6, bounce: 0.35 }))
    })

    test("negative bounce is truly overdamped (no overshoot, slower than smooth)", () => {
        let peak = 0
        for (let t = 0; t <= 3; t += 0.01) peak = Math.max(peak, springDB(t, { duration: 0.5, bounce: -0.5 }))
        expect(peak <= 1 + 1e-9).toBe(true)
        // Slower than bounce 0 at the same duration, at an early sample point.
        expect(springDB(0.2, { duration: 0.5, bounce: -0.5 }) < springDB(0.2, { duration: 0.5, bounce: 0 })).toBe(true)
    })

    test("presets are (duration, bounce) pairs with the agreed characters", () => {
        expect(SPRING_PRESETS.gentle.bounce).toBe(0)
        expect(SPRING_PRESETS.wobbly.bounce > SPRING_PRESETS.bouncy.bounce).toBe(true)
        expect(SPRING_PRESETS.snappy.duration < SPRING_PRESETS.gentle.duration).toBe(true)
    })
})
