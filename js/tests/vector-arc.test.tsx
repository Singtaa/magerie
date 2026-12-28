// Ellipse arcs (vector/arc.ts): Start, Sweep and Ratio on an ellipse, as
// Figma's Arc tool, plus Ratio 1 as an open arc. Pure-function coverage: the
// exact ends, the fixed anchor count per kind (so Shape keys between two arcs
// fit), the curve against the true circle, the fit back from stored anchors
// after a resize or a flip, and a turned arc that keeps its look when its
// anchors are made again (node-graph/frame/pathArc.ts). The board and the
// fields are in frame-arc.test.tsx.

import { describe, test, expect } from "./framework"
import {
    arcAnchors,
    fitEllipseFrame,
    arcForDisplay,
    arcWithEnd,
    ellipseAngleAt,
    ellipsePoint,
    arcRatioAt,
    ellipseAnchors,
    FULL_ELLIPSE_ARC,
    flattenVectorPath,
} from "../src/vector"
import { restDrawnAnchors } from "../src/pipeline-core"
import { pathWithArc } from "../src/node-graph"
import type { VectorPath, VectorAnchor } from "../src/graph-model"

const F = { cx: 100, cy: 100, rx: 50, ry: 50 }
const STYLE = { fill: "none", stroke: "#fff", strokeWidth: 2 } as const
const deg = (d: number) => d * Math.PI / 180
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps
const pathOf = (anchors: VectorAnchor[], closed: boolean, arc = FULL_ELLIPSE_ARC, rotation?: number): VectorPath =>
    ({ id: "e", anchors, closed, style: { ...STYLE }, arc, ...(rotation ? { rotation } : {}) })

describe("arc - the ends are exact", () => {
    test("Sweep 60 from Start 0 ends at 60° on the circle", () => {
        const { anchors, closed } = arcAnchors(F, { start: 0, sweep: 60, ratio: 1 })
        expect(closed).toBe(false)
        const first = anchors[0], last = anchors[anchors.length - 1]
        expect(near(first.x, 150) && near(first.y, 100)).toBe(true)
        expect(near(last.x, 100 + 50 * Math.cos(deg(60))) && near(last.y, 100 + 50 * Math.sin(deg(60)))).toBe(true)
    })

    test("Start turns the arc: Start 90, Sweep 90 runs from the bottom to the left", () => {
        const { anchors } = arcAnchors(F, { start: 90, sweep: 90, ratio: 1 })
        expect(near(anchors[0].x, 100) && near(anchors[0].y, 150)).toBe(true)
        expect(near(anchors[4].x, 50) && near(anchors[4].y, 100)).toBe(true)
    })

    test("a negative Sweep runs the other way", () => {
        const { anchors } = arcAnchors(F, { start: 0, sweep: -60, ratio: 1 })
        const last = anchors[anchors.length - 1]
        expect(near(last.y, 100 - 50 * Math.sin(deg(60)))).toBe(true)
    })

    test("the curve stays on the circle between the ends", () => {
        const { anchors, closed } = arcAnchors(F, { start: 10, sweep: 300, ratio: 1 })
        const pts = flattenVectorPath({ id: "a", anchors, closed, style: { ...STYLE } }, 16)
        const worst = Math.max(...pts.map(p => Math.abs(Math.hypot(p.x - 100, p.y - 100) - 50)))
        expect(worst).toBeLessThan(50 * 1e-4)
    })
})

describe("arc - one anchor count per kind", () => {
    const count = (start: number, sweep: number, ratio: number) => arcAnchors(F, { start, sweep, ratio }).anchors.length

    test("a full ellipse is four anchors, the same as the Ellipse tool draws", () => {
        const { anchors, closed } = arcAnchors(F, FULL_ELLIPSE_ARC)
        expect(closed).toBe(true)
        const tool = ellipseAnchors(100, 100, 50, 50)
        expect(anchors).toHaveLength(4)
        for (let i = 0; i < 4; i++) {
            expect(near(anchors[i].x, tool[i].x) && near(anchors[i].y, tool[i].y)).toBe(true)
            expect(near(anchors[i].outDx, tool[i].outDx) && near(anchors[i].outDy, tool[i].outDy)).toBe(true)
        }
    })

    test("a pie is the centre plus five, closed, whatever the sweep", () => {
        expect(count(0, 60, 0)).toBe(6)
        expect(count(30, 300, 0)).toBe(6)
        const { anchors, closed } = arcAnchors(F, { start: 0, sweep: 60, ratio: 0 })
        expect(closed).toBe(true)
        expect(near(anchors[0].x, 100) && near(anchors[0].y, 100)).toBe(true)
    })

    test("a ring segment is five out and five back, closed", () => {
        expect(count(0, 60, 0.5)).toBe(10)
        expect(count(45, -200, 0.25)).toBe(10)
        const { anchors } = arcAnchors(F, { start: 0, sweep: 60, ratio: 0.5 })
        // The inner run starts at the end angle, at half the radius.
        expect(near(anchors[5].x, 100 + 25 * Math.cos(deg(60))) && near(anchors[5].y, 100 + 25 * Math.sin(deg(60)))).toBe(true)
    })

    test("a full ring is two closed contours of four, the inner one a new subpath", () => {
        const { anchors, closed } = arcAnchors(F, { start: 0, sweep: 360, ratio: 0.5 })
        expect(closed).toBe(true)
        expect(anchors).toHaveLength(8)
        expect(anchors[4].newSubpath).toBe(true)
        expect(near(Math.hypot(anchors[4].x - 100, anchors[4].y - 100), 25)).toBe(true)
    })

    test("Ratio 1 is the open arc: five anchors, whatever the sweep", () => {
        expect(count(0, 60, 1)).toBe(5)
        expect(count(0, 359, 1)).toBe(5)
    })

    test("values out of range are held in range", () => {
        expect(count(0, 720, 0)).toBe(4)
        expect(count(0, 60, 2)).toBe(5)
        expect(count(0, 60, -1)).toBe(6)
    })
})

