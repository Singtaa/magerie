// Ruler guides on a Frame: the stored list (Frame-local, VectorFrameParams
// .guides) and the snap lines it gives. A guide is the Frame's own line, so
// members snap to it under the Frame's toggle; it draws a feedback line across
// the Frame, no distance pill, and never joins equal spacing.

import { describe, test, expect } from "./framework"
import { snapTargets, snapMove, snapPoint, withGuideLines } from "../src/frame-snap"
import type { Box, SnapOptions } from "../src/frame-snap"
import { readFrameGuides, addFrameGuide, moveFrameGuide, removeFrameGuide } from "../src/node-graph/frame/frameGuides"

const FRAME: Box = { minX: 0, minY: 0, maxX: 512, maxY: 400 }
const box = (x: number, y: number, w: number, h: number): Box => ({ minX: x, minY: y, maxX: x + w, maxY: y + h })
const ON: SnapOptions = { tolerance: 6, objects: true, pixel: false }
const GUIDES = [{ id: "gx", axis: "x" as const, at: 100 }, { id: "gy", axis: "y" as const, at: 200 }]
const targets = () => withGuideLines(snapTargets(FRAME, [], new Set(), false), GUIDES)

describe("frame guides - snapping", () => {
    test("a box near a vertical guide snaps its edge onto it, and the line spans the Frame", () => {
        const r = snapMove(box(103, 300, 40, 40), targets(), ON)
        expect(103 + r.dx).toBe(100)
        const g = r.guides.find(q => q.axis === "x")!
        expect([g.value, g.from, g.to]).toEqual([100, 0, 400])
        expect(r.gaps).toHaveLength(0)
    })

    test("a resize handle snaps to a horizontal guide", () => {
        const p = snapPoint(300, 197, targets(), ON)
        expect(p.y).toBe(200)
    })

    test("with snapping held off (Ctrl), a guide is ignored", () => {
        const r = snapMove(box(103, 300, 40, 40), targets(), { ...ON, objects: false })
        expect(r.dx).toBe(0)
    })

    test("a guide is a line, not a box: it never joins equal spacing", () => {
        const t = withGuideLines(snapTargets(FRAME, [{ id: "a", box: box(10, 10, 20, 20) }], new Set(), false), GUIDES)
        expect(t.boxes.map(b => b.id)).toEqual(["a"])
        expect(t.xs.map(l => l.value)).toEqual([10, 20, 30, 100])
    })

    test("no guides leaves the targets as they were", () => {
        const t = snapTargets(FRAME, [], new Set())
        expect(withGuideLines(t, [])).toBe(t)
    })
})

describe("frame guides - the stored list", () => {
    test("reading drops what isn't a guide", () => {
        const params = { guides: [GUIDES[0], { id: "bad", axis: "z", at: 5 }, { id: "nan", axis: "y", at: Number.NaN }, GUIDES[1], null] }
        expect(readFrameGuides(params)).toEqual(GUIDES)
        expect(readFrameGuides({})).toEqual([])
    })

    test("add, move and remove return new params and leave the rest", () => {
        const base: Record<string, unknown> = { width: 512, height: 400, clipContents: true }
        const added = addFrameGuide(base, { id: "g1", axis: "x", at: 64 })
        expect(added).toEqual({ ...base, guides: [{ id: "g1", axis: "x", at: 64 }] })
        const moved = moveFrameGuide(added, "g1", 80)
        expect(readFrameGuides(moved)).toEqual([{ id: "g1", axis: "x", at: 80 }])
        expect(readFrameGuides(added)[0].at).toBe(64)
        const removed = removeFrameGuide(moved, "g1")
        expect(removed).toEqual(base)
    })
})
