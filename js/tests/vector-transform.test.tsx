// Frame States P0 (#536): the vector transform utility.
//
// transformAnchors/transformPath are THE mutation seam for anchor geometry:
// points go through the full TRS (pivot + rotate + scale + translate), handle
// deltas through the linear part only (R.S - handles are direction vectors,
// pivot/translate must never touch them). These pins guard the math before
// Frame States starts tweening on top of it.

import { describe, test, expect } from "./framework"
import {
    translateAnchors,
    transformAnchors,
    transformPath,
} from "../src/vector"
import type { PathTransform } from "../src/vector"
import type { VectorAnchor, VectorPath } from "../src/graph-model"

function anchor(x: number, y: number, partial: Partial<VectorAnchor> = {}): VectorAnchor {
    return { x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0, ...partial }
}

function makePath(anchors: VectorAnchor[]): VectorPath {
    return {
        id: "p1",
        anchors,
        closed: false,
        style: { fill: "none", stroke: "#ffffff", strokeWidth: 2 },
        frameId: "frame-1",
        parentId: "group-1",
        order: 3,
    }
}

const IDENTITY: PathTransform = {
    pivot: { x: 0, y: 0 },
    translate: { x: 0, y: 0 },
    scale: { x: 1, y: 1 },
    rotation: 0,
}

function near(actual: number, expected: number, eps = 1e-9) {
    expect(Math.abs(actual - expected) < eps).toBe(true)
}

describe("vector transform: translate", () => {
    test("translateAnchors shifts points, leaves handle deltas untouched", () => {
        const src = [anchor(10, 20, { inDx: -3, inDy: 1, outDx: 4, outDy: -2, corner: true })]
        const out = translateAnchors(src, 5, -7)
        expect(out[0].x).toBe(15)
        expect(out[0].y).toBe(13)
        expect(out[0].inDx).toBe(-3)
        expect(out[0].inDy).toBe(1)
        expect(out[0].outDx).toBe(4)
        expect(out[0].outDy).toBe(-2)
        expect(out[0].corner).toBe(true)
    })

    test("translateAnchors returns fresh objects and does not mutate the source", () => {
        const src = [anchor(1, 2)]
        const out = translateAnchors(src, 3, 3)
        expect(out === src).toBe(false)
        expect(out[0] === src[0]).toBe(false)
        expect(src[0].x).toBe(1)
        expect(src[0].y).toBe(2)
    })

})

describe("vector transform: TRS", () => {
    test("identity transform is a no-op on coordinates", () => {
        const src = [anchor(7, -3, { inDx: 1, inDy: 2, outDx: -1, outDy: -2 })]
        const out = transformAnchors(src, IDENTITY)
        expect(out[0].x).toBe(7)
        expect(out[0].y).toBe(-3)
        expect(out[0].inDx).toBe(1)
        expect(out[0].outDy).toBe(-2)
    })

    test("pure-translation TRS matches translateAnchors exactly (no trig drift)", () => {
        const src = [anchor(0.1, 0.2, { outDx: 0.3, outDy: 0.7 })]
        const viaTrs = transformAnchors(src, { ...IDENTITY, translate: { x: 1.1, y: 2.2 } })
        const viaTranslate = translateAnchors(src, 1.1, 2.2)
        expect(viaTrs[0].x).toBe(viaTranslate[0].x)
        expect(viaTrs[0].y).toBe(viaTranslate[0].y)
        expect(viaTrs[0].outDx).toBe(0.3)
        expect(viaTrs[0].outDy).toBe(0.7)
    })

    test("rotation 90deg about a pivot maps the point around the pivot", () => {
        // point (10, 0) about pivot (0, 0) by +90deg -> (0, 10)
        const out = transformAnchors([anchor(10, 0)], { ...IDENTITY, rotation: Math.PI / 2 })
        near(out[0].x, 0)
        near(out[0].y, 10)
    })

    test("rotation rotates handle deltas but never translates them", () => {
        // Handle (1, 0) under +90deg becomes (0, 1) regardless of pivot/translate.
        const out = transformAnchors(
            [anchor(100, 100, { outDx: 1, outDy: 0 })],
            { pivot: { x: 50, y: 50 }, translate: { x: 500, y: 500 }, scale: { x: 1, y: 1 }, rotation: Math.PI / 2 },
        )
        near(out[0].outDx, 0)
        near(out[0].outDy, 1)
        // Zero handle stays exactly zero (straight segments stay straight).
        near(out[0].inDx, 0)
        near(out[0].inDy, 0)
    })

    test("non-uniform scale about a pivot: points scale from the pivot, handles scale linearly", () => {
        const out = transformAnchors(
            [anchor(12, 7, { inDx: 2, inDy: 3 })],
            { pivot: { x: 10, y: 5 }, translate: { x: 0, y: 0 }, scale: { x: 2, y: 3 }, rotation: 0 },
        )
        // point: pivot + (delta * scale) = (10 + 2*2, 5 + 2*3)
        near(out[0].x, 14)
        near(out[0].y, 11)
        // handle: pure linear scale, no pivot contribution
        near(out[0].inDx, 4)
        near(out[0].inDy, 9)
    })

    test("scale-then-rotate composition matches the lasso convention (M = T.Tp.R.S.T-p)", () => {
        // point (2, 0) about origin: scale (2,1) -> (4, 0); rotate 90deg -> (0, 4);
        // translate (1, 1) -> (1, 5)
        const out = transformAnchors([anchor(2, 0, { outDx: 1, outDy: 0 })], {
            pivot: { x: 0, y: 0 },
            translate: { x: 1, y: 1 },
            scale: { x: 2, y: 1 },
            rotation: Math.PI / 2,
        })
        near(out[0].x, 1)
        near(out[0].y, 5)
        // handle (1, 0): scale -> (2, 0); rotate -> (0, 2); NO translate
        near(out[0].outDx, 0)
        near(out[0].outDy, 2)
    })

    test("transformPath keeps id/style/membership", () => {
        const p = makePath([anchor(1, 1)])
        const out = transformPath(p, { ...IDENTITY, rotation: Math.PI })
        expect(out.id).toBe("p1")
        expect(out.frameId).toBe("frame-1")
        expect(out.closed).toBe(false)
        near(out.anchors[0].x, -1)
        near(out.anchors[0].y, -1)
    })
})
