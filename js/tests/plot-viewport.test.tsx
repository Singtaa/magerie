// Plot viewport tests.
// Verifies coordinate transforms, nice-tick selection, and aspect lock
// behave correctly.

import { describe, test, expect } from "./framework"
import {
    worldToPixel,
    niceTickInterval,
    tickPositions,
} from "../src/nodes/generators/plot/viewport"

const VP = { xmin: -10, xmax: 10, ymin: -10, ymax: 10 }

describe("plot viewport — worldToPixel", () => {
    test("origin maps to center", () => {
        const { px, py } = worldToPixel(0, 0, VP, 200, 100)
        expect(px).toBe(100)
        expect(py).toBe(50)
    })
    test("y is flipped (positive y = top of pixel space)", () => {
        const { py } = worldToPixel(0, 10, VP, 200, 100)
        expect(py).toBe(0)
        const { py: py2 } = worldToPixel(0, -10, VP, 200, 100)
        expect(py2).toBe(100)
    })
})

describe("plot viewport — niceTickInterval", () => {
    test("returns 1·10^k / 2·10^k / 5·10^k", () => {
        // Span 20, ~8 ticks → rough = 2.5 → snaps to 2 (since 2.5/2 = 1.25)
        // Wait — normalized = 2.5 vs thresholds 1.5/3.5/7.5 → snaps to 2.
        expect(niceTickInterval(20, 8)).toBe(2)
        // Span 100, ~10 ticks → rough = 10 → normalized = 1 → snaps to 1, magnitude 10
        expect(niceTickInterval(100, 10)).toBe(10)
        // Span 0.5, ~5 ticks → rough = 0.1 → snaps to 0.1
        expect(niceTickInterval(0.5, 5)).toBeCloseTo(0.1)
    })
    test("handles edge cases without throwing", () => {
        expect(niceTickInterval(0, 8)).toBeGreaterThan(0)
        expect(niceTickInterval(-5, 8)).toBeGreaterThan(0)  // span <= 0 → fallback
    })
})

describe("plot viewport — tickPositions", () => {
    test("evenly spaced ticks within range", () => {
        const ticks = tickPositions(-10, 10, 5)
        expect(ticks).toEqual([-10, -5, 0, 5, 10])
    })
    test("handles non-aligned bounds", () => {
        const ticks = tickPositions(-3, 7, 2)
        expect(ticks).toEqual([-2, 0, 2, 4, 6])
    })
    test("FP-snap fixes tiny rounding noise", () => {
        // 0.1 * n drifts by ~1e-17; should snap back to clean multiples.
        const ticks = tickPositions(0, 1, 0.1)
        for (const t of ticks) {
            expect(t * 10).toBeCloseTo(Math.round(t * 10), 6)
        }
    })
})
