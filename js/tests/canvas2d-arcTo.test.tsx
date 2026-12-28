// Tests for canvasArcTo — Canvas2D arcTo geometry translator.

import { describe, test, expect } from "./framework"
import { canvasArcTo } from "../src/canvas2d"

describe("canvasArcTo — degenerate cases collapse to lineTo", () => {
    test("zero radius → no arc, just lineTo to control point", () => {
        const r = canvasArcTo(0, 0, 100, 0, 100, 100, 0)
        expect(r.arc).toBeNull()
        expect(r.lineTo).toEqual({ x: 100, y: 0 })
    })

    test("negative radius → no arc, just lineTo", () => {
        const r = canvasArcTo(0, 0, 100, 0, 100, 100, -10)
        expect(r.arc).toBeNull()
        expect(r.lineTo).toEqual({ x: 100, y: 0 })
    })

    test("current point coincides with control → no arc", () => {
        const r = canvasArcTo(50, 50, 50, 50, 100, 100, 30)
        expect(r.arc).toBeNull()
    })

    test("control point coincides with end → no arc", () => {
        const r = canvasArcTo(0, 0, 100, 100, 100, 100, 30)
        expect(r.arc).toBeNull()
    })

    test("collinear points (same direction) → no arc", () => {
        const r = canvasArcTo(0, 0, 50, 0, 100, 0, 30)
        expect(r.arc).toBeNull()
    })

    test("collinear points (opposite direction, U-turn) → no arc", () => {
        // current → control → end where control is "between" current and end on the same line
        // but going through it twice — degenerate case, no rounding possible
        const r = canvasArcTo(0, 0, 100, 0, 50, 0, 30)
        expect(r.arc).toBeNull()
    })
})

describe("canvasArcTo — 90° right-then-down corner", () => {
    // L-shape: (0, 100) → (100, 100) → (100, 0). In canvas coords (Y-down)
    // this is "right then up" visually; the arc rounds the OUTER corner.
    const result = canvasArcTo(0, 100, 100, 100, 100, 0, 30)

    test("first tangent point sits 30 units back from control along incoming segment", () => {
        expect(result.lineTo.x).toBeCloseTo(70, 5)
        expect(result.lineTo.y).toBeCloseTo(100, 5)
    })

    test("arc center is on the bisector, inside the corner", () => {
        expect(result.arc).not.toBeNull()
        expect(result.arc!.cx).toBeCloseTo(70, 5)
        expect(result.arc!.cy).toBeCloseTo(70, 5)
    })

    test("arc radius matches the requested radius", () => {
        expect(result.arc!.radius).toBe(30)
    })

    test("start angle points at first tangent (atan2 of (100-70, 70-70) = π/2)", () => {
        expect(result.arc!.startAngle).toBeCloseTo(Math.PI / 2, 5)
    })

    test("end angle points at second tangent (atan2 of (70-70, 100-70) = 0)", () => {
        expect(result.arc!.endAngle).toBeCloseTo(0, 5)
    })

    test("arc direction is counterclockwise (left turn at control point)", () => {
        // u1 = (-1, 0), u2 = (0, -1) → sinThetaSigned = +1 → CCW arc
        expect(result.arc!.counterclockwise).toBe(true)
    })
})

describe("canvasArcTo — 90° right-then-up (mirror image)", () => {
    // L-shape: (0, 0) → (100, 0) → (100, 100). Right turn at the corner.
    const result = canvasArcTo(0, 0, 100, 0, 100, 100, 30)

    test("first tangent point at (70, 0)", () => {
        expect(result.lineTo.x).toBeCloseTo(70, 5)
        expect(result.lineTo.y).toBeCloseTo(0, 5)
    })

    test("arc center at (70, 30)", () => {
        expect(result.arc!.cx).toBeCloseTo(70, 5)
        expect(result.arc!.cy).toBeCloseTo(30, 5)
    })

    test("arc direction is clockwise (right turn at control point)", () => {
        // u1 = (-1, 0), u2 = (0, 1) → sinThetaSigned = -1 → CW arc
        expect(result.arc!.counterclockwise).toBe(false)
    })
})

describe("canvasArcTo — tangent distance follows the formula r / tan(θ/2)", () => {
    // For an opening angle θ between u1 (control→current) and u2 (control→end),
    // each tangent point lies distance d = r / tan(θ/2) along its edge from
    // the control point. Verified against multiple angles.
    function setupAtAngle(halfAngle: number, radius: number) {
        const cur = { x: Math.cos(halfAngle) * 100, y: Math.sin(halfAngle) * 100 }
        const end = { x: Math.cos(-halfAngle) * 100, y: Math.sin(-halfAngle) * 100 }
        return canvasArcTo(cur.x, cur.y, 0, 0, end.x, end.y, radius)
    }

    test("60° opening: d = r / tan(30°)", () => {
        const result = setupAtAngle(Math.PI / 6, 10)
        const t1Dist = Math.hypot(result.lineTo.x, result.lineTo.y)
        expect(t1Dist).toBeCloseTo(10 / Math.tan(Math.PI / 6), 4)
    })

    test("90° opening: d = r (tan(45°) = 1)", () => {
        const result = setupAtAngle(Math.PI / 4, 30)
        const t1Dist = Math.hypot(result.lineTo.x, result.lineTo.y)
        expect(t1Dist).toBeCloseTo(30, 4)
    })

    test("120° opening: d = r / tan(60°)", () => {
        const result = setupAtAngle(Math.PI / 3, 20)
        const t1Dist = Math.hypot(result.lineTo.x, result.lineTo.y)
        expect(t1Dist).toBeCloseTo(20 / Math.tan(Math.PI / 3), 4)
    })
})

describe("canvasArcTo — tangent points are equidistant from control point", () => {
    test("distances |T1-P1| and |T2-P1| are equal", () => {
        const result = canvasArcTo(0, 50, 100, 50, 100, 0, 25)
        const t1d = Math.hypot(result.lineTo.x - 100, result.lineTo.y - 50)
        // Compute T2 from the arc center and end-angle direction
        const t2x = result.arc!.cx + result.arc!.radius * Math.cos(result.arc!.endAngle)
        const t2y = result.arc!.cy + result.arc!.radius * Math.sin(result.arc!.endAngle)
        const t2d = Math.hypot(t2x - 100, t2y - 50)
        expect(t1d).toBeCloseTo(t2d, 5)
    })
})

describe("canvasArcTo — arc center is exactly radius from both tangent points", () => {
    test("|T1 - C| ≈ |T2 - C| ≈ radius", () => {
        const result = canvasArcTo(20, 80, 100, 100, 180, 80, 15)
        const t1Distance = Math.hypot(result.lineTo.x - result.arc!.cx, result.lineTo.y - result.arc!.cy)
        expect(t1Distance).toBeCloseTo(15, 4)
        // T2 from the arc end angle
        const t2x = result.arc!.cx + 15 * Math.cos(result.arc!.endAngle)
        const t2y = result.arc!.cy + 15 * Math.sin(result.arc!.endAngle)
        const t2Distance = Math.hypot(t2x - result.arc!.cx, t2y - result.arc!.cy)
        expect(t2Distance).toBeCloseTo(15, 4)
    })
})
