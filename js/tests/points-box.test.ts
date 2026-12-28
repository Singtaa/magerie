// The points box's geometry (node-graph/frame/pointsBoxGeometry.ts): its box, and a box
// gesture applied to the selected points. The board is
// frame-points-box.test.tsx.

import { describe, test, expect } from "./framework"
import { pointsBoxRect, transformPoints } from "../src/node-graph"
import type { VectorAnchor } from "../src/graph-model"
import type { Affine } from "../src/pipeline-core"

const A = (x: number, y: number, h: Partial<VectorAnchor> = {}): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0, ...h })
const D = [A(200, 150, { outDx: 10, outDy: 0 }), A(250, 200), A(200, 250), A(150, 200)]

describe("points box - the box", () => {
    test("the points' box, handles left out", () => {
        expect(pointsBoxRect(D, [0, 1])).toEqual({ minX: 200, minY: 150, maxX: 250, maxY: 200 })
    })

    test("held out: one point, or points on one line, give no box", () => {
        expect(pointsBoxRect(D, [0])).toBe(null)
        expect(pointsBoxRect(D, [1, 3])).toBe(null)
        expect(pointsBoxRect(D, [])).toBe(null)
    })
})

describe("points box - a gesture moves the selected points", () => {
    test("a scale about a corner moves the points and scales their handles; the rest stay", () => {
        // x2 about (200, 200).
        const m: Affine = [2, 0, 0, 2, -200, -200]
        const r = transformPoints(D, [0, 1], m)
        expect(r[0]).toEqual(A(200, 100, { outDx: 20, outDy: 0 }))
        expect(r[1]).toEqual(A(300, 200))
        expect(r[2]).toBe(D[2])
        expect(r[3]).toBe(D[3])
    })

    test("a quarter turn turns the handles with the points", () => {
        // 90 degrees clockwise on screen about (225, 175).
        const m: Affine = [0, 1, -1, 0, 400, -50]
        const r = transformPoints(D, [0], m)
        expect([r[0].x, r[0].y, r[0].outDx, r[0].outDy].map(v => Math.round(v * 1e9) / 1e9)).toEqual([250, 150, 0, 10])
    })
})
