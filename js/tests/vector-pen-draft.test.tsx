// The Pen tool's draft (vector/penDraft.ts): the path a click-to-place pen
// holds before it is committed. Pure-function coverage: a click is a corner,
// the drag after a press pulls mirrored handles (Alt breaks them), a press on
// the first point closes, Shift steps to 45°, and one step back undoes the
// last press with what its drag did. The overlay is in pen-path.test.tsx.

import { describe, test, expect } from "./framework"
import {
    EMPTY_PEN_DRAFT,
    penPlace,
    penPull,
    penClose,
    penBack,
    penPath,
    stepTo45,
} from "../src/vector"
import type { VectorPathStyle } from "../src/graph-model"

const STYLE: VectorPathStyle = { fill: "none", stroke: "#fff", strokeWidth: 2 }
const r = (v: number) => Math.round(v * 1000) / 1000
const handles = (a: { inDx: number; inDy: number; outDx: number; outDy: number }) => [a.inDx, a.inDy, a.outDx, a.outDy].map(r)

describe("pen draft - corners and curves", () => {
    test("clicks place corner points with no handles", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPlace(d, { x: 100, y: 0 }, false)
        d = penPlace(d, { x: 100, y: 50 }, false)
        expect(d.anchors.map(a => [a.x, a.y])).toEqual([[0, 0], [100, 0], [100, 50]])
        for (const a of d.anchors) {
            expect(a.corner).toBe(true)
            expect(handles(a)).toEqual([0, 0, 0, 0])
        }
        expect(d.closed).toBe(false)
    })

    test("the drag after a press pulls the out handle and mirrors the in handle", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPlace(d, { x: 100, y: 0 }, false)
        d = penPull(d, { x: 130, y: 40 }, false, false)
        const last = d.anchors[1]
        expect(handles(last)).toEqual([-30, -40, 30, 40])
        // Mirrored: no corner flag, so editing keeps the pair together.
        expect(last.corner).toBe(undefined)
        // The pull moved the handle, not the point.
        expect([last.x, last.y]).toEqual([100, 0])
    })

    test("a pull is live: each move replaces the last one's handles", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPull(d, { x: 50, y: 50 }, false, false)
        d = penPull(d, { x: 10, y: 0 }, false, false)
        expect(handles(d.anchors[0])).toEqual([-10, 0, 10, 0])
    })

    test("Alt breaks the pair: only the out handle moves, the in handle stays", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPlace(d, { x: 100, y: 0 }, false)
        d = penPull(d, { x: 130, y: 0 }, false, false)
        d = penPull(d, { x: 100, y: 40 }, true, false)
        const last = d.anchors[1]
        expect(handles(last)).toEqual([-30, 0, 0, 40])
        expect(last.corner).toBe(true)
    })

    test("a pull back onto the point leaves a corner with no handles", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPull(d, { x: 30, y: 0 }, false, false)
        d = penPull(d, { x: 0, y: 0 }, false, false)
        expect(handles(d.anchors[0])).toEqual([0, 0, 0, 0])
        expect(d.anchors[0].corner).toBe(true)
    })
})

describe("pen draft - Shift", () => {
    test("Shift steps a new point to 45° from the last one, keeping the distance", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPlace(d, { x: 100, y: 12 }, true)
        expect([r(d.anchors[1].x), r(d.anchors[1].y)]).toEqual([r(Math.hypot(100, 12)), 0])
        d = penPlace(d, { x: 140, y: 52 }, true)
        const p = d.anchors[2], q = d.anchors[1]
        expect(r(p.x - q.x)).toBe(r(p.y - q.y))
    })

    test("the first point has nothing to step from: Shift leaves it where it is", () => {
        const d = penPlace(EMPTY_PEN_DRAFT, { x: 7, y: 9 }, true)
        expect([d.anchors[0].x, d.anchors[0].y]).toEqual([7, 9])
    })

    test("Shift steps a pulled handle to 45°", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPull(d, { x: 3, y: 40 }, false, true)
        const a = d.anchors[0]
        expect([r(a.outDx), r(a.outDy)]).toEqual([0, r(Math.hypot(3, 40))])
        expect([r(a.inDx), r(a.inDy)]).toEqual([0, -r(Math.hypot(3, 40))])
    })

    test("stepTo45 keeps the axis zeros exact", () => {
        const p = stepTo45({ x: 10, y: 10 }, { x: 10.5, y: 60 })
        expect(p.x).toBe(10)
    })
})

