// QuickShape replay tests.
// Verify that re-stamping along a recognized shape produces a sensible
// dab sequence with preserved pressure character and brush spacing.

import { describe, test, expect } from "./framework"
import {
    replayShape,
    shapeToPath,
    isClosedShape,
    pathArclength,
    spacingFor,
} from "../src/brush/quickshape"
import type { StrokePoint, RecognizedShape } from "../src/brush/quickshape"
import type { BrushSettings } from "../src/brush/types"

function defaultSettings(overrides: Partial<BrushSettings> = {}): BrushSettings {
    return {
        size: 10,
        color: { r: 0, g: 0, b: 0 },
        opacity: 1,
        spacing: 0.1,
        blendMode: "normal",
        rotationMode: "fixed",
        rotation: 0,
        ...overrides,
    }
}

function pt(x: number, y: number, pressure: number = 1, t: number = 0): StrokePoint {
    return { x, y, pressure, t }
}

// Build a fake "original" stroke with N points along a path and a linear
// pressure ramp from pStart → pEnd.
function syntheticOriginal(n: number, pStart: number, pEnd: number): StrokePoint[] {
    const out: StrokePoint[] = []
    for (let i = 0; i < n; i++) {
        const u = i / (n - 1)
        out.push(pt(i, 0, pStart + (pEnd - pStart) * u, i * 16))
    }
    return out
}

describe("QuickShape replay — path geometry", () => {
    test("shapeToPath line returns the two endpoints", () => {
        const path = shapeToPath({ type: "line", from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, confidence: 1 }, 10)
        expect(path.length).toBe(2)
        expect(path[0].x).toBe(0)
        expect(path[1].x).toBe(100)
    })

    test("shapeToPath circle is closed (last == first) and densely sampled", () => {
        const path = shapeToPath({ type: "circle", cx: 0, cy: 0, r: 50, confidence: 1 }, 10)
        expect(path.length).toBeGreaterThan(40)
        expect(path[0].x).toBeCloseTo(path[path.length - 1].x, 4)
        expect(path[0].y).toBeCloseTo(path[path.length - 1].y, 4)
    })

    test("shapeToPath rect has 5 vertices (4 corners + close)", () => {
        const path = shapeToPath({ type: "rect", cx: 0, cy: 0, w: 100, h: 50, theta: 0, cornerRadius: 0, confidence: 1 }, 10)
        expect(path.length).toBe(5)
        expect(path[0].x).toBeCloseTo(path[4].x, 4)
        expect(path[0].y).toBeCloseTo(path[4].y, 4)
    })

    test("isClosedShape distinguishes open from closed", () => {
        expect(isClosedShape({ type: "line", from: { x: 0, y: 0 }, to: { x: 1, y: 0 }, confidence: 1 })).toBe(false)
        expect(isClosedShape({ type: "circle", cx: 0, cy: 0, r: 1, confidence: 1 })).toBe(true)
        expect(isClosedShape({ type: "rect", cx: 0, cy: 0, w: 1, h: 1, theta: 0, cornerRadius: 0, confidence: 1 })).toBe(true)
    })

    test("pathArclength computes path total length", () => {
        const path = shapeToPath({ type: "rect", cx: 0, cy: 0, w: 100, h: 100, theta: 0, cornerRadius: 0, confidence: 1 }, 10)
        // Perimeter = 400.
        expect(pathArclength(path)).toBeCloseTo(400, 1)
    })

    test("spacingFor matches StrokeCoordinator formula", () => {
        const s = defaultSettings({ size: 20, spacing: 0.1 })
        expect(spacingFor(s)).toBeCloseTo(20 * 2 * 0.1, 4)
    })
})

describe("QuickShape replay — line", () => {
    test("dab count scales with line length / spacing", () => {
        const settings = defaultSettings({ size: 10, spacing: 0.1 })  // step = 2
        const shape: RecognizedShape = { type: "line", from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, confidence: 1 }
        const orig = syntheticOriginal(20, 1, 1)
        const dabs = replayShape(shape, orig, settings)
        // length 100 / step 2 ≈ 50 dabs (+/- 2 for the boundary).
        expect(dabs.length).toBeGreaterThan(40)
        expect(dabs.length).toBeLessThan(60)
    })

    test("dabs land on the line segment (zero perpendicular drift)", () => {
        const settings = defaultSettings()
        const shape: RecognizedShape = { type: "line", from: { x: 0, y: 0 }, to: { x: 200, y: 0 }, confidence: 1 }
        const orig = syntheticOriginal(20, 1, 1)
        const dabs = replayShape(shape, orig, settings)
        for (const d of dabs) {
            expect(Math.abs(d.y)).toBeLessThan(1e-6)
            expect(d.x).toBeGreaterThanOrEqual(-1e-6)
            expect(d.x).toBeLessThanOrEqual(200 + 1e-6)
        }
    })

    test("dabs end AT the line endpoint (no fall-short)", () => {
        const settings = defaultSettings({ size: 8, spacing: 0.3 })
        const shape: RecognizedShape = { type: "line", from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, confidence: 1 }
        const orig = syntheticOriginal(10, 1, 1)
        const dabs = replayShape(shape, orig, settings)
        const last = dabs[dabs.length - 1]
        expect(last.x).toBeCloseTo(100, 0)
    })

    test("preserves pressure ramp from original (start ≈ pStart, end ≈ pEnd)", () => {
        const settings = defaultSettings({ size: 5, spacing: 0.1 })
        const shape: RecognizedShape = { type: "line", from: { x: 0, y: 0 }, to: { x: 200, y: 0 }, confidence: 1 }
        const orig = syntheticOriginal(20, 0.2, 0.9)
        const dabs = replayShape(shape, orig, settings)
        expect(dabs[0].pressure).toBeCloseTo(0.2, 1)
        expect(dabs[dabs.length - 1].pressure).toBeCloseTo(0.9, 1)
        // Monotonic-ish (within sampling noise).
        const mid = dabs[Math.floor(dabs.length / 2)]
        expect(mid.pressure).toBeGreaterThan(dabs[0].pressure)
        expect(mid.pressure).toBeLessThan(dabs[dabs.length - 1].pressure)
    })
})

