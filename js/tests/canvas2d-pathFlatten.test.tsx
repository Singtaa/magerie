// Tests for canvas2d/pathFlatten — converts PathCommand[] into subpath
// polylines in destination space.

import { describe, test, expect } from "./framework"
import {
    flattenPath,
    identity as affineIdentity,
    translate as affineTranslate,
    scale as affineScale,
    rotate as affineRotate,
    type PathCommandUnion,
} from "../src/canvas2d"

describe("flattenPath — basic shapes", () => {
    test("rect emits 5 vertices forming a closed quad", () => {
        const subpaths = flattenPath(
            [{ type: "rect", x: 10, y: 20, w: 30, h: 40 }],
            affineIdentity(),
        )
        expect(subpaths.length).toBe(1)
        expect(subpaths[0].closed).toBe(true)
        expect(subpaths[0].vertices.length).toBe(5)
        expect(subpaths[0].vertices[0]).toEqual({ x: 10, y: 20 })
        expect(subpaths[0].vertices[2]).toEqual({ x: 40, y: 60 })
    })

    test("moveTo + lineTo + closePath produces a closed subpath", () => {
        const subpaths = flattenPath(
            [
                { type: "moveTo", x: 0, y: 0 },
                { type: "lineTo", x: 10, y: 0 },
                { type: "lineTo", x: 10, y: 10 },
                { type: "closePath" },
            ],
            affineIdentity(),
        )
        expect(subpaths.length).toBe(1)
        expect(subpaths[0].closed).toBe(true)
        expect(subpaths[0].vertices.length).toBe(4)
        // closePath rejoins to start
        expect(subpaths[0].vertices[3]).toEqual({ x: 0, y: 0 })
    })

    test("two moveTos produce two subpaths", () => {
        const subpaths = flattenPath(
            [
                { type: "moveTo", x: 0, y: 0 },
                { type: "lineTo", x: 10, y: 0 },
                { type: "moveTo", x: 50, y: 50 },
                { type: "lineTo", x: 60, y: 50 },
            ],
            affineIdentity(),
        )
        expect(subpaths.length).toBe(2)
        expect(subpaths[0].vertices[0]).toEqual({ x: 0, y: 0 })
        expect(subpaths[1].vertices[0]).toEqual({ x: 50, y: 50 })
    })
})

describe("flattenPath — curve subdivision", () => {
    test("cubic Bezier produces curveSegments+1 vertices", () => {
        const subpaths = flattenPath(
            [
                { type: "moveTo", x: 0, y: 0 },
                { type: "cubicTo", c1x: 0, c1y: 50, c2x: 100, c2y: 50, x: 100, y: 0 },
            ],
            affineIdentity(),
            { curveSegments: 8 },
        )
        // 1 starting moveTo + 8 emitted by cubicTo
        expect(subpaths[0].vertices.length).toBe(9)
        // Endpoint matches the curve's destination
        const last = subpaths[0].vertices[subpaths[0].vertices.length - 1]
        expect(last.x).toBeCloseTo(100, 5)
        expect(last.y).toBeCloseTo(0, 5)
    })

    test("quadratic Bezier produces curveSegments+1 vertices", () => {
        const subpaths = flattenPath(
            [
                { type: "moveTo", x: 0, y: 0 },
                { type: "quadTo", cx: 50, cy: 100, x: 100, y: 0 },
            ],
            affineIdentity(),
            { curveSegments: 8 },
        )
        expect(subpaths[0].vertices.length).toBe(9)
        // Apex of the curve at t=0.5: (0.25*0 + 0.5*50 + 0.25*100, 0.25*0 + 0.5*100 + 0.25*0) = (50, 50)
        const mid = subpaths[0].vertices[Math.floor(subpaths[0].vertices.length / 2)]
        expect(mid.x).toBeCloseTo(50, 5)
        expect(mid.y).toBeCloseTo(50, 5)
    })

    test("full circle arc (2π) emits curveSegments + 1 vertices", () => {
        const subpaths = flattenPath(
            [
                { type: "moveTo", x: 100, y: 50 },
                { type: "arc", cx: 50, cy: 50, r: 50, a0: 0, a1: 2 * Math.PI, ccw: false },
            ],
            affineIdentity(),
            { curveSegments: 16 },
        )
        // 1 moveTo + 16 arc segments
        expect(subpaths[0].vertices.length).toBe(17)
    })

    test("90° arc emits ~quarter the segments of a full circle", () => {
        const subpaths = flattenPath(
            [
                { type: "arc", cx: 0, cy: 0, r: 10, a0: 0, a1: Math.PI / 2, ccw: false },
            ],
            affineIdentity(),
            { curveSegments: 32 },
        )
        // ~32/4 = 8 arc segments + the implicit start vertex from ensureSubpath
        expect(subpaths[0].vertices.length).toBeGreaterThanOrEqual(8)
        expect(subpaths[0].vertices.length).toBeLessThanOrEqual(10)
    })
})