describe("pen draft - closing", () => {
    test("close joins the last point to the first", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPlace(d, { x: 100, y: 0 }, false)
        d = penPlace(d, { x: 50, y: 80 }, false)
        d = penClose(d)
        expect(d.closed).toBe(true)
        expect(d.anchors).toHaveLength(3)
    })

    test("the drag after a close shapes the closing curve at the first point", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPlace(d, { x: 100, y: 0 }, false)
        d = penPlace(d, { x: 50, y: 80 }, false)
        d = penClose(d)
        d = penPull(d, { x: 20, y: -20 }, false, false)
        expect(handles(d.anchors[0])).toEqual([-20, 20, 20, -20])
        // The other points are untouched.
        expect(handles(d.anchors[2])).toEqual([0, 0, 0, 0])
    })

    test("Alt on the closing drag keeps the first segment: only the in handle moves", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPull(d, { x: 30, y: 0 }, false, false)
        d = penPlace(d, { x: 100, y: 50 }, false)
        d = penClose(d)
        d = penPull(d, { x: 0, y: 40 }, true, false)
        expect(handles(d.anchors[0])).toEqual([0, -40, 30, 0])
    })

    test("a closed draft takes no more points", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPlace(d, { x: 100, y: 0 }, false)
        d = penClose(d)
        const after = penPlace(d, { x: 300, y: 300 }, false)
        expect(after).toBe(d)
    })

    test("one point can't close", () => {
        const d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        expect(penClose(d).closed).toBe(false)
    })
})

describe("pen draft - one step back", () => {
    test("back removes the last point, with what its drag did to the one before", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPlace(d, { x: 100, y: 0 }, false)
        d = penPull(d, { x: 120, y: 30 }, false, false)
        const two = d
        d = penPlace(d, { x: 200, y: 0 }, false)
        d = penBack(d)
        expect(d).toBe(two)
        expect(handles(d.anchors[1])).toEqual([-20, -30, 20, 30])
    })

    test("back after a close reopens the path and restores the first point's handles", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPull(d, { x: 30, y: 0 }, false, false)
        d = penPlace(d, { x: 100, y: 50 }, false)
        d = penClose(d)
        d = penPull(d, { x: 0, y: 40 }, false, false)
        d = penBack(d)
        expect(d.closed).toBe(false)
        expect(handles(d.anchors[0])).toEqual([-30, 0, 30, 0])
        expect(d.anchors).toHaveLength(2)
    })

    test("back down to nothing, then stays empty", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPlace(d, { x: 10, y: 0 }, false)
        d = penBack(penBack(d))
        expect(d.anchors).toHaveLength(0)
        expect(penBack(d).anchors).toHaveLength(0)
    })
})

describe("pen draft - the committed path", () => {
    test("two or more points make a path with the given id and style", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPlace(d, { x: 10, y: 0 }, false)
        const p = penPath(d, "p1", STYLE)!
        expect(p.id).toBe("p1")
        expect(p.closed).toBe(false)
        expect(p.style).toEqual(STYLE)
        expect(p.anchors.map(a => [a.x, a.y])).toEqual([[0, 0], [10, 0]])
    })

    test("fewer than two points make no path", () => {
        expect(penPath(EMPTY_PEN_DRAFT, "p", STYLE)).toBe(null)
        expect(penPath(penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false), "p", STYLE)).toBe(null)
    })

    test("the path carries no draft history", () => {
        let d = penPlace(EMPTY_PEN_DRAFT, { x: 0, y: 0 }, false)
        d = penPlace(d, { x: 10, y: 0 }, false)
        const p = penPath(d, "p", STYLE)! as unknown as Record<string, unknown>
        expect(Object.keys(p).sort()).toEqual(["anchors", "closed", "id", "style"])
    })
})
