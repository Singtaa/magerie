// The points lasso's loop rule (node-graph/frame/pointsLassoGeometry.ts): which
// points a drawn loop holds, by the even-odd rule over the loop closed back
// to its start. The board is frame-points-lasso.test.tsx.

import { describe, test, expect } from "./framework"
import { pointsInLoop } from "../src/node-graph"
import type { VectorAnchor } from "../src/graph-model"

const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const P = (x: number, y: number) => ({ x, y })

describe("points lasso - the loop rule", () => {
    test("the points inside a loop, the rest left out", () => {
        const pts = [A(10, 10), A(50, 10), A(30, 40), A(90, 90)]
        expect(pointsInLoop(pts, [P(0, 0), P(60, 0), P(60, 50), P(0, 50)])).toEqual([0, 1, 2])
    })

    test("a concave loop leaves out the point in its notch", () => {
        // A U: two arms, the notch between them open at the top.
        const u = [P(0, 0), P(20, 0), P(20, 60), P(60, 60), P(60, 0), P(80, 0), P(80, 80), P(0, 80)]
        expect(pointsInLoop([A(10, 10), A(40, 20), A(70, 10), A(40, 70)], u)).toEqual([0, 2, 3])
    })

    test("held out: a loop that crosses itself holds each lobe, not the twist", () => {
        // A figure eight: two triangles meeting at (50, 50).
        const eight = [P(0, 0), P(100, 100), P(100, 0), P(0, 100)]
        expect(pointsInLoop([A(20, 50), A(80, 50), A(50, 20)], eight)).toEqual([0, 1])
    })

    test("held out: under three points there is no loop", () => {
        expect(pointsInLoop([A(5, 5)], [P(0, 0), P(10, 10)])).toEqual([])
        expect(pointsInLoop([A(5, 5)], [])).toEqual([])
    })
})
