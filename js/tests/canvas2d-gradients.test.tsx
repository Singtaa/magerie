// Tests for Canvas2D gradient factories.
// Verify the Canvas-style API translates correctly to native createGradientTexture
// with the expected gradientType (0=linear, 1=radial, 2=conic).

import { describe, test, expect } from "./framework"
import {
    createLinearGradient,
    createRadialGradient,
    createConicGradient,
    gradientStopsToRamp,
    MAX_GRADIENT_STOPS,
} from "../src/canvas2d"
import { createMockGPU } from "./test-helpers"
import type { GPUContext } from "../src/pipeline"

function captureCalls() {
    const calls: unknown[][] = []
    const { gpu: baseGpu } = createMockGPU()
    const gpu: GPUContext = {
        ...baseGpu,
        createGradientTexture: (...args: unknown[]) => {
            calls.push(args)
            return "tex-1"
        },
    } as unknown as GPUContext
    return { gpu, calls }
}

describe("Canvas2D gradient factories", () => {
    test("createLinearGradient → gradientType=0", () => {
        const { gpu, calls } = captureCalls()
        createLinearGradient(gpu, {
            width: 100, height: 100, angle: Math.PI / 4,
            startColor: { r: 1, g: 0, b: 0, a: 1 },
            endColor: { r: 0, g: 0, b: 1, a: 1 },
        })
        expect(calls.length).toBe(1)
        const [w, h, type, angle] = calls[0]
        expect(w).toBe(100)
        expect(h).toBe(100)
        expect(type).toBe(0)
        expect(angle).toBeCloseTo(Math.PI / 4, 5)
    })

    test("createRadialGradient → gradientType=1, center coords passed through", () => {
        const { gpu, calls } = captureCalls()
        createRadialGradient(gpu, {
            width: 200, height: 50, centerX: 0.25, centerY: 0.75,
            startColor: { r: 1, g: 1, b: 1, a: 1 },
            endColor: { r: 0, g: 0, b: 0, a: 0 },
        })
        const [w, h, type, _angle, cx, cy] = calls[0]
        expect(w).toBe(200)
        expect(h).toBe(50)
        expect(type).toBe(1)
        expect(cx).toBe(0.25)
        expect(cy).toBe(0.75)
    })

    test("createConicGradient → gradientType=2, angle + center passed through", () => {
        const { gpu, calls } = captureCalls()
        createConicGradient(gpu, {
            width: 64, height: 64, angle: Math.PI, centerX: 0.5, centerY: 0.5,
            startColor: { r: 1, g: 0, b: 0, a: 1 },
            endColor: { r: 0, g: 1, b: 0, a: 1 },
        })
        const [, , type, angle, cx, cy] = calls[0]
        expect(type).toBe(2)
        expect(angle).toBeCloseTo(Math.PI, 5)
        expect(cx).toBe(0.5)
        expect(cy).toBe(0.5)
    })

    test("colors flow through as a two-stop array (#575)", () => {
        const { gpu, calls } = captureCalls()
        const start = { r: 0.1, g: 0.2, b: 0.3, a: 0.4 }
        const end = { r: 0.5, g: 0.6, b: 0.7, a: 0.8 }
        createConicGradient(gpu, {
            width: 32, height: 32, angle: 0, centerX: 0.5, centerY: 0.5,
            startColor: start, endColor: end,
        })
        // 7th arg is the flat [pos, r, g, b, a, ...] stops array: start@0, end@1.
        const stops = calls[0][6]
        expect(stops).toEqual([0, 0.1, 0.2, 0.3, 0.4, 1, 0.5, 0.6, 0.7, 0.8])
    })
})

describe("gradientStopsToRamp (#841)", () => {
    const c = (r: number) => ({ r, g: 0, b: 0, a: 1 })

    test("sorts by offset and keeps the order of equal offsets (a hard edge)", () => {
        const { ramp, truncated } = gradientStopsToRamp([
            { offset: 1, color: c(0.9) },
            { offset: 0.5, color: c(0.1) },
            { offset: 0.5, color: c(0.2) },
            { offset: 0, color: c(0) },
        ])
        expect(truncated).toBe(false)
        expect(ramp.filter((_, i) => i % 5 === 0)).toEqual([0, 0.5, 0.5, 1])
        expect(ramp.filter((_, i) => i % 5 === 1)).toEqual([0, 0.1, 0.2, 0.9])
    })

    test("clamps offsets to 0..1", () => {
        const { ramp } = gradientStopsToRamp([{ offset: -0.5, color: c(0) }, { offset: 2, color: c(1) }])
        expect(ramp[0]).toBe(0)
        expect(ramp[5]).toBe(1)
    })

    test("past the cap keeps the first stops and the last", () => {
        const stops = Array.from({ length: 20 }, (_, i) => ({ offset: i / 19, color: c(i / 19) }))
        const { ramp, truncated } = gradientStopsToRamp(stops)
        expect(truncated).toBe(true)
        expect(ramp.length).toBe(MAX_GRADIENT_STOPS * 5)
        expect(ramp[(MAX_GRADIENT_STOPS - 2) * 5]).toBeCloseTo(14 / 19, 6)
        expect(ramp.slice(-5)).toEqual([1, 1, 0, 0, 1])
    })
})