describe("arc - fitted back from the stored anchors", () => {
    test("the fit finds the centre and radii it was made with", () => {
        const e = { cx: 40, cy: -20, rx: 80, ry: 30 }
        const arc = { start: 20, sweep: 100, ratio: 0.4 }
        const f = fitEllipseFrame(arcAnchors(e, arc).anchors, arc)!
        expect(near(f.cx, 40, 1e-6) && near(f.cy, -20, 1e-6) && near(f.rx, 80, 1e-6) && near(f.ry, 30, 1e-6)).toBe(true)
    })

    test("a resize along the axes keeps it an arc: the fit reads the new radii", () => {
        const arc = { start: 0, sweep: 60, ratio: 1 }
        const scaled = arcAnchors(F, arc).anchors.map(a => ({ ...a, x: a.x * 2, inDx: a.inDx * 2, outDx: a.outDx * 2 }))
        const f = fitEllipseFrame(scaled, arc)!
        expect(near(f.rx, 100, 1e-6) && near(f.ry, 50, 1e-6)).toBe(true)
    })

    test("a flip is a negative radius, shown as the mirrored arc", () => {
        const arc = { start: 0, sweep: 60, ratio: 1 }
        const flipped = arcAnchors(F, arc).anchors.map(a => ({ ...a, x: 200 - a.x, inDx: -a.inDx, outDx: -a.outDx }))
        const f = fitEllipseFrame(flipped, arc)!
        expect(near(f.rx, -50, 1e-6)).toBe(true)
        const shown = arcForDisplay(f, arc)
        expect(near(shown.start, 180) && near(shown.sweep, -60)).toBe(true)
        // Made again from what is shown, it lands where it was.
        const again = arcAnchors({ ...f, rx: 50 }, shown).anchors
        for (let i = 0; i < again.length; i++) expect(near(again[i].x, flipped[i].x, 1e-6) && near(again[i].y, flipped[i].y, 1e-6)).toBe(true)
    })

    test("a shear is no longer an ellipse: no fit", () => {
        const arc = { start: 0, sweep: 120, ratio: 1 }
        const sheared = arcAnchors(F, arc).anchors.map(a => ({ ...a, x: a.x + 0.5 * a.y }))
        expect(fitEllipseFrame(sheared, arc)).toBe(null)
    })

    test("anchors of another kind: no fit", () => {
        const pie = arcAnchors(F, { start: 0, sweep: 60, ratio: 0 }).anchors
        expect(fitEllipseFrame(pie, { start: 0, sweep: 60, ratio: 1 })).toBe(null)
    })
})

describe("arc - a path made again", () => {
    test("Sweep 60 on a drawn ellipse keeps its centre and radius", () => {
        const p = pathOf(ellipseAnchors(100, 100, 50, 50), true)
        const q = pathWithArc(p, { sweep: 60, ratio: 1 })!
        expect(q.arc).toEqual({ start: 0, sweep: 60, ratio: 1 })
        expect(q.closed).toBe(false)
        const last = q.anchors[q.anchors.length - 1]
        expect(near(last.x, 125, 1e-9) && near(last.y, 100 + 50 * Math.sin(deg(60)), 1e-9)).toBe(true)
    })

    test("a turned arc keeps its look when its anchors are made again", () => {
        const p = pathOf(ellipseAnchors(100, 100, 80, 40), true, FULL_ELLIPSE_ARC, deg(30))
        const before = restDrawnAnchors(p)
        // The point at angle 0 (the right end of the long axis) draws here.
        const right = before[0]
        const q = pathWithArc(p, { sweep: 60, ratio: 1 })!
        const after = restDrawnAnchors(q)
        // Its arc still starts at that same drawn point, though the anchors'
        // box centre (the turn's pivot) moved.
        expect(near(after[0].x, right.x, 1e-6) && near(after[0].y, right.y, 1e-6)).toBe(true)
        expect(q.rotation).toBe(p.rotation)
    })

    test("a path without an arc, or one that no longer fits, is not made again", () => {
        const plain: VectorPath = { id: "p", anchors: ellipseAnchors(0, 0, 10, 10), closed: true, style: { ...STYLE } }
        expect(pathWithArc(plain, { sweep: 60 })).toBe(null)
        const sheared = pathOf(ellipseAnchors(0, 0, 10, 10).map(a => ({ ...a, x: a.x + a.y })), true)
        expect(pathWithArc(sheared, { sweep: 60 })).toBe(null)
    })
})

