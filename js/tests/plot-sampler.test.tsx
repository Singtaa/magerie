// Plot sampler tests.
// Verifies sample placement, discontinuity detection, and the cap on
// pathological sample counts.

import { describe, test, expect } from "./framework"
import { sampleExplicitY } from "../src/nodes/generators/plot/sampler"
import { compileExpression } from "../src/nodes/generators/plot/compiler"
import { _resetPlotCompileCacheForTests } from "../src/nodes/testing"
import { parsePlotSource } from "../src/nodes/generators/plot/parser"
import { isEquation } from "../src/nodes/generators/plot/ast"

function compile(src: string) {
    _resetPlotCompileCacheForTests()
    const { statements, errors } = parsePlotSource(src)
    if (errors.length > 0) throw new Error("parse")
    const a = statements[0].ast
    if (isEquation(a)) throw new Error("expected bare expr")
    return compileExpression(a).fn
}

const VP = { xmin: -10, xmax: 10, ymin: -10, ymax: 10 }

describe("plot sampler", () => {
    test("y = x produces a single straight-line segment", () => {
        const fn = compile("x")
        const segs = sampleExplicitY(fn, VP, 100, 0, {})
        expect(segs.length).toBe(1)
        // First and last samples should be approximately the viewport edges.
        const first = { x: segs[0].xy[0], y: segs[0].xy[1] }
        const last = {
            x: segs[0].xy[(segs[0].length - 1) * 2],
            y: segs[0].xy[(segs[0].length - 1) * 2 + 1],
        }
        expect(first.x).toBeCloseTo(VP.xmin)
        expect(first.y).toBeCloseTo(VP.xmin)
        expect(last.x).toBeCloseTo(VP.xmax)
        expect(last.y).toBeCloseTo(VP.xmax)
    })

    test("y = 1/x breaks into two segments around the asymptote", () => {
        const fn = compile("1/x")
        const segs = sampleExplicitY(fn, VP, 200, 0, {})
        // Expect at least two segments — one on each side of x=0.
        expect(segs.length).toBeGreaterThanOrEqual(2)
    })

    test("NaN-producing samples break the polyline", () => {
        // sqrt(x) returns NaN for negative x. With viewport -10..10, the
        // negative half should yield no segment, and only the positive side
        // should be drawn (one segment).
        const fn = compile("sqrt(x)")
        const segs = sampleExplicitY(fn, VP, 200, 0, {})
        expect(segs.length).toBeGreaterThanOrEqual(1)
        // Every point in every segment should have finite y >= 0.
        for (const seg of segs) {
            for (let i = 0; i < seg.length; i++) {
                expect(seg.xy[i * 2 + 1]).toBeGreaterThanOrEqual(0)
            }
        }
    })

    test("sample density is ~1.5× pixel width (within cap)", () => {
        const fn = compile("x")
        const segs = sampleExplicitY(fn, VP, 100, 0, {})
        const total = segs.reduce((sum, s) => sum + s.length, 0)
        expect(total).toBeGreaterThanOrEqual(100)  // at least pixelWidth
        expect(total).toBeLessThanOrEqual(160)     // not way more than 1.5x
    })

    test("sample count is capped (request 10000-wide → ≤ 4096 samples)", () => {
        const fn = compile("x")
        const segs = sampleExplicitY(fn, VP, 10000, 0, {})
        const total = segs.reduce((sum, s) => sum + s.length, 0)
        expect(total).toBeLessThanOrEqual(4096)
    })

    test("uses time + params correctly", () => {
        const fn = compile("a + t")  // y = a + t — constant along x
        const segs = sampleExplicitY(fn, VP, 50, 3, { a: 5 })
        // Each sample should have y = 5 + 3 = 8.
        for (const seg of segs) {
            for (let i = 0; i < seg.length; i++) {
                expect(seg.xy[i * 2 + 1]).toBeCloseTo(8)
            }
        }
    })
})
