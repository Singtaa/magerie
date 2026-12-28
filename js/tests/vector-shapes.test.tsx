// Primitive shape generator tests (#350 Phase 3).
// Pure-function coverage: rect / ellipse / line / polygon / star anchor sets, drag construction,
// Shift constraints, and that the emitted shapes render via the native <Path>.

import { describe, test, expect } from "./framework"
import {
    rectAnchors,
    ellipseAnchors,
    lineAnchors,
    polygonAnchors,
    starAnchors,
    shapeFromDrag,
    vectorPathToSvgPath,
    vectorPathBounds,
    flattenVectorPath,
} from "../src/vector"
import type { VectorPath, VectorPathStyle } from "../src/graph-model"

const STYLE: VectorPathStyle = { fill: "none", stroke: "#fff", strokeWidth: 2 }
const pathOf = (anchors: ReturnType<typeof rectAnchors>, closed: boolean): VectorPath => ({ id: "t", anchors, closed, style: STYLE })

describe("shapes - rect", () => {
    test("rect is 4 corner anchors with no handles", () => {
        const a = rectAnchors(10, 20, 100, 60)
        expect(a).toHaveLength(4)
        expect(a.map(p => [p.x, p.y])).toEqual([[10, 20], [110, 20], [110, 80], [10, 80]])
        for (const p of a) {
            expect(p.corner).toBe(true)
            expect(p.inDx === 0 && p.inDy === 0 && p.outDx === 0 && p.outDy === 0).toBe(true)
        }
    })

    test("rect bounds match its extent", () => {
        const b = vectorPathBounds(pathOf(rectAnchors(10, 20, 100, 60), true))!
        expect(b.minX).toBe(10)
        expect(b.minY).toBe(20)
        expect(b.maxX).toBe(110)
        expect(b.maxY).toBe(80)
    })
})

describe("shapes - ellipse", () => {
    test("ellipse is 4 smooth anchors at the axis extremes", () => {
        const a = ellipseAnchors(100, 100, 50, 30)
        expect(a).toHaveLength(4)
        // No corner flags (smooth).
        expect(a.some(p => p.corner)).toBe(false)
        // Anchors sit on the axis extremes.
        const has = (x: number, y: number): boolean => a.some(p => p.x === x && p.y === y)
        expect(has(150, 100)).toBe(true) // right
        expect(has(100, 130)).toBe(true) // bottom
        expect(has(50, 100)).toBe(true)  // left
        expect(has(100, 70)).toBe(true)  // top
        // Handles are non-zero (curved).
        expect(a.every(p => p.inDx !== 0 || p.inDy !== 0 || p.outDx !== 0 || p.outDy !== 0)).toBe(true)
    })

    test("ellipse flattens close to the analytic ellipse", () => {
        const path = pathOf(ellipseAnchors(100, 100, 50, 30), true)
        const poly = flattenVectorPath(path, 32)
        // Every sampled point satisfies (x/rx)^2 + (y/ry)^2 ~= 1.
        let maxErr = 0
        for (const p of poly) {
            const nx = (p.x - 100) / 50
            const ny = (p.y - 100) / 30
            maxErr = Math.max(maxErr, Math.abs(nx * nx + ny * ny - 1))
        }
        expect(maxErr).toBeLessThan(0.01)
    })
})

describe("shapes - line", () => {
    test("line is 2 corner anchors, open", () => {
        const a = lineAnchors(0, 0, 80, 40)
        expect(a).toHaveLength(2)
        expect([a[0].x, a[0].y]).toEqual([0, 0])
        expect([a[1].x, a[1].y]).toEqual([80, 40])
    })
})

