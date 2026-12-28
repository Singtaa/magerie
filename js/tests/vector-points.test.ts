// Point edits (vector/points.ts): the nearest spot on a path's outline, a
// point inserted there without changing the shape, a point removed with its
// neighbours joined, and the same edit carried through every Shape key.

import { describe, test, expect } from "./framework"
import { nearestOnOutline, insertPoint, removePoints, editPoints, morphAnchors } from "../src/vector"
import type { VectorAnchor } from "../src/vector"

const A = (x: number, y: number, h: Partial<VectorAnchor> = {}): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0, ...h })
const SQUARE = [A(0, 0, { corner: true }), A(100, 0, { corner: true }), A(100, 100, { corner: true }), A(0, 100, { corner: true })]
const D = (h: Partial<VectorAnchor> = {}): VectorAnchor => A(0, 0, h)

/** Point at `t` on the segment from anchor `i` to anchor `j`. */
function at(a: readonly VectorAnchor[], i: number, j: number, t: number) {
    const p0 = a[i], p3 = a[j]
    const c0 = { x: p0.x + p0.outDx, y: p0.y + p0.outDy }, c1 = { x: p3.x + p3.inDx, y: p3.y + p3.inDy }
    const u = 1 - t
    return {
        x: u * u * u * p0.x + 3 * u * u * t * c0.x + 3 * u * t * t * c1.x + t * t * t * p3.x,
        y: u * u * u * p0.y + 3 * u * u * t * c0.y + 3 * u * t * t * c1.y + t * t * t * p3.y,
    }
}
function near(a: { x: number; y: number }, b: { x: number; y: number }, eps = 1e-6) {
    if (Math.abs(a.x - b.x) > eps || Math.abs(a.y - b.y) > eps) throw new Error(`expected (${b.x}, ${b.y}), got (${a.x}, ${a.y})`)
}
/** The two halves of a split trace the original segment exactly. */
function expectSplitKeepsCurve(before: readonly VectorAnchor[], i: number, j: number, after: readonly VectorAnchor[], ni: number, nj: number, t: number) {
    for (let k = 0; k <= 10; k++) {
        const u = k / 10
        near(at(after, ni, ni + 1, u), at(before, i, j, t * u))
        near(at(after, ni + 1, nj, u), at(before, i, j, t + (1 - t) * u))
    }
}

describe("vector points - the nearest spot on the outline", () => {
    test("a probe beside an edge lands on that edge, with its distance", () => {
        const n = nearestOnOutline(SQUARE, true, 30, -4)!
        expect(n.seg).toBe(0)
        near(n, { x: 30, y: 0 }, 1e-3)
        expect(Math.abs(n.dist - 4) < 1e-3).toBe(true)
    })

    test("a closed path's closing segment is the last anchor's; an open path has none", () => {
        const closed = nearestOnOutline(SQUARE, true, -3, 50)!
        expect(closed.seg).toBe(3)
        near(closed, { x: 0, y: 50 }, 1e-3)
        const open = nearestOnOutline(SQUARE, false, -3, 50)!
        expect(open.seg).toBe(2)
        expect(open.dist > 40).toBe(true)
    })
})

describe("vector points - insert", () => {
    test("on a straight edge: a corner with no handles, on the line, after the segment's start", () => {
        const n = nearestOnOutline(SQUARE, true, 30, -4)!
        const out = insertPoint(SQUARE, true, n.seg, n.t, true)!
        expect(out.length).toBe(5)
        near(out[1], { x: 30, y: 0 }, 1e-3)
        expect(out[1]).toEqual({ ...out[1], inDx: 0, inDy: 0, outDx: 0, outDy: 0, corner: true })
        expect(out[0]).toEqual(SQUARE[0])
        expect(out[2]).toEqual(SQUARE[1])
    })

    test("on a curve: the two new segments trace the old one exactly", () => {
        const curve = [A(0, 0, { outDx: 40, outDy: 0 }), A(100, 100, { inDx: 0, inDy: -40 })]
        const out = insertPoint(curve, false, 0, 0.37, false)!
        expect(out.length).toBe(3)
        expectSplitKeepsCurve(curve, 0, 1, out, 0, 2, 0.37)
        // The new point's handles are collinear (a smooth point).
        const p = out[1]
        expect(Math.abs(p.inDx * p.outDy - p.inDy * p.outDx) < 1e-6).toBe(true)
        expect(p.corner).toBe(undefined)
    })

    test("on the closing segment: the point goes after the contour's last anchor, the first stays first", () => {
        const out = insertPoint(SQUARE, true, 3, 0.5, true)!
        expect(out.length).toBe(5)
        near(out[4], { x: 0, y: 50 })
        expect(out[0]).toEqual(SQUARE[0])
    })

    test("a compound path: the next contour keeps its start, the new point starts nothing", () => {
        const two = [...SQUARE, A(20, 20, { newSubpath: true }), A(80, 20), A(80, 80)]
        const out = insertPoint(two, true, 6, 0.5, true)!
        expect(out.length).toBe(8)
        expect(out[4].newSubpath).toBe(true)
        expect(out[7].newSubpath).toBe(undefined)
        near(out[7], { x: 50, y: 50 })
        const first = insertPoint(two, true, 3, 0.5, true)!
        expect(first[4].newSubpath).toBe(undefined)
        expect(first[5].newSubpath).toBe(true)
    })

    test("an open path's last anchor starts no segment", () => {
        expect(insertPoint(SQUARE, false, 3, 0.5, true)).toBe(null)
    })
})

