// OKLCH Color Space Tests

import { describe, test, expect } from "./framework"
import {
    srgbToOklch,
    oklchToSrgb,
    srgbToOklab,
    oklabToSrgb,
    clampRgb,
    srgbToLinear,
    linearToSrgb,
} from "../src/utils"

describe("OKLCH color space", () => {

    describe("sRGB <-> linear", () => {
        test("round-trips through linear and back", () => {
            for (const v of [0, 0.04045, 0.1, 0.5, 0.75, 1.0]) {
                const linear = srgbToLinear(v)
                const back = linearToSrgb(linear)
                expect(Math.abs(back - v)).toBeLessThan(1e-6)
            }
        })

        test("0 maps to 0, 1 maps to 1", () => {
            expect(srgbToLinear(0)).toBe(0)
            expect(Math.abs(srgbToLinear(1) - 1)).toBeLessThan(1e-10)
            expect(linearToSrgb(0)).toBe(0)
            expect(Math.abs(linearToSrgb(1) - 1)).toBeLessThan(1e-10)
        })
    })

    describe("sRGB <-> OKLAB round-trip", () => {
        test("black", () => {
            const lab = srgbToOklab(0, 0, 0)
            expect(Math.abs(lab.L)).toBeLessThan(1e-6)
            const rgb = oklabToSrgb(lab.L, lab.a, lab.b)
            expect(Math.abs(rgb.r)).toBeLessThan(1e-6)
            expect(Math.abs(rgb.g)).toBeLessThan(1e-6)
            expect(Math.abs(rgb.b)).toBeLessThan(1e-6)
        })

        test("white", () => {
            const lab = srgbToOklab(1, 1, 1)
            expect(Math.abs(lab.L - 1)).toBeLessThan(1e-4)
            const rgb = oklabToSrgb(lab.L, lab.a, lab.b)
            expect(Math.abs(rgb.r - 1)).toBeLessThan(1e-4)
            expect(Math.abs(rgb.g - 1)).toBeLessThan(1e-4)
            expect(Math.abs(rgb.b - 1)).toBeLessThan(1e-4)
        })

        test("primary colors round-trip", () => {
            for (const [r, g, b] of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
                const lab = srgbToOklab(r, g, b)
                const back = oklabToSrgb(lab.L, lab.a, lab.b)
                expect(Math.abs(back.r - r)).toBeLessThan(1e-4)
                expect(Math.abs(back.g - g)).toBeLessThan(1e-4)
                expect(Math.abs(back.b - b)).toBeLessThan(1e-4)
            }
        })
    })

    describe("sRGB <-> OKLCH round-trip", () => {
        test("primary and secondary colors", () => {
            const colors = [
                [1, 0, 0],    // red
                [0, 1, 0],    // green
                [0, 0, 1],    // blue
                [1, 1, 0],    // yellow
                [0, 1, 1],    // cyan
                [1, 0, 1],    // magenta
                [0.5, 0.3, 0.8], // arbitrary
            ]
            for (const [r, g, b] of colors) {
                const lch = srgbToOklch(r, g, b)
                const back = oklchToSrgb(lch.L, lch.C, lch.H)
                expect(Math.abs(back.r - r)).toBeLessThan(1e-4)
                expect(Math.abs(back.g - g)).toBeLessThan(1e-4)
                expect(Math.abs(back.b - b)).toBeLessThan(1e-4)
            }
        })

        test("achromatic colors have zero chroma", () => {
            for (const v of [0, 0.25, 0.5, 0.75, 1]) {
                const lch = srgbToOklch(v, v, v)
                expect(lch.C).toBeLessThan(1e-6)
                expect(lch.H).toBe(0) // achromatic convention
            }
        })

        test("lightness increases with brightness", () => {
            const dark = srgbToOklch(0.2, 0.2, 0.2)
            const mid = srgbToOklch(0.5, 0.5, 0.5)
            const bright = srgbToOklch(0.8, 0.8, 0.8)
            expect(dark.L).toBeLessThan(mid.L)
            expect(mid.L).toBeLessThan(bright.L)
        })

        test("hue is in 0-360 range", () => {
            const red = srgbToOklch(1, 0, 0)
            const green = srgbToOklch(0, 1, 0)
            const blue = srgbToOklch(0, 0, 1)
            expect(red.H).toBeGreaterThanOrEqual(0)
            expect(red.H).toBeLessThan(360)
            expect(green.H).toBeGreaterThanOrEqual(0)
            expect(green.H).toBeLessThan(360)
            expect(blue.H).toBeGreaterThanOrEqual(0)
            expect(blue.H).toBeLessThan(360)
        })
    })

    describe("clampRgb", () => {
        test("clamps out-of-gamut values", () => {
            const clamped = clampRgb({ r: -0.1, g: 1.2, b: 0.5 })
            expect(clamped.r).toBe(0)
            expect(clamped.g).toBe(1)
            expect(clamped.b).toBe(0.5)
        })

        test("passes through in-gamut values", () => {
            const result = clampRgb({ r: 0.3, g: 0.6, b: 0.9 })
            expect(result.r).toBe(0.3)
            expect(result.g).toBe(0.6)
            expect(result.b).toBe(0.9)
        })
    })

    describe("known OKLCH values", () => {
        test("red has expected approximate OKLCH values", () => {
            const red = srgbToOklch(1, 0, 0)
            // Red: L ≈ 0.628, C ≈ 0.258, H ≈ 29°
            expect(Math.abs(red.L - 0.628)).toBeLessThan(0.01)
            expect(Math.abs(red.C - 0.258)).toBeLessThan(0.01)
            expect(Math.abs(red.H - 29)).toBeLessThan(2)
        })

        test("pure green has expected approximate OKLCH values", () => {
            const green = srgbToOklch(0, 1, 0)
            // Green: L ≈ 0.866, C ≈ 0.295, H ≈ 142°
            expect(Math.abs(green.L - 0.866)).toBeLessThan(0.01)
            expect(Math.abs(green.C - 0.295)).toBeLessThan(0.01)
            expect(Math.abs(green.H - 142)).toBeLessThan(2)
        })

        test("pure blue has expected approximate OKLCH values", () => {
            const blue = srgbToOklch(0, 0, 1)
            // Blue: L ≈ 0.452, C ≈ 0.313, H ≈ 264°
            expect(Math.abs(blue.L - 0.452)).toBeLessThan(0.01)
            expect(Math.abs(blue.C - 0.313)).toBeLessThan(0.01)
            expect(Math.abs(blue.H - 264)).toBeLessThan(2)
        })
    })
})
