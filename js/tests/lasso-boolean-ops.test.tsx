// Boolean-op pipeline tests.
//
// Pure unit tests for the JS-side bbox + resolution helpers and Douglas-
// Peucker simplifier. The rasterizer + Marching Squares boundary tracer
// run in native C++ and are exercised end-to-end through the integration
// tests on resolveSelectionPolylines.

import {
    computeOpsBbox,
    pickPxPerUnit,
    simplify,
    simplifyClosed,
    resolveSelectionPolylines,
    applySelection,
    type Selection,
    type SelectionOp,
    type Vec2,
} from "../src/lasso"
import { describe, test, expect } from "./framework"

// Helpers

function rectOp(x0: number, y0: number, x1: number, y1: number, type: SelectionOp["type"] = "replace"): SelectionOp {
    return {
        type,
        polygon: [
            { x: x0, y: y0 },
            { x: x1, y: y0 },
            { x: x1, y: y1 },
            { x: x0, y: y1 },
        ],
    }
}

function buildSelection(...ops: SelectionOp[]): Selection {
    let s: Selection | null = null
    for (const op of ops) s = applySelection(s, op)
    return s!
}

/** True iff the world-space point is inside any of the given polylines (even-odd rule). */
function pointInPolylines(p: Vec2, polylines: ReadonlyArray<{ points: Vec2[] }>): boolean {
    let inside = false
    for (const poly of polylines) {
        const pts = poly.points
        const n = pts.length
        let polyInside = false
        for (let i = 0, j = n - 1; i < n; j = i, i++) {
            const a = pts[i]
            const b = pts[j]
            const intersect =
                (a.y > p.y) !== (b.y > p.y) &&
                p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
            if (intersect) polyInside = !polyInside
        }
        if (polyInside) inside = !inside
    }
    return inside
}

function bboxArea(polylines: ReadonlyArray<{ points: Vec2[] }>): number {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const p of polylines) {
        for (const pt of p.points) {
            if (pt.x < minX) minX = pt.x
            if (pt.y < minY) minY = pt.y
            if (pt.x > maxX) maxX = pt.x
            if (pt.y > maxY) maxY = pt.y
        }
    }
    if (!isFinite(minX)) return 0
    return (maxX - minX) * (maxY - minY)
}

// computeOpsBbox + pickPxPerUnit

describe("Lasso boolean ops - computeOpsBbox", () => {
    test("returns null for empty input", () => {
        expect(computeOpsBbox([])).toBeNull()
    })

    test("computes union bbox over all op polygons", () => {
        const bbox = computeOpsBbox([
            rectOp(0, 0, 100, 100),
            rectOp(50, 50, 200, 150, "union"),
        ])
        expect(bbox).toEqual({ minX: 0, minY: 0, maxX: 200, maxY: 150 })
    })

    test("ignores nothing — even subtract polygons contribute (their bbox is the workspace)", () => {
        const bbox = computeOpsBbox([
            rectOp(0, 0, 100, 100),
            rectOp(-50, -50, 50, 50, "subtract"),
        ])
        expect(bbox).toEqual({ minX: -50, minY: -50, maxX: 100, maxY: 100 })
    })
})

describe("Lasso boolean ops - pickPxPerUnit", () => {
    test("caps at maxPxPerUnit for tiny selections", () => {
        const ppu = pickPxPerUnit({ minX: 0, minY: 0, maxX: 10, maxY: 10 }, 1024, 8)
        expect(ppu).toBe(8)
    })

    test("scales down to fit maxDim for large selections", () => {
        // 4096-wide selection at maxDim 1024 → 0.25 px per unit
        const ppu = pickPxPerUnit({ minX: 0, minY: 0, maxX: 4096, maxY: 1000 }, 1024, 8)
        expect(ppu).toBeCloseTo(0.25, 5)
    })
})

// magerie.lasso.rasterizeAndTrace — native binding sanity

describe("Lasso boolean ops - native rasterizeAndTrace", () => {
    test("returns at least one polyline for a single solid rect", () => {
        const polys = magerie.lasso.rasterizeAndTrace(
            [{ type: "replace", polygon: [
                { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 },
            ]}],
            { minX: 0, minY: 0, maxX: 10, maxY: 10 },
            4,
        )
        expect(polys.length).toBeGreaterThanOrEqual(1)
        // Each polyline carries parallel x/y arrays of equal length
        expect(polys[0].x.length).toBe(polys[0].y.length)
        expect(polys[0].x.length).toBeGreaterThanOrEqual(3)
    })

    test("union of two disjoint rects produces two polylines", () => {
        const polys = magerie.lasso.rasterizeAndTrace(
            [
                { type: "replace", polygon: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 30 }, { x: 0, y: 30 }] },
                { type: "union",   polygon: [{ x: 60, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 30 }, { x: 60, y: 30 }] },
            ],
            { minX: 0, minY: 0, maxX: 90, maxY: 30 },
            4,
        )
        expect(polys.length).toBe(2)
    })

    test("returns [] for empty ops list", () => {
        const polys = magerie.lasso.rasterizeAndTrace(
            [],
            { minX: 0, minY: 0, maxX: 10, maxY: 10 },
            4,
        )
        expect(polys).toEqual([])
    })

    test("returns [] for ops with degenerate polygons (< 3 vertices)", () => {
        const polys = magerie.lasso.rasterizeAndTrace(
            [{ type: "replace", polygon: [{ x: 0, y: 0 }, { x: 5, y: 5 }] }],
            { minX: 0, minY: 0, maxX: 5, maxY: 5 },
            4,
        )
        expect(polys).toEqual([])
    })
})