describe("QuickShape replay — circle / ellipse", () => {
    test("circle replay produces dabs around the perimeter", () => {
        const settings = defaultSettings({ size: 10, spacing: 0.1 })
        const shape: RecognizedShape = { type: "circle", cx: 100, cy: 100, r: 50, confidence: 1 }
        const orig = syntheticOriginal(80, 0.5, 0.5)
        const dabs = replayShape(shape, orig, settings)
        // Perimeter ~314, step 2 → ~157 dabs.
        expect(dabs.length).toBeGreaterThan(120)
        expect(dabs.length).toBeLessThan(190)
        // Each dab is ~r away from center (within tolerance).
        for (const d of dabs) {
            const dx = d.x - 100
            const dy = d.y - 100
            const r = Math.sqrt(dx * dx + dy * dy)
            expect(Math.abs(r - 50)).toBeLessThan(1)  // allow for path-discretization
        }
    })

    test("circle replay does NOT double-stamp the start point", () => {
        const settings = defaultSettings({ size: 10, spacing: 0.1 })
        const shape: RecognizedShape = { type: "circle", cx: 0, cy: 0, r: 30, confidence: 1 }
        const orig = syntheticOriginal(40, 0.5, 0.5)
        const dabs = replayShape(shape, orig, settings)
        // Walk dabs and verify no two are coincident.
        for (let i = 1; i < dabs.length; i++) {
            const dx = dabs[i].x - dabs[i - 1].x
            const dy = dabs[i].y - dabs[i - 1].y
            expect(dx * dx + dy * dy).toBeGreaterThan(0.01)
        }
    })

    test("ellipse replay covers the full perimeter", () => {
        const settings = defaultSettings({ size: 8, spacing: 0.15 })
        const shape: RecognizedShape = { type: "ellipse", cx: 0, cy: 0, rx: 80, ry: 40, theta: 0, confidence: 1 }
        const orig = syntheticOriginal(80, 0.5, 0.5)
        const dabs = replayShape(shape, orig, settings)
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
        for (const d of dabs) {
            if (d.x < minX) minX = d.x; if (d.x > maxX) maxX = d.x
            if (d.y < minY) minY = d.y; if (d.y > maxY) maxY = d.y
        }
        // Should hug the bounding box of the ellipse.
        expect(minX).toBeLessThan(-78)
        expect(maxX).toBeGreaterThan(78)
        expect(minY).toBeLessThan(-38)
        expect(maxY).toBeGreaterThan(38)
    })
})

describe("QuickShape replay — rect / quad", () => {
    test("rect replay traces the perimeter (touches all 4 edges)", () => {
        const settings = defaultSettings({ size: 8, spacing: 0.1 })
        const shape: RecognizedShape = { type: "rect", cx: 100, cy: 50, w: 100, h: 50, theta: 0, cornerRadius: 0, confidence: 1 }
        const orig = syntheticOriginal(40, 0.5, 0.5)
        const dabs = replayShape(shape, orig, settings)
        // Perimeter = 300, step ~1.6 → ~190 dabs.
        expect(dabs.length).toBeGreaterThan(150)
        // All dabs should be near one of the edges (within step distance).
        for (const d of dabs) {
            const u = d.x - 100
            const v = d.y - 50
            const dRight = Math.abs(50 - u)
            const dLeft = Math.abs(u + 50)
            const dTop = Math.abs(25 - v)
            const dBottom = Math.abs(v + 25)
            expect(Math.min(dRight, dLeft, dTop, dBottom)).toBeLessThan(2.5)
        }
    })

    test("quad replay walks 4 corners in order", () => {
        const settings = defaultSettings({ size: 10, spacing: 0.2 })
        const shape: RecognizedShape = {
            type: "quad",
            corners: [{ x: 0, y: 0 }, { x: 100, y: 10 }, { x: 110, y: 80 }, { x: 5, y: 90 }],
            confidence: 1,
        }
        const orig = syntheticOriginal(20, 0.5, 0.5)
        const dabs = replayShape(shape, orig, settings)
        expect(dabs.length).toBeGreaterThan(10)
        // First dab should be near corner 0; some dab in the middle should be far from it.
        expect(Math.abs(dabs[0].x) + Math.abs(dabs[0].y)).toBeLessThan(5)
        const farthest = dabs.reduce((max, d) => Math.max(max, d.x * d.x + d.y * d.y), 0)
        expect(farthest).toBeGreaterThan(50 * 50)
    })
})

