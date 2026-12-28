// frame-snap align and distribute (Frame smart alignment): pure
// Frame-space deltas. Figma's rules: one member aligns to its parent's box,
// several to their joint box; distribute keeps the outer two and evens the
// gaps between the rest.

import { describe, test, expect } from "./framework"
import { alignDeltas, distributeDeltas } from "../src/frame-snap"
import type { Box, IdBox, MemberDelta } from "../src/frame-snap"

const box = (id: string, x: number, y: number, w: number, h: number): IdBox => ({ id, box: { minX: x, minY: y, maxX: x + w, maxY: y + h } })
const FRAME: Box = { minX: 0, minY: 0, maxX: 512, maxY: 512 }
const moved = (boxes: IdBox[], deltas: MemberDelta[]) => boxes.map(({ id, box: b }) => {
    const d = deltas.find(m => m.id === id) ?? { dx: 0, dy: 0 }
    return { id, minX: b.minX + d.dx, minY: b.minY + d.dy, maxX: b.maxX + d.dx, maxY: b.maxY + d.dy }
})

// Three shapes, none aligned: a 40x20 at (10,100), a 60x60 at (200,30), a 20x80 at (300,250).
const THREE = [box("a", 10, 100, 40, 20), box("b", 200, 30, 60, 60), box("c", 300, 250, 20, 80)]

describe("frame-snap align: several members, to their joint box", () => {
    test("left: every left edge at the leftmost", () => {
        expect(moved(THREE, alignDeltas(THREE, "left")).map(b => b.minX)).toEqual([10, 10, 10])
    })
    test("right: every right edge at the rightmost", () => {
        expect(moved(THREE, alignDeltas(THREE, "right")).map(b => b.maxX)).toEqual([320, 320, 320])
    })
    test("hcenter: every centre at the joint box's centre", () => {
        expect(moved(THREE, alignDeltas(THREE, "hcenter")).map(b => (b.minX + b.maxX) / 2)).toEqual([165, 165, 165])
    })
    test("top / bottom / vcenter", () => {
        expect(moved(THREE, alignDeltas(THREE, "top")).map(b => b.minY)).toEqual([30, 30, 30])
        expect(moved(THREE, alignDeltas(THREE, "bottom")).map(b => b.maxY)).toEqual([330, 330, 330])
        expect(moved(THREE, alignDeltas(THREE, "vcenter")).map(b => (b.minY + b.maxY) / 2)).toEqual([180, 180, 180])
    })
    test("a horizontal align moves only x, a vertical one only y", () => {
        for (const d of alignDeltas(THREE, "hcenter")) expect(d.dy).toBe(0)
        for (const d of alignDeltas(THREE, "vcenter")) expect(d.dx).toBe(0)
    })
    test("a member already in place gets no delta", () => {
        expect(alignDeltas(THREE, "left").map(d => d.id)).toEqual(["b", "c"])
    })
})

describe("frame-snap align: one member, to its container", () => {
    test("one member centres in the Frame", () => {
        const one = [box("a", 10, 100, 40, 20)]
        const deltas = alignDeltas(one, "hcenter", FRAME)
        expect(deltas).toEqual([{ id: "a", dx: 226, dy: 0 }])
        expect(moved(one, alignDeltas(one, "vcenter", FRAME))[0].minY).toBe(246)
    })
    test("one member right and bottom to a group's box", () => {
        const group: Box = { minX: 100, minY: 100, maxX: 300, maxY: 200 }
        const one = [box("a", 120, 120, 40, 20)]
        expect(moved(one, alignDeltas(one, "right", group))[0].maxX).toBe(300)
        expect(moved(one, alignDeltas(one, "bottom", group))[0].maxY).toBe(200)
    })
    test("one member with no container, or none at all: nothing", () => {
        expect(alignDeltas([box("a", 1, 2, 3, 4)], "left")).toEqual([])
        expect(alignDeltas([], "left", FRAME)).toEqual([])
    })
})

describe("frame-snap distribute", () => {
    test("horizontal: equal gaps, the outer two stay", () => {
        // a 0..20, b 30..70 (40 wide), c 200..220: span 220, sizes 80, gap 70.
        const boxes = [box("a", 0, 0, 20, 10), box("b", 30, 50, 40, 10), box("c", 200, 5, 20, 10)]
        const out = moved(boxes, distributeDeltas(boxes, "horizontal"))
        expect(out.map(b => [b.minX, b.maxX])).toEqual([[0, 20], [90, 130], [200, 220]])
        expect(out.map(b => b.minY)).toEqual([0, 50, 5])
    })
    test("vertical, five members in any selection order", () => {
        const boxes = [box("e", 0, 400, 10, 20), box("b", 0, 30, 10, 20), box("a", 0, 0, 10, 20), box("d", 0, 390, 10, 20), box("c", 0, 100, 10, 20)]
        const out = moved(boxes, distributeDeltas(boxes, "vertical"))
        const ys = out.sort((p, q) => p.minY - q.minY).map(b => [b.id, b.minY])
        expect(ys).toEqual([["a", 0], ["b", 100], ["c", 200], ["d", 300], ["e", 400]])
    })
    test("only the middle members move", () => {
        const boxes = [box("a", 0, 0, 20, 10), box("b", 30, 0, 40, 10), box("c", 200, 0, 20, 10)]
        expect(distributeDeltas(boxes, "horizontal").map(d => d.id)).toEqual(["b"])
    })
    test("already even: nothing", () => {
        const boxes = [box("a", 0, 0, 10, 10), box("b", 20, 0, 10, 10), box("c", 40, 0, 10, 10)]
        expect(distributeDeltas(boxes, "horizontal")).toEqual([])
    })
    test("fewer than 3: nothing", () => {
        expect(distributeDeltas([box("a", 0, 0, 10, 10), box("b", 50, 0, 10, 10)], "horizontal")).toEqual([])
    })
})