describe("arc - the handles' moves", () => {
    test("the angle at a point reads back the angle it was put at, on a stretched ellipse too", () => {
        const e = { cx: 10, cy: 20, rx: 80, ry: 30 }
        for (const t of [0, 45, 135, 200, 300]) {
            const p = ellipsePoint(e, t)
            expect(near(ellipseAngleAt(e, p.x, p.y), t, 1e-9)).toBe(true)
        }
        // Inside the rim, the same angle.
        const q = ellipsePoint(e, 60, 0.5)
        expect(near(ellipseAngleAt(e, q.x, q.y), 60, 1e-9)).toBe(true)
    })

    test("a mirrored ellipse reads the stored angle: the point drawn at 0 is stored 180", () => {
        const m = { cx: 0, cy: 0, rx: -50, ry: 50 }
        expect(near(ellipseAngleAt(m, 50, 0), 180, 1e-9)).toBe(true)
    })

    test("the end dragged keeps the start: from a full turn to 60 is Sweep 60", () => {
        expect(arcWithEnd(FULL_ELLIPSE_ARC, "end", 60)).toEqual({ start: 0, sweep: 60, ratio: 0 })
        // Back past the start: the end still sits under the pointer.
        expect(arcWithEnd({ start: 0, sweep: 60, ratio: 0 }, "end", -30).sweep).toBe(330)
    })

    test("the start dragged keeps the end", () => {
        const a = arcWithEnd({ start: 0, sweep: 90, ratio: 0.5 }, "start", 30)
        expect(a.start).toBe(30)
        expect(a.sweep).toBe(60)
        expect(a.ratio).toBe(0.5)
    })

    test("a backwards arc keeps its way round", () => {
        expect(arcWithEnd({ start: 0, sweep: -90, ratio: 0 }, "end", -60).sweep).toBe(-60)
        expect(arcWithEnd({ start: 0, sweep: -90, ratio: 0 }, "end", 30).sweep).toBe(-330)
    })

    test("the end on the start: a full turn when it was most of one, else the least", () => {
        expect(arcWithEnd({ start: 10, sweep: 300, ratio: 0 }, "end", 10).sweep).toBe(360)
        expect(Math.abs(arcWithEnd({ start: 10, sweep: 20, ratio: 0 }, "end", 10).sweep)).toBeLessThan(1)
    })

    test("Ratio is how far out along the arc's middle the point is", () => {
        const arc = { start: 0, sweep: 90, ratio: 0 }
        const p = ellipsePoint(F, 45, 0.4)
        expect(near(arcRatioAt(F, arc, p.x, p.y), 0.4, 1e-9)).toBe(true)
        expect(arcRatioAt(F, arc, F.cx - 10, F.cy - 10)).toBe(0)
        expect(arcRatioAt(F, arc, F.cx + 500, F.cy + 500)).toBe(1)
    })

    test("drawn through an uneven scale, Ratio is the nearest point of the line as drawn", () => {
        // x doubled: the 45° middle is drawn along (2, 1) from the centre.
        const arc = { start: 0, sweep: 90, ratio: 0 }
        const draw = (p: { x: number; y: number }) => ({ x: F.cx + 2 * (p.x - F.cx), y: p.y })
        const c = draw({ x: F.cx, y: F.cy }), mid = draw(ellipsePoint(F, 45))
        const vx = mid.x - c.x, vy = mid.y - c.y
        // A point straight across the drawn line from its 0.3 point.
        const len = Math.hypot(vx, vy)
        const p = { x: c.x + vx * 0.3 - vy / len * 25, y: c.y + vy * 0.3 + vx / len * 25 }
        expect(near(arcRatioAt(F, arc, p.x, p.y, draw), 0.3, 1e-9)).toBe(true)
        // The same point read in the stored space lands elsewhere on the line.
        const stored = { x: F.cx + (p.x - F.cx) / 2, y: p.y }
        expect(Math.abs(arcRatioAt(F, arc, stored.x, stored.y) - 0.3)).toBeGreaterThan(0.05)
    })
})
