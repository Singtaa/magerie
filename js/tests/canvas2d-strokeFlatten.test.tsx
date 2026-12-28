// Tests for canvas2d/strokeFlatten — polyline → outline-polygon expansion
// for the stroke pipeline.

import { describe, test, expect } from "./framework"
import { strokeSubpath, strokePath } from "../src/canvas2d"
import type { Subpath } from "../src/canvas2d"

describe("strokeSubpath — basic open polyline", () => {
    test("a single horizontal segment expands to a 4-vertex rect (plus closing)", () => {
        const sp: Subpath = {
            vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
            closed: false,
        }
        const outline = strokeSubpath(sp, { lineWidth: 10 })
        expect(outline).not.toBeNull()
        // Open polyline → single outer polygon (no inner ring).
        expect(outline!.inner).toBeUndefined()
        const poly = outline!.outer
        // 2 left + 2 right + 1 close = 5 vertices.
        expect(poly.length).toBe(5)
        // Polygon should bracket y = -5 and y = +5 (lineWidth/2 each side).
        const ys = poly.map(v => v.y)
        expect(Math.min(...ys)).toBeCloseTo(-5, 5)
        expect(Math.max(...ys)).toBeCloseTo(5, 5)
        // x extents match the segment endpoints (butt cap, no extension).
        const xs = poly.map(v => v.x)
        expect(Math.min(...xs)).toBeCloseTo(0, 5)
        expect(Math.max(...xs)).toBeCloseTo(100, 5)
    })

    test("the outer polygon is closed (last vertex equals first)", () => {
        const sp: Subpath = {
            vertices: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }],
            closed: false,
        }
        const outline = strokeSubpath(sp, { lineWidth: 4 })
        const poly = outline!.outer
        const first = poly[0]
        const last = poly[poly.length - 1]
        expect(last.x).toBeCloseTo(first.x, 9)
        expect(last.y).toBeCloseTo(first.y, 9)
    })
})

describe("strokeSubpath — miter joins", () => {
    test("90° corner produces miter at the standard distance", () => {
        const sp: Subpath = {
            vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }],
            closed: false,
        }
        const outline = strokeSubpath(sp, { lineWidth: 10 })
        // The outer-corner vertex sits along the bisector at distance
        // lw/√2 from the corner. For this L the bisector is (1, -1)/√2,
        // so the outer corner is at (100 + 5, 0 - 5).
        const outerCorner = outline!.outer.find(v =>
            Math.abs(v.x - 105) < 1 && Math.abs(v.y - (-5)) < 1
        )
        expect(outerCorner).toBeDefined()
    })

    test("very acute angle falls back to bevel (limited by miterLimit)", () => {
        const sp: Subpath = {
            vertices: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: -50, y: 5 }],
            closed: false,
        }
        const lw = 4
        const outlineMiter = strokeSubpath(sp, { lineWidth: lw, miterLimit: 1000 })
        const outlineBevel = strokeSubpath(sp, { lineWidth: lw, miterLimit: 2 })
        // Bevel adds two vertices per side at the corner (instead of one
        // miter vertex), so the bevel polygon has more vertices.
        expect(outlineBevel!.outer.length).toBeGreaterThan(outlineMiter!.outer.length)
    })
})

describe("strokeSubpath — closed polyline", () => {
    test("closed loop emits separate outer + inner rings", () => {
        // Triangle with the closing duplicate vertex (matches what
        // flattenPath emits for closed subpaths).
        const sp: Subpath = {
            vertices: [
                { x: 0, y: 0 },
                { x: 100, y: 0 },
                { x: 50, y: 100 },
                { x: 0, y: 0 },
            ],
            closed: true,
        }
        const outline = strokeSubpath(sp, { lineWidth: 6 })
        expect(outline).not.toBeNull()
        // Closed polylines split into outer + inner so the rasteriser can
        // subtract the inner from the outer (donut shape).
        expect(outline!.inner).toBeDefined()
        // 3 distinct vertices + 1 closing vertex per ring.
        expect(outline!.outer.length).toBe(4)
        expect(outline!.inner!.length).toBe(4)
    })

    test("rect stroke produces inner ring strictly inside the outer ring", () => {
        // Regression test for the missing-left-edge bug: when a stroked
        // rect was emitted as a single self-intersecting band, one edge
        // of the donut had winding 0 and didn't fill. The fix splits
        // closed polylines into outer + inner; this test verifies the
        // resulting rings are concentric.
        const sp: Subpath = {
            vertices: [
                { x: 20, y: 20 }, { x: 180, y: 20 },
                { x: 180, y: 180 }, { x: 20, y: 180 },
                { x: 20, y: 20 },
            ],
            closed: true,
        }
        const lw = 4
        const outline = strokeSubpath(sp, { lineWidth: lw })
        const outerXs = outline!.outer.map(v => v.x)
        const innerXs = outline!.inner!.map(v => v.x)
        // Outer extends past the rect on every side; inner stays inside.
        expect(Math.min(...outerXs)).toBeLessThan(20)
        expect(Math.max(...outerXs)).toBeGreaterThan(180)
        expect(Math.min(...innerXs)).toBeGreaterThan(20)
        expect(Math.max(...innerXs)).toBeLessThan(180)
    })
})

describe("strokeSubpath — degenerate inputs", () => {
    test("zero lineWidth returns null", () => {
        const sp: Subpath = {
            vertices: [{ x: 0, y: 0 }, { x: 50, y: 0 }],
            closed: false,
        }
        expect(strokeSubpath(sp, { lineWidth: 0 })).toBeNull()
    })

    test("single vertex returns null (no edge to stroke)", () => {
        const sp: Subpath = { vertices: [{ x: 5, y: 5 }], closed: false }
        expect(strokeSubpath(sp, { lineWidth: 10 })).toBeNull()
    })

    test("zero-length segments are absorbed without crashing", () => {
        const sp: Subpath = {
            vertices: [
                { x: 10, y: 10 }, { x: 10, y: 10 }, { x: 50, y: 10 },
            ],
            closed: false,
        }
        const outline = strokeSubpath(sp, { lineWidth: 4 })
        expect(outline).not.toBeNull()
        expect(outline!.outer.length).toBeGreaterThan(0)
    })
})

describe("strokePath — multi-subpath", () => {
    test("stroking two subpaths returns one outline per non-degenerate input", () => {
        const subpaths: Subpath[] = [
            { vertices: [{ x: 0, y: 0 }, { x: 50, y: 0 }], closed: false },
            { vertices: [{ x: 100, y: 100 }, { x: 200, y: 100 }], closed: false },
            { vertices: [{ x: 5, y: 5 }], closed: false }, // degenerate, dropped
        ]
        const outlines = strokePath(subpaths, { lineWidth: 4 })
        expect(outlines.length).toBe(2)
    })
})