// simplify / simplifyClosed (Douglas-Peucker)

describe("Lasso boolean ops - simplify", () => {
    test("collapses a straight line of N collinear points to two endpoints", () => {
        const pts: Vec2[] = []
        for (let i = 0; i <= 10; i++) pts.push({ x: i, y: 0 })
        const out = simplify(pts, 0.01)
        expect(out).toHaveLength(2)
        expect(out[0]).toEqual({ x: 0, y: 0 })
        expect(out[1]).toEqual({ x: 10, y: 0 })
    })

    test("preserves a triangle's vertices when epsilon is tight", () => {
        const tri: Vec2[] = [
            { x: 0, y: 0 },
            { x: 0.1, y: 5 }, // near-collinear noise (gets dropped)
            { x: 0, y: 10 },
            { x: 5, y: 10 },
            { x: 10, y: 10 },
        ]
        const out = simplify(tri, 0.5)
        expect(out.length).toBeLessThanOrEqual(3)
        expect(out[0]).toEqual({ x: 0, y: 0 })
        expect(out[out.length - 1]).toEqual({ x: 10, y: 10 })
    })

    test("simplifyClosed reduces a circle approximation but keeps it closed", () => {
        const pts: Vec2[] = []
        for (let i = 0; i < 64; i++) {
            const t = (i / 64) * Math.PI * 2
            pts.push({ x: Math.cos(t) * 100, y: Math.sin(t) * 100 })
        }
        const out = simplifyClosed(pts, 1)
        expect(out.length).toBeLessThan(pts.length)
        expect(out.length).toBeGreaterThan(4)
    })

    test("simplify with epsilon = 0 returns the input (no simplification)", () => {
        const pts: Vec2[] = [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }]
        expect(simplify(pts, 0)).toEqual(pts)
    })
})

// resolveSelectionPolylines — end-to-end integration via native binding

describe("Lasso boolean ops - resolveSelectionPolylines integration", () => {
    test("single replace op uses fast path: returns the polygon directly", () => {
        const sel = buildSelection(rectOp(0, 0, 100, 100))
        const polys = resolveSelectionPolylines(sel)
        expect(polys).toHaveLength(1)
        // Fast path passes vertices through unchanged.
        expect(polys[0].points).toEqual([
            { x: 0, y: 0 },
            { x: 100, y: 0 },
            { x: 100, y: 100 },
            { x: 0, y: 100 },
        ])
    })

    test("union of two overlapping rects produces a single merged outline", () => {
        const sel = buildSelection(
            rectOp(0, 0, 100, 100),
            rectOp(50, 50, 150, 150, "union"),
        )
        const polys = resolveSelectionPolylines(sel)
        expect(polys).toHaveLength(1)
        // Sample interior points of both rects — both should be inside the
        // merged outline.
        expect(pointInPolylines({ x: 25, y: 25 }, polys)).toBe(true)
        expect(pointInPolylines({ x: 125, y: 125 }, polys)).toBe(true)
        // Sample a point outside both rects.
        expect(pointInPolylines({ x: 200, y: 200 }, polys)).toBe(false)
        // Sample a point in the L-corner that's outside both rects but inside
        // the bbox.
        expect(pointInPolylines({ x: 125, y: 25 }, polys)).toBe(false)
    })

    test("subtract carves a bite out of the existing selection", () => {
        const sel = buildSelection(
            rectOp(0, 0, 100, 100),
            rectOp(40, 40, 60, 60, "subtract"),
        )
        const polys = resolveSelectionPolylines(sel)
        expect(pointInPolylines({ x: 10, y: 10 }, polys)).toBe(true)   // still inside
        expect(pointInPolylines({ x: 50, y: 50 }, polys)).toBe(false)  // bite — gone
        expect(pointInPolylines({ x: 90, y: 90 }, polys)).toBe(true)   // still inside
    })

    test("intersect keeps only the overlap region", () => {
        const sel = buildSelection(
            rectOp(0, 0, 100, 100),
            rectOp(50, 50, 150, 150, "intersect"),
        )
        const polys = resolveSelectionPolylines(sel)
        expect(polys.length).toBeGreaterThanOrEqual(1)
        expect(pointInPolylines({ x: 75, y: 75 }, polys)).toBe(true)
        expect(pointInPolylines({ x: 25, y: 25 }, polys)).toBe(false)
        expect(pointInPolylines({ x: 125, y: 125 }, polys)).toBe(false)
    })

    test("union of two disjoint rects produces two outlines", () => {
        const sel = buildSelection(
            rectOp(0, 0, 50, 50),
            rectOp(100, 0, 150, 50, "union"),
        )
        const polys = resolveSelectionPolylines(sel)
        expect(polys).toHaveLength(2)
        expect(pointInPolylines({ x: 25, y: 25 }, polys)).toBe(true)
        expect(pointInPolylines({ x: 125, y: 25 }, polys)).toBe(true)
        expect(pointInPolylines({ x: 75, y: 25 }, polys)).toBe(false)
    })

    test("multi-op resolved bbox tightly hugs the visible region", () => {
        const sel = buildSelection(
            rectOp(0, 0, 100, 100),
            rectOp(50, 50, 150, 150, "union"),
        )
        const polys = resolveSelectionPolylines(sel)
        expect(bboxArea(polys)).toBeLessThan(22500 * 1.2)
        expect(bboxArea(polys)).toBeGreaterThan(15000)
    })
})