describe("flattenPath — transform applied at flatten time", () => {
    test("translate offsets every vertex", () => {
        const subpaths = flattenPath(
            [{ type: "rect", x: 0, y: 0, w: 10, h: 10 }],
            affineTranslate(affineIdentity(), 100, 200),
        )
        expect(subpaths[0].vertices[0]).toEqual({ x: 100, y: 200 })
        expect(subpaths[0].vertices[2]).toEqual({ x: 110, y: 210 })
    })

    test("scale stretches axes", () => {
        const subpaths = flattenPath(
            [{ type: "rect", x: 0, y: 0, w: 10, h: 10 }],
            affineScale(affineIdentity(), 3, 5),
        )
        expect(subpaths[0].vertices[2]).toEqual({ x: 30, y: 50 })
    })

    test("rotation produces a rotated polygon", () => {
        const subpaths = flattenPath(
            [{ type: "rect", x: 1, y: 0, w: 0, h: 0 }],
            affineRotate(affineIdentity(), Math.PI / 2),
        )
        // Original (1, 0) under rotate(π/2) becomes (0, 1).
        expect(subpaths[0].vertices[0].x).toBeCloseTo(0, 9)
        expect(subpaths[0].vertices[0].y).toBeCloseTo(1, 9)
    })
})

describe("flattenPath — degenerate inputs", () => {
    test("empty command list yields no subpaths", () => {
        expect(flattenPath([], affineIdentity()).length).toBe(0)
    })

    test("single moveTo (no following commands) yields no subpath", () => {
        // A subpath needs ≥2 vertices to draw anything. The flattener drops
        // these silently — matches Canvas2D semantics where lone moveTo is
        // a no-op for fill/stroke.
        const subpaths = flattenPath(
            [{ type: "moveTo", x: 5, y: 5 }],
            affineIdentity(),
        )
        expect(subpaths.length).toBe(0)
    })

    test("lineTo without preceding moveTo treats as moveTo at the target", () => {
        const subpaths = flattenPath(
            [
                { type: "lineTo", x: 10, y: 10 },
                { type: "lineTo", x: 20, y: 20 },
            ],
            affineIdentity(),
        )
        // Browser fallback: implicit moveTo(10, 10), then lineTo(20, 20).
        // No (0, 0) seed — that would produce a phantom edge from origin.
        expect(subpaths.length).toBe(1)
        expect(subpaths[0].vertices.length).toBe(2)
        expect(subpaths[0].vertices[0]).toEqual({ x: 10, y: 10 })
        expect(subpaths[0].vertices[1]).toEqual({ x: 20, y: 20 })
    })

    test("arc without preceding moveTo starts at the arc's first point (no phantom (0,0) edge)", () => {
        // The bug this guards against: a polygon vertex at (0, 0) connected
        // to the arc would produce a long triangle from origin to the arc
        // when rasterised. Verifies the first vertex is at the arc start.
        const subpaths = flattenPath(
            [
                { type: "arc", cx: 50, cy: 50, r: 20, a0: 0, a1: Math.PI * 2, ccw: false },
            ],
            affineIdentity(),
            { curveSegments: 8 },
        )
        expect(subpaths.length).toBe(1)
        // First vertex is the arc's start: (cx + r*cos(0), cy + r*sin(0)) = (70, 50).
        expect(subpaths[0].vertices[0].x).toBeCloseTo(70, 5)
        expect(subpaths[0].vertices[0].y).toBeCloseTo(50, 5)
        // No vertex should be near the origin.
        for (const v of subpaths[0].vertices) {
            expect(Math.hypot(v.x - 50, v.y - 50)).toBeCloseTo(20, 1)
        }
    })
})