describe("shapes - drag construction", () => {
    test("rect drag uses the bbox of start..end regardless of direction", () => {
        const r = shapeFromDrag("rect", { x: 100, y: 100 }, { x: 40, y: 60 }, false)
        expect(r.closed).toBe(true)
        const b = vectorPathBounds(pathOf(r.anchors, true))!
        expect([b.minX, b.minY, b.maxX, b.maxY]).toEqual([40, 60, 100, 100])
    })

    test("Shift constrains a rect drag to a square", () => {
        const r = shapeFromDrag("rect", { x: 0, y: 0 }, { x: 100, y: 40 }, true)
        const b = vectorPathBounds(pathOf(r.anchors, true))!
        expect(b.maxX - b.minX).toBe(100)
        expect(b.maxY - b.minY).toBe(100)
    })

    test("Shift snaps a line drag to 45 degrees", () => {
        const r = shapeFromDrag("line", { x: 0, y: 0 }, { x: 100, y: 10 }, true)
        // Near-horizontal drag snaps to 0 degrees: end y == start y.
        expect(r.anchors[1].y).toBeCloseTo(0, 3)
        expect(r.anchors[1].x).toBeGreaterThan(90)
    })

    test("ellipse drag is closed and centered in the drag bbox", () => {
        const r = shapeFromDrag("ellipse", { x: 0, y: 0 }, { x: 200, y: 100 }, false)
        expect(r.closed).toBe(true)
        const b = vectorPathBounds(pathOf(r.anchors, true))!
        expect([b.minX, b.minY, b.maxX, b.maxY]).toEqual([0, 0, 200, 100])
    })
})

const boundsOf = (a: ReturnType<typeof rectAnchors>): [number, number, number, number] => {
    const b = vectorPathBounds(pathOf(a, true))!
    return [b.minX, b.minY, b.maxX, b.maxY]
}
const near = (a: number, b: number, eps = 1e-6): boolean => Math.abs(a - b) <= eps
const edgeLengths = (a: ReturnType<typeof rectAnchors>): number[] =>
    a.map((p, i) => { const q = a[(i + 1) % a.length]; return Math.hypot(q.x - p.x, q.y - p.y) })

describe("shapes - polygon", () => {
    test("a triangle is 3 corners filling its box, the first at top centre", () => {
        const a = polygonAnchors(10, 20, 120, 90, 3)
        expect(a).toHaveLength(3)
        expect(a.every(p => p.corner === true && p.inDx === 0 && p.outDy === 0)).toBe(true)
        expect(near(a[0].x, 70) && near(a[0].y, 20)).toBe(true)
        expect(boundsOf(a).every((v, i) => near(v, [10, 20, 130, 110][i]))).toBe(true)
    })

    test("a hexagon fills its box too", () => {
        const a = polygonAnchors(0, 0, 200, 100, 6)
        expect(a).toHaveLength(6)
        expect(boundsOf(a).every((v, i) => near(v, [0, 0, 200, 100][i]))).toBe(true)
    })

    test("sides round and clamp to 3 to 60", () => {
        expect(polygonAnchors(0, 0, 10, 10, 2)).toHaveLength(3)
        expect(polygonAnchors(0, 0, 10, 10, 4.6)).toHaveLength(5)
        expect(polygonAnchors(0, 0, 10, 10, 100)).toHaveLength(60)
        expect(polygonAnchors(0, 0, 10, 10, Number.NaN)).toHaveLength(3)
    })

    test("a drag gives 3 sides by default and the sides it is given", () => {
        expect(shapeFromDrag("polygon", { x: 0, y: 0 }, { x: 100, y: 80 }, false).anchors).toHaveLength(3)
        const r = shapeFromDrag("polygon", { x: 0, y: 0 }, { x: 100, y: 80 }, false, false, { sides: 6 })
        expect(r.closed).toBe(true)
        expect(r.anchors).toHaveLength(6)
    })

    test("Shift draws the regular polygon: equal sides, and the box holds the cursor", () => {
        for (const sides of [3, 5, 6]) {
            const r = shapeFromDrag("polygon", { x: 0, y: 0 }, { x: 100, y: 40 }, true, false, { sides })
            const e = edgeLengths(r.anchors)
            expect(e.every(l => near(l, e[0], 1e-6))).toBe(true)
            const [minX, minY, maxX, maxY] = boundsOf(r.anchors)
            expect(near(minX, 0) && near(minY, 0)).toBe(true)
            expect(maxX >= 100 - 1e-6 && maxY >= 40 - 1e-6).toBe(true)
            // One side of the box is the cursor's.
            expect(near(maxX, 100) || near(maxY, 40)).toBe(true)
        }
    })

    test("Shift keeps the drag's sign: a drag up and left grows up and left", () => {
        const r = shapeFromDrag("polygon", { x: 200, y: 200 }, { x: 100, y: 150 }, true, false, { sides: 5 })
        const [, , maxX, maxY] = boundsOf(r.anchors)
        expect(near(maxX, 200) && near(maxY, 200)).toBe(true)
    })

    test("Alt draws from the centre: the box centres on the press", () => {
        const r = shapeFromDrag("polygon", { x: 100, y: 100 }, { x: 160, y: 130 }, false, true, { sides: 5 })
        expect(boundsOf(r.anchors).every((v, i) => near(v, [40, 70, 160, 130][i]))).toBe(true)
    })
})

