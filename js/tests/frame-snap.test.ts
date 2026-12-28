// frame-snap engine: lines, nearest-wins, tolerance, equal spacing, whole
// units, no drift.

import { describe, test, expect } from "./framework"
import { snapTargets, snapMove, snapPoint, BreakAway } from "../src/frame-snap"
import type { Box, SnapOptions } from "../src/frame-snap"

const FRAME: Box = { minX: 0, minY: 0, maxX: 512, maxY: 512 }
const box = (x: number, y: number, w: number, h: number): Box => ({ minX: x, minY: y, maxX: x + w, maxY: y + h })
const ON: SnapOptions = { tolerance: 6, objects: true, pixel: true }
const empty = () => snapTargets(FRAME, [], new Set())

describe("frame-snap - lines", () => {
    test("a box near the Frame centre snaps to it on both axes, with guides", () => {
        const r = snapMove(box(152.6, 147.2, 200, 220), empty(), ON)
        expect(152.6 + r.dx).toBeCloseTo(156, 6)
        expect(147.2 + r.dy).toBeCloseTo(146, 6)
        expect(r.guides.some(g => g.axis === "x" && g.value === 256)).toBe(true)
        expect(r.guides.some(g => g.axis === "y" && g.value === 256)).toBe(true)
    })

    test("distances only to the member snapped to, measured across", () => {
        const t = snapTargets(FRAME, [{ id: "a", box: box(100, 100, 50, 50) }, { id: "far", box: box(400, 400, 20, 20) }], new Set())
        // Left edge on a's left edge, 150 below it.
        const r = snapMove(box(101.5, 300, 40, 40), t, ON)
        expect(r.gaps).toHaveLength(1)
        expect(r.gaps[0].axis).toBe("y")
        expect(r.gaps[0].to - r.gaps[0].from).toBe(150)
        expect(snapMove(box(101.5, 300, 40, 40), t, { ...ON, distances: false }).gaps).toHaveLength(0)
    })

    test("the Frame's own lines give guides but no distances", () => {
        const r = snapMove(box(152.6, 147.2, 200, 220), empty(), ON)
        expect(r.guides.length).toBeGreaterThan(0)
        expect(r.gaps).toHaveLength(0)
    })

    test("Snap to Frame off: no Frame lines", () => {
        const t = snapTargets(FRAME, [], new Set(), false)
        const r = snapMove(box(152.6, 147.2, 200, 220), t, ON)
        expect(152.6 + r.dx).toBe(153)
        expect(r.guides).toHaveLength(0)
    })

    test("edges snap to another member's edges and centre", () => {
        const t = snapTargets(FRAME, [{ id: "a", box: box(100, 100, 50, 50) }], new Set())
        const left = snapMove(box(153, 300, 40, 40), t, ON)
        expect(153 + left.dx).toBe(150)
        const centre = snapMove(box(103.5, 300, 40, 40), t, ON)
        expect(103.5 + 20 + centre.dx).toBe(125)
        expect(centre.guides.find(g => g.axis === "x")!.from).toBe(100)
    })

    test("the nearest line wins", () => {
        const t = snapTargets(FRAME, [{ id: "a", box: box(90, 0, 10, 10) }, { id: "b", box: box(103, 400, 10, 10) }], new Set())
        const r = snapMove(box(101.2, 200, 20, 20), t, ON)
        expect(101.2 + r.dx).toBeCloseTo(100, 9)
    })

    test("outside tolerance: no object snap, whole units only", () => {
        const r = snapMove(box(100.4, 40.6, 30, 30), empty(), ON)
        expect(100.4 + r.dx).toBe(100)
        expect(40.6 + r.dy).toBe(41)
        expect(r.guides).toHaveLength(0)
    })

    test("tolerance is the caller's: 6 screen px at zoom 4 is 1.5 units", () => {
        // Centre 254.2: 1.8 from the Frame centre.
        expect(snapMove(box(249.2, 10, 10, 10), empty(), ON).dx).toBeCloseTo(1.8, 6)
        expect(snapMove(box(249.2, 10, 10, 10), empty(), { ...ON, tolerance: 6 / 4 }).dx).toBeCloseTo(-0.2, 6)
    })

    test("objects off (Ctrl): only whole units", () => {
        const r = snapMove(box(152.6, 147.2, 200, 220), empty(), { ...ON, objects: false })
        expect(152.6 + r.dx).toBe(153)
        expect(r.guides).toHaveLength(0)
    })

    test("excluded ids give no lines", () => {
        const t = snapTargets(FRAME, [{ id: "me", box: box(100, 100, 50, 50) }], new Set(["me"]))
        expect(snapMove(box(102, 300, 50, 50), t, { ...ON, pixel: false }).dx).toBe(0)
    })

    test("no drift: snapping the raw position every move lands the same", () => {
        const t = empty()
        const base = box(140, 140, 232, 232)
        let last = 0
        for (let i = 0; i < 100; i++) {
            const raw = 0.03 * i
            const r = snapMove(box(140 + raw, 140, 232, 232), t, ON)
            last = 140 + raw + r.dx
        }
        expect(last).toBeCloseTo(140, 9)
        expect(base.minX).toBe(140)
    })
})