describe("vector points - remove", () => {
    test("the neighbours join; `keep` maps the old indices", () => {
        const r = removePoints(SQUARE, [1])!
        expect(r.anchors).toEqual([SQUARE[0], SQUARE[2], SQUARE[3]])
        expect(r.keep).toEqual([0, 2, 3])
    })

    test("a contour's first point: the next one starts the contour", () => {
        const two = [...SQUARE, A(20, 20, { newSubpath: true }), A(80, 20), A(80, 80)]
        const r = removePoints(two, [4])!
        expect(r.anchors.length).toBe(6)
        expect(r.anchors[4]).toEqual({ ...two[5], newSubpath: true })
    })

    test("a contour left with one point goes; the path's new first point starts nothing", () => {
        const two = [A(0, 0), A(10, 0), A(20, 20, { newSubpath: true }), A(80, 20), A(80, 80)]
        const r = removePoints(two, [1])!
        expect(r.keep).toEqual([2, 3, 4])
        expect(r.anchors[0].newSubpath).toBe(undefined)
        expect(removePoints([A(0, 0), A(10, 0)], [0])!.anchors).toEqual([])
    })

    test("several at once, in any order: one pass, `keep` maps them all", () => {
        const r = removePoints(SQUARE, [3, 1])!
        expect(r.anchors).toEqual([SQUARE[0], SQUARE[2]])
        expect(r.keep).toEqual([0, 2])
    })

    test("several in one contour leave one point: the contour goes, the other stays", () => {
        const two = [A(0, 0), A(10, 0), A(10, 10), A(20, 20, { newSubpath: true }), A(80, 20), A(80, 80)]
        const r = removePoints(two, [0, 2])!
        expect(r.keep).toEqual([3, 4, 5])
        expect(r.anchors[0].newSubpath).toBe(undefined)
    })

    test("every point: nothing left; a stray index is no edit", () => {
        expect(removePoints(SQUARE, [0, 1, 2, 3])!.anchors).toEqual([])
        expect(removePoints(SQUARE, [4])).toBe(null)
        expect(removePoints(SQUARE, [])).toBe(null)
    })
})

describe("vector points - every Shape key takes the same edit", () => {
    // A key that bows the top edge: its segment is a curve, the base's a line.
    const BOW: VectorAnchor[] = [D({ outDx: 30, outDy: -40 }), D({ inDx: -30, inDy: -40 }), D(), D()]

    test("an insert keeps the base's shape and the key's", () => {
        const r = editPoints(SQUARE, true, [[], BOW], { kind: "insert", seg: 0, t: 0.4 })!
        expect(r.anchors.length).toBe(5)
        expect(r.deltas[0]).toEqual([])
        expect(r.deltas[1].length).toBe(5)
        // Curved in the key, so the base splits too (no straight shortcut):
        // its new point lies on the line, handles along it.
        expectSplitKeepsCurve(SQUARE, 0, 1, r.anchors, 0, 2, 0.4)
        const keyed = morphAnchors(SQUARE, BOW)
        expectSplitKeepsCurve(keyed, 0, 1, morphAnchors(r.anchors, r.deltas[1]), 0, 2, 0.4)
    })

    test("halfway between two keys the tween keeps its shape", () => {
        const r = editPoints(SQUARE, true, [[], BOW], { kind: "insert", seg: 0, t: 0.4 })!
        const half = (d: readonly VectorAnchor[]) => d.map(a => ({ ...a, x: a.x / 2, y: a.y / 2, inDx: a.inDx / 2, inDy: a.inDy / 2, outDx: a.outDx / 2, outDy: a.outDy / 2 }))
        expectSplitKeepsCurve(morphAnchors(SQUARE, half(BOW)), 0, 1, morphAnchors(r.anchors, half(r.deltas[1])), 0, 2, 0.4)
    })

    test("straight in the base and every key: a corner with no handles in each", () => {
        const lift: VectorAnchor[] = [D(), D({ y: 20 }), D(), D()]
        const r = editPoints(SQUARE, true, [lift], { kind: "insert", seg: 0, t: 0.5 })!
        expect(r.anchors[1]).toEqual(A(50, 0, { corner: true }))
        const keyed = morphAnchors(r.anchors, r.deltas[0])
        near(keyed[1], { x: 50, y: 10 })
        expect(keyed[1].outDx).toBe(0)
    })

    test("a remove drops the same point from each key; identity stays identity", () => {
        const lift: VectorAnchor[] = [D(), D({ y: 20 }), D({ x: 5 }), D()]
        const r = editPoints(SQUARE, true, [[], lift], { kind: "remove", indices: [1] })!
        expect(r.anchors.length).toBe(3)
        expect(r.deltas[0]).toEqual([])
        expect(r.deltas[1]).toEqual([D(), D({ x: 5 }), D()])
    })

    test("a remove of several drops the same points from each key", () => {
        const lift: VectorAnchor[] = [D(), D({ y: 20 }), D({ x: 5 }), D({ y: 7 })]
        const r = editPoints(SQUARE, true, [[], lift], { kind: "remove", indices: [0, 2] })!
        expect(r.anchors).toEqual([SQUARE[1], SQUARE[3]])
        expect(r.deltas[1]).toEqual([D({ y: 20 }), D({ y: 7 })])
    })

    test("a key that already did not fit is left as it was", () => {
        const stale: VectorAnchor[] = [D(), D()]
        const r = editPoints(SQUARE, true, [stale], { kind: "insert", seg: 0, t: 0.5 })!
        expect(r.deltas[0]).toEqual(stale)
    })
})
