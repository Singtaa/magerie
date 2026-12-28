// frame-snap Tidy up and smart-selection spacing: pure Frame-space deltas.
// Tidy up (Figma's Ctrl+Alt+T): a messy row, column or grid becomes even,
// gaps at the mean of the old ones (rounded), the joint box's top-left kept,
// each shape centred in its cell. Spacing: 3+ evenly spaced shapes form a
// layout whose gaps change together, and whose shapes swap places.

import { describe, test, expect } from "./framework"
import { tidyDeltas, evenSpacing, respaceDeltas, swapDeltas } from "../src/frame-snap"
import type { IdBox, MemberDelta } from "../src/frame-snap"

const box = (id: string, x: number, y: number, w: number, h: number): IdBox => ({ id, box: { minX: x, minY: y, maxX: x + w, maxY: y + h } })
const moved = (boxes: IdBox[], deltas: MemberDelta[]) => boxes.map(({ id, box: b }) => {
    const d = deltas.find(m => m.id === id) ?? { dx: 0, dy: 0 }
    return { id, x: b.minX + d.dx, y: b.minY + d.dy }
})

describe("frame-snap tidyDeltas", () => {
    test("a messy row: mean gap, top kept, centred on one line", () => {
        // Gaps 17 and 13 (mean 15); tops at 0, 4, -3.
        const row = [box("a", 0, 0, 20, 20), box("b", 37, 4, 20, 20), box("c", 70, -3, 20, 20)]
        expect(moved(row, tidyDeltas(row))).toEqual([
            { id: "a", x: 0, y: -3 }, { id: "b", x: 35, y: -3 }, { id: "c", x: 70, y: -3 },
        ])
    })

    test("a messy column: mean gap, left kept, centred on one line", () => {
        const col = [box("a", 2, 0, 30, 10), box("b", -1, 22, 30, 10), box("c", 0, 40, 30, 10)]
        // Gaps 12 and 8 (mean 10).
        expect(moved(col, tidyDeltas(col))).toEqual([
            { id: "a", x: -1, y: 0 }, { id: "b", x: -1, y: 20 }, { id: "c", x: -1, y: 40 },
        ])
    })

    test("a messy 2 x 2 grid: even rows and columns", () => {
        const grid = [box("a", 0, 0, 20, 20), box("b", 33, 2, 20, 20), box("c", 1, 31, 20, 20), box("d", 30, 29, 20, 20)]
        // Row gaps 13 and 9 (mean 11); between rows 29 - 22 = 7.
        expect(moved(grid, tidyDeltas(grid))).toEqual([
            { id: "a", x: 0, y: 0 }, { id: "b", x: 31, y: 0 }, { id: "c", x: 0, y: 27 }, { id: "d", x: 31, y: 27 },
        ])
    })

    test("mixed sizes centre in their cells", () => {
        const row = [box("a", 0, 0, 20, 40), box("b", 30, 0, 20, 10)]
        // Row height 40: the short one centres at y 15.
        expect(moved(row, tidyDeltas(row))).toEqual([{ id: "a", x: 0, y: 0 }, { id: "b", x: 30, y: 15 }])
    })

    test("the selection's order never matters", () => {
        const row = [box("c", 70, -3, 20, 20), box("a", 0, 0, 20, 20), box("b", 37, 4, 20, 20)]
        expect(moved(row, tidyDeltas(row)).map(b => b.x)).toEqual([70, 0, 35])
    })

    test("already tidy, or fewer than 2: no deltas", () => {
        expect(tidyDeltas([box("a", 0, 0, 20, 20), box("b", 30, 0, 20, 20), box("c", 60, 0, 20, 20)])).toEqual([])
        expect(tidyDeltas([box("a", 0, 0, 20, 20)])).toEqual([])
        expect(tidyDeltas([])).toEqual([])
    })

    test("overlapping shapes tidy to a zero gap, never negative", () => {
        const row = [box("a", 0, 0, 20, 20), box("b", 10, 0, 20, 20), box("c", 25, 0, 20, 20)]
        expect(moved(row, tidyDeltas(row)).map(b => b.x)).toEqual([0, 20, 40])
    })
})

