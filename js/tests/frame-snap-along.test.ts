// snapPointAlong: a point that can only move on one line (a resize edge, a
// corner held to its ratio, a rotated box's handle) snaps where that line
// meets the nearest target, and never leaves the line.

import { describe, test, expect } from "./framework"
import { snapTargets, snapPoint, snapPointAlong } from "../src/frame-snap"
import type { Box, SnapOptions } from "../src/frame-snap"

const FRAME: Box = { minX: 0, minY: 0, maxX: 512, maxY: 512 }
const box = (x: number, y: number, w: number, h: number): Box => ({ minX: x, minY: y, maxX: x + w, maxY: y + h })
const ON: SnapOptions = { tolerance: 6, objects: true, pixel: true }
const empty = () => snapTargets(FRAME, [], new Set())

describe("frame-snap - along a line", () => {
    test("along x it is snapPoint on x alone", () => {
        for (const [x, y] of [[253.2, 300.4], [148, 77.7], [400.6, 12]]) {
            const t = snapTargets(FRAME, [{ id: "a", box: box(100, 100, 50, 50) }], new Set())
            const a = snapPointAlong(x, y, { x: 1, y: 0 }, t, ON)
            const p = snapPoint(x, y, t, ON, { x: true, y: false })
            expect(a.x).toBe(p.x)
            expect(a.y).toBe(p.y)
            expect(a.lines).toEqual(p.lines)
        }
    })

    test("along y it is snapPoint on y alone, whatever the sign", () => {
        const a = snapPointAlong(300.4, 253.2, { x: 0, y: -3 }, empty(), ON)
        const p = snapPoint(300.4, 253.2, empty(), ON, { x: false, y: true })
        expect(a.x).toBe(p.x)
        expect(a.y).toBe(p.y)
        expect(a.y).toBe(256)
    })

    test("on a 45° line, the nearer of an x and a y target wins, and the point stays on the line", () => {
        // From (252, 253): the Frame centre x = 256 is 4 along x, y = 256 is
        // 3 along y. On the diagonal, |t| is 4·√2 vs 3·√2: y wins.
        const a = snapPointAlong(252, 253, { x: 1, y: 1 }, empty(), ON)
        expect(a.y).toBeCloseTo(256, 9)
        expect(a.x).toBeCloseTo(255, 9)
        expect(a.lines.y?.value).toBe(256)
        expect(a.lines.x).toBe(undefined)
        expect(a.guides.every(g => g.axis === "y")).toBe(true)
    })

    test("a line nearly parallel to a target never jumps far along itself to reach it", () => {
        // x = 256 is 3 away across, but the line runs almost along y: reaching
        // it would mean 3/0.05 = 60 units along. No snap; pixel rounds y.
        const a = snapPointAlong(253, 100.4, { x: 0.05, y: 1 }, empty(), { ...ON, pixel: false })
        expect(a.x).toBe(253)
        expect(a.y).toBe(100.4)
        expect(a.lines).toEqual({})
    })

    test("a zero direction snaps nothing", () => {
        const a = snapPointAlong(253.2, 254.1, { x: 0, y: 0 }, empty(), ON)
        expect(a.x).toBe(253.2)
        expect(a.y).toBe(254.1)
        expect(a.lines).toEqual({})
        expect(a.guides).toHaveLength(0)
    })

    test("Ctrl's objects off: whole pixels only, along the dominant axis", () => {
        const a = snapPointAlong(252.3, 253.1, { x: 2, y: 1 }, empty(), { ...ON, objects: false })
        expect(a.x).toBe(252)
        expect(a.y).toBeCloseTo(253.1 - 0.15, 9)
    })
})