describe("shapes - star", () => {
    test("a 5-point star is 10 corners, tips and inner corners in turn, a tip at top centre", () => {
        const a = starAnchors(0, 0, 100, 100, 5, 0.382)
        expect(a).toHaveLength(10)
        expect(a.every(p => p.corner === true)).toBe(true)
        expect(near(a[0].x, 50) && near(a[0].y, 0)).toBe(true)
        expect(boundsOf(a).every((v, i) => near(v, [0, 0, 100, 100][i]))).toBe(true)
    })

    test("Shift draws the regular star: tips on one circle, inner corners at the ratio", () => {
        for (const [points, innerRatio] of [[5, 0.382], [8, 0.5], [4, 0.25]] as const) {
            const r = shapeFromDrag("star", { x: 0, y: 0 }, { x: 120, y: 60 }, true, false, { points, innerRatio })
            expect(r.anchors).toHaveLength(2 * points)
            const tips = r.anchors.filter((_, i) => i % 2 === 0)
            const inner = r.anchors.filter((_, i) => i % 2 === 1)
            const cx = tips.reduce((t, p) => t + p.x, 0) / tips.length
            const cy = tips.reduce((t, p) => t + p.y, 0) / tips.length
            const R = Math.hypot(tips[0].x - cx, tips[0].y - cy)
            expect(tips.every(p => near(Math.hypot(p.x - cx, p.y - cy), R, 1e-6))).toBe(true)
            expect(inner.every(p => near(Math.hypot(p.x - cx, p.y - cy) / R, innerRatio, 1e-6))).toBe(true)
        }
    })

    test("a drag gives 5 points at 0.382 by default", () => {
        const r = shapeFromDrag("star", { x: 0, y: 0 }, { x: 100, y: 100 }, true)
        expect(r.closed).toBe(true)
        expect(r.anchors).toHaveLength(10)
    })

    test("the ratio clamps to 0.05 to 1: at 1 the star is a regular 2n-gon", () => {
        const flat = shapeFromDrag("star", { x: 0, y: 0 }, { x: 100, y: 100 }, true, false, { points: 6, innerRatio: 4 })
        const e = edgeLengths(flat.anchors)
        expect(e.every(l => near(l, e[0], 1e-6))).toBe(true)
        const thin = starAnchors(0, 0, 100, 100, 5, 0)
        expect(thin.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true)
        expect(near(thin[1].x, starAnchors(0, 0, 100, 100, 5, 0.05)[1].x)).toBe(true)
    })
})

describe("shapes - d-string", () => {
    test("rect emits a closed cubic path", () => {
        const d = vectorPathToSvgPath(pathOf(rectAnchors(0, 0, 50, 50), true))
        expect(d.startsWith("M ")).toBe(true)
        expect(d.trim().endsWith("Z")).toBe(true)
    })
})