describe("frame-snap - equal spacing", () => {
    const row = [{ id: "a", box: box(0, 100, 50, 50) }, { id: "b", box: box(80, 100, 50, 50) }]

    test("continues a neighbouring pair's gap, marks both gaps equal", () => {
        const t = snapTargets({ minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 }, row, new Set())
        const r = snapMove(box(163, 110, 50, 30), t, { ...ON, pixel: false })
        expect(163 + r.dx).toBe(160)
        const eq = r.gaps.filter(g => g.equal)
        expect(eq.map(g => g.to - g.from)).toEqual([30, 30])
    })

    test("centres between two neighbours", () => {
        const t = snapTargets({ minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 }, [{ id: "a", box: box(0, 0, 40, 40) }, { id: "b", box: box(200, 0, 40, 40) }], new Set())
        const r = snapMove(box(102, 5, 30, 30), t, { ...ON, pixel: false })
        expect(102 + r.dx).toBe(105)
        expect(r.gaps.filter(g => g.equal).map(g => g.to - g.from)).toEqual([65, 65])
    })

    test("boxes not overlapping on the other axis are not neighbours", () => {
        const t = snapTargets({ minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 }, row, new Set())
        const r = snapMove(box(163, 400, 50, 30), t, { ...ON, pixel: false })
        expect(r.gaps.filter(g => g.equal)).toHaveLength(0)
    })
})

describe("frame-snap - break-away", () => {
    // A 100-wide box whose centre moves right past the Frame centre (256) by
    // 0.5 per step; its edges stay clear of every line.
    const run = (steps: number) => {
        const t = empty()
        const brk = new BreakAway()
        const out: number[] = []
        for (let i = 0; i <= steps; i++) {
            const raw = 240 + i * 0.5
            const o = () => ({ ...ON, pixel: false, ignore: brk.ignore() })
            let r = snapMove(box(raw - 50, 10, 100, 100), t, o())
            if (brk.update(r.lines, 6, { x: raw, y: 0 })) r = snapMove(box(raw - 50, 10, 100, 100), t, o())
            out.push(raw + r.dx)
        }
        return out
    }

    test("catches at the full tolerance on the way in", () => {
        const c = run(40)
        expect(c[19]).toBeCloseTo(249.5, 9)
        expect(c[20]).toBe(256)
    })

    test("lets go a third of the tolerance past the line, not the full one", () => {
        const c = run(40)
        // 256 + 2 = 258 still held; 258.5 free.
        expect(c[36]).toBe(256)
        expect(c[37]).toBeCloseTo(258.5, 9)
        expect(c[40]).toBeCloseTo(260, 9)
    })

    test("a line that let go stays off until a full tolerance on", () => {
        const t = empty()
        const brk = new BreakAway()
        const at = (raw: number) => {
            const o = () => ({ ...ON, pixel: false, ignore: brk.ignore() })
            let r = snapMove(box(raw - 50, 10, 100, 100), t, o())
            if (brk.update(r.lines, 6, { x: raw, y: 0 })) r = snapMove(box(raw - 50, 10, 100, 100), t, o())
            return raw + r.dx
        }
        at(251); at(256); at(258.5)
        // Back toward it: not caught again at once.
        expect(at(257)).toBeCloseTo(257, 9)
        // 6 past the let-go point: caught again.
        expect(at(252)).toBe(256)
    })
})

describe("frame-snap - points", () => {
    test("a point snaps per axis to lines, else whole units", () => {
        const t = snapTargets(FRAME, [{ id: "a", box: box(100, 100, 50, 50) }], new Set())
        const p = snapPoint(148, 300.4, t, ON)
        expect(p.x).toBe(150)
        expect(p.y).toBe(300)
        expect(p.guides.some(g => g.axis === "x" && g.value === 150)).toBe(true)
    })

    test("axes limit the snap (an edge handle moves one axis)", () => {
        const p = snapPoint(254, 254, empty(), ON, { x: true, y: false })
        expect(p.x).toBe(256)
        expect(p.y).toBe(254)
    })
})