describe("QuickShape replay — pressure dynamics", () => {
    test("size dynamics scale dabs with pressure", () => {
        const settings = defaultSettings({
            size: 10,
            spacing: 0.1,
            dynamics: { size: { min: 0.2, max: 1.0, curve: 1.0 } },
        })
        const shape: RecognizedShape = { type: "line", from: { x: 0, y: 0 }, to: { x: 200, y: 0 }, confidence: 1 }
        const orig = syntheticOriginal(20, 0.1, 1.0)
        const dabs = replayShape(shape, orig, settings)
        // First dab pressure ~0.1 → size ~10 * (0.2 + 0.8 * 0.1) = 2.8.
        // Last dab pressure ~1.0 → size ~10 * (0.2 + 0.8 * 1.0) = 10.
        expect(dabs[0].size).toBeLessThan(4)
        expect(dabs[dabs.length - 1].size).toBeGreaterThan(8)
    })

    test("opacity dynamics scale dab opacity", () => {
        const settings = defaultSettings({
            size: 10,
            spacing: 0.1,
            dynamics: { opacity: { min: 0.1, max: 1.0, curve: 1.0 } },
        })
        const shape: RecognizedShape = { type: "line", from: { x: 0, y: 0 }, to: { x: 200, y: 0 }, confidence: 1 }
        const orig = syntheticOriginal(20, 0.1, 1.0)
        const dabs = replayShape(shape, orig, settings)
        expect(dabs[0].dabOpacity).toBeLessThan(0.3)
        expect(dabs[dabs.length - 1].dabOpacity).toBeGreaterThan(0.9)
    })

    test("no dynamics → uniform size and full opacity", () => {
        const settings = defaultSettings({ size: 10, spacing: 0.1 })
        const shape: RecognizedShape = { type: "line", from: { x: 0, y: 0 }, to: { x: 200, y: 0 }, confidence: 1 }
        const orig = syntheticOriginal(20, 0.3, 0.7)
        const dabs = replayShape(shape, orig, settings)
        for (const d of dabs) {
            expect(d.size).toBeCloseTo(10, 4)
            expect(d.dabOpacity).toBeCloseTo(1, 4)
        }
    })

    test("deterministic rotation option produces fixed rotation", () => {
        const settings = defaultSettings({ size: 10, spacing: 0.2, rotationMode: "random" })
        const shape: RecognizedShape = { type: "line", from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, confidence: 1 }
        const orig = syntheticOriginal(10, 0.5, 0.5)
        const a = replayShape(shape, orig, settings, { deterministicRotation: true })
        const b = replayShape(shape, orig, settings, { deterministicRotation: true })
        for (let i = 0; i < a.length; i++) {
            expect(a[i].rotation).toBe(b[i].rotation)
        }
    })
})

describe("QuickShape replay — edge cases", () => {
    test("empty original points still produces dabs (uniform pressure 1)", () => {
        const settings = defaultSettings()
        const shape: RecognizedShape = { type: "line", from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, confidence: 1 }
        const dabs = replayShape(shape, [], settings)
        expect(dabs.length).toBeGreaterThan(0)
    })

    test("zero-length shape returns no dabs", () => {
        const settings = defaultSettings()
        const shape: RecognizedShape = { type: "line", from: { x: 0, y: 0 }, to: { x: 0, y: 0 }, confidence: 1 }
        const orig = syntheticOriginal(10, 0.5, 0.5)
        const dabs = replayShape(shape, orig, settings)
        expect(dabs.length).toBe(0)
    })

    test("arc replays along its sweep; degenerate polygon returns empty", () => {
        const settings = defaultSettings()
        const arc: RecognizedShape = { type: "arc", cx: 0, cy: 0, r: 50, startAngle: 0, endAngle: Math.PI, confidence: 1 }
        const orig = syntheticOriginal(10, 0.5, 0.5)
        const arcDabs = replayShape(arc, orig, settings)
        expect(arcDabs.length).toBeGreaterThan(0)

        const polyEmpty: RecognizedShape = { type: "polygon", vertices: [], confidence: 1 }
        expect(replayShape(polyEmpty, orig, settings).length).toBe(0)
    })
})