describe("frame-snap evenSpacing", () => {
    test("a row with equal gaps: gapX, no gapY", () => {
        const l = evenSpacing([box("b", 30, 0, 20, 20), box("a", 0, 0, 20, 20), box("c", 60, 0, 20, 20)])
        expect(l?.gapX).toBe(10)
        expect(l?.gapY).toBe(null)
        expect(l?.rows.map(r => r.map(b => b.id))).toEqual([["a", "b", "c"]])
    })

    test("a column with equal gaps: gapY, no gapX", () => {
        const l = evenSpacing([box("a", 0, 0, 20, 20), box("b", 0, 25, 20, 20), box("c", 0, 50, 20, 20)])
        expect(l?.gapX).toBe(null)
        expect(l?.gapY).toBe(5)
    })

    test("a 2 x 3 grid with equal gaps", () => {
        const g = [0, 1].flatMap(r => [0, 1, 2].map(c => box(`${r}${c}`, c * 30, r * 28, 20, 20)))
        const l = evenSpacing(g)
        expect(l?.gapX).toBe(10)
        expect(l?.gapY).toBe(8)
        expect(l?.rows.map(r => r.map(b => b.id))).toEqual([["00", "01", "02"], ["10", "11", "12"]])
    })

    test("uneven gaps, fewer than 3, or a ragged grid: none", () => {
        expect(evenSpacing([box("a", 0, 0, 20, 20), box("b", 30, 0, 20, 20), box("c", 61, 0, 20, 20)])).toBe(null)
        expect(evenSpacing([box("a", 0, 0, 20, 20), box("b", 30, 0, 20, 20)])).toBe(null)
        expect(evenSpacing([box("a", 0, 0, 20, 20), box("b", 30, 0, 20, 20), box("c", 0, 30, 20, 20)])).toBe(null)
    })

    test("a gap within half a unit still counts as even (float drift)", () => {
        expect(evenSpacing([box("a", 0, 0, 20, 20), box("b", 30.2, 0, 20, 20), box("c", 60, 0, 20, 20)])).not.toBe(null)
    })
})

describe("frame-snap respaceDeltas", () => {
    test("a row: every gap becomes the new one, the first stays", () => {
        const row = [box("a", 0, 0, 20, 20), box("b", 30, 0, 20, 20), box("c", 60, 0, 20, 20)]
        const l = evenSpacing(row)!
        expect(moved(row, respaceDeltas(l, 25, null)).map(b => b.x)).toEqual([0, 45, 90])
    })

    test("a grid: both gaps at once", () => {
        const g = [0, 1].flatMap(r => [0, 1].map(c => box(`${r}${c}`, c * 30, r * 30, 20, 20)))
        const l = evenSpacing(g)!
        expect(moved(g, respaceDeltas(l, 0, 20))).toEqual([
            { id: "00", x: 0, y: 0 }, { id: "01", x: 20, y: 0 }, { id: "10", x: 0, y: 40 }, { id: "11", x: 20, y: 40 },
        ])
    })
})

describe("frame-snap swapDeltas", () => {
    const row = [box("a", 0, 0, 20, 20), box("b", 30, 4, 20, 20), box("c", 60, 0, 20, 20)]

    test("a row: dragged past the last, it takes that slot; the rest close up, each keeping its top", () => {
        const s = swapDeltas(evenSpacing(row)!, "a", 62, 1)
        expect(s.slot).toBe(2)
        expect(moved(row, s.deltas)).toEqual([{ id: "a", x: 60, y: 0 }, { id: "b", x: 0, y: 4 }, { id: "c", x: 30, y: 0 }])
    })

    test("a short drag keeps its slot: nothing moves", () => {
        const s = swapDeltas(evenSpacing(row)!, "b", 8, -3)
        expect(s.slot).toBe(1)
        expect(s.deltas).toEqual([])
    })

    test("mixed widths re-lay along the row at the same gap", () => {
        const r = [box("a", 0, 0, 40, 20), box("b", 50, 0, 20, 20), box("c", 80, 0, 20, 20)]
        const s = swapDeltas(evenSpacing(r)!, "c", -80, 0)
        expect(s.slot).toBe(0)
        expect(moved(r, s.deltas).map(b => b.x)).toEqual([30, 80, 0])
    })

    test("a column swaps along y", () => {
        const col = [box("a", 0, 0, 20, 20), box("b", 0, 25, 20, 20), box("c", 0, 50, 20, 20)]
        const s = swapDeltas(evenSpacing(col)!, "c", 0, -25)
        expect(s.slot).toBe(1)
        expect(moved(col, s.deltas).map(b => b.y)).toEqual([0, 50, 25])
    })

    test("a grid: reading order, each into the next slot's centre", () => {
        const g = [0, 1].flatMap(r => [0, 1].map(c => box(`${r}${c}`, c * 30, r * 30, 20, 20)))
        const s = swapDeltas(evenSpacing(g)!, "00", 30, 30)
        expect(s.slot).toBe(3)
        expect(moved(g, s.deltas)).toEqual([
            { id: "00", x: 30, y: 30 }, { id: "01", x: 0, y: 0 }, { id: "10", x: 30, y: 0 }, { id: "11", x: 0, y: 30 },
        ])
    })

    test("an id outside the layout: no slot, no deltas", () => {
        expect(swapDeltas(evenSpacing(row)!, "z", 10, 0)).toEqual({ slot: -1, deltas: [] })
    })
})
