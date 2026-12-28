// Handle mirroring per point and the bend (vector/mirror.ts, vector/bend.ts),
// Figma's three modes: none, angle, angle and length.

import { describe, test, expect } from "./framework"
import { anchorMirroring, withMirroring, dragHandle, bendSegment } from "../src/vector"
import type { VectorAnchor } from "../src/vector"

const A = (x: number, y: number, h: Partial<VectorAnchor> = {}): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0, ...h })
// + 0: no -0 in an exact compare.
const handles = (a: VectorAnchor) => [a.inDx, a.inDy, a.outDx, a.outDy].map(v => Math.round(v * 1e6) / 1e6 + 0)

function at(a: readonly VectorAnchor[], i: number, j: number, t: number) {
    const p0 = a[i], p3 = a[j]
    const c0 = { x: p0.x + p0.outDx, y: p0.y + p0.outDy }, c1 = { x: p3.x + p3.inDx, y: p3.y + p3.inDy }
    const u = 1 - t
    return {
        x: u * u * u * p0.x + 3 * u * u * t * c0.x + 3 * u * t * t * c1.x + t * t * t * p3.x,
        y: u * u * u * p0.y + 3 * u * u * t * c0.y + 3 * u * t * t * c1.y + t * t * t * p3.y,
    }
}

describe("vector mirror: the three modes", () => {
    test("stored as corner / mirror; unset is angle and length", () => {
        expect([anchorMirroring(A(0, 0)), anchorMirroring(A(0, 0, { corner: true })), anchorMirroring(A(0, 0, { mirror: "angle" }))]).toEqual(["angleLength", "none", "angle"])
        const set = withMirroring(A(0, 0, { corner: true }), "angle")
        expect([set.corner, set.mirror]).toEqual([undefined, "angle"])
        expect(Object.keys(withMirroring(A(0, 0, { mirror: "angle" }), "angleLength")).includes("mirror")).toBe(false)
    })

    test("a handle drag: angle and length mirrors both, angle keeps the other's length, none leaves it", () => {
        const p = A(0, 0, { inDx: -20, inDy: 0, outDx: 40, outDy: 0 })
        expect(handles(dragHandle(p, "out", 0, 40))).toEqual([-40, -40, 40, 40])
        const angle = dragHandle({ ...p, mirror: "angle" }, "out", -40, 40)
        expect(handles(angle)).toEqual([0, -20, 0, 40])
        expect(handles(dragHandle({ ...p, corner: true }, "out", 0, 40))).toEqual([-20, 0, 40, 40])
    })

    test("a plain drag keeps a corner a corner; Alt breaks a smooth point", () => {
        expect(dragHandle(A(0, 0, { corner: true, outDx: 10 }), "out", 5, 5).corner).toBe(true)
        const broken = dragHandle(A(0, 0, { inDx: -10, outDx: 10 }), "in", 0, -10, true)
        expect([broken.corner, ...handles(broken)]).toEqual([true, -10, -10, 10, 0])
    })

    test("setting a mode realigns the in handle to the out handle", () => {
        const p = A(0, 0, { corner: true, inDx: 0, inDy: 30, outDx: 40, outDy: 0 })
        expect(handles(withMirroring(p, "angleLength"))).toEqual([-40, 0, 40, 0])
        expect(handles(withMirroring(p, "angle"))).toEqual([-30, 0, 40, 0])
        expect(handles(withMirroring(p, "none"))).toEqual([0, 30, 40, 0])
    })
})

describe("vector bend: the grabbed spot follows the pointer", () => {
    // A straight top edge 0..100 between two corners, then down.
    const PATH = [A(0, 0, { corner: true }), A(100, 0, { corner: true }), A(100, 100, { corner: true })]

    test("a straight segment curves through the dragged point; the corners stay corners", () => {
        const bent = bendSegment(PATH, false, 0, 0.5, 0, -30)!
        const p = at(bent, 0, 1, 0.5)
        expect([Math.round(p.x * 1e6) / 1e6, Math.round(p.y * 1e6) / 1e6]).toEqual([50, -30])
        expect([bent[0].corner, bent[1].corner]).toEqual([true, true])
        // The next segment keeps its straight start: a corner's other handle stays.
        expect([bent[1].outDx, bent[1].outDy]).toEqual([0, 0])
        expect(PATH[0].outDy).toBe(0)
    })

    test("off-centre: the spot at t follows", () => {
        const bent = bendSegment(PATH, false, 0, 0.3, 10, 20)!
        const before = at(PATH, 0, 1, 0.3), after = at(bent, 0, 1, 0.3)
        expect([Math.round((after.x - before.x) * 1e6) / 1e6, Math.round((after.y - before.y) * 1e6) / 1e6]).toEqual([10, 20])
    })

    test("a smooth end turns its other handle with it", () => {
        const smooth = [A(0, 0, { corner: true }), A(100, 0, { inDx: -20, outDx: 20 }), A(200, 0, { corner: true })]
        const bent = bendSegment(smooth, false, 0, 0.5, 0, -30)!
        expect(bent[1].outDx).toBe(-bent[1].inDx)
        expect(bent[1].outDy).toBe(-bent[1].inDy)
    })

    test("an unflagged point with no handles keeps its other side straight", () => {
        const pen = [A(0, 0), A(100, 0), A(200, 0)]
        const bent = bendSegment(pen, false, 0, 0.5, 0, -30)!
        expect([bent[1].outDx, bent[1].outDy, bent[0].inDx, bent[0].inDy]).toEqual([0, 0, 0, 0])
    })

    test("the closing segment of a closed path bends; an open path's last anchor starts none", () => {
        expect(bendSegment(PATH, true, 2, 0.5, 5, 0)).not.toBe(null)
        expect(bendSegment(PATH, false, 2, 0.5, 5, 0)).toBe(null)
    })
})
