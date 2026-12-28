// Arc keys (docs/frame-arc-design.md, phase 2): an `arc` key channel holds
// Start, Sweep and Ratio, lerped value by value, and the pose makes the
// anchors again from them (vector/arc.ts posedAnchors), so a Sweep key from
// 60° to 300° runs round the circle, not along the chord between its ends.
// The board, the fields and the Lottie export are in frame-arc-keys.test.tsx.

import { describe, test, expect } from "./framework"
import { arcAnchors, ellipseAnchors, FULL_ELLIPSE_ARC, posedAnchors, flattenVectorPath } from "../src/vector"
import { resolveMemberTracks } from "../src/pipeline-core"
import type { MemberKeyTracks } from "../src/node-types"
import type { EllipseArc, VectorPath } from "../src/graph-model"

const C = { cx: 100, cy: 100, rx: 50, ry: 50 }
const STYLE = { fill: "none", stroke: "#fff", strokeWidth: 2 } as const
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps
const LINEAR = { kind: "linear" } as const

/** A drawn circle with an arc, as the O tool and the fields leave it. */
function circle(arc: EllipseArc = FULL_ELLIPSE_ARC): VectorPath {
    const made = arcAnchors(C, arc)
    return { id: "e", anchors: made.anchors, closed: made.closed, style: { ...STYLE }, arc }
}

function sweepKeys(a: EllipseArc, b: EllipseArc): MemberKeyTracks {
    return { arc: [{ t: 0, v: a, ease: LINEAR }, { t: 1, v: b }] }
}

describe("arc keys - the channel", () => {
    test("Sweep keyed 60 to 300 is 180 half way", () => {
        const r = resolveMemberTracks(sweepKeys({ start: 0, sweep: 60, ratio: 1 }, { start: 0, sweep: 300, ratio: 1 }), 0.5, undefined)
        expect(r.arc).toEqual({ start: 0, sweep: 180, ratio: 1 })
    })

    test("each value lerps on its own: Start, Sweep and Ratio together", () => {
        const r = resolveMemberTracks(sweepKeys({ start: 0, sweep: 90, ratio: 0 }, { start: 90, sweep: 270, ratio: 0.5 }), 0.5, undefined)
        expect(r.arc).toEqual({ start: 45, sweep: 180, ratio: 0.25 })
    })

    test("no arc keys, no arc in the pose", () => {
        const r = resolveMemberTracks({ opacity: [{ t: 0, v: 1 }] }, 0.5, undefined)
        expect(r.arc).toBe(undefined)
    })
})

describe("arc keys - the pose follows the circle", () => {
    test("half way from 60 to 300 the end is on the circle at 180, not on the chord", () => {
        const p = circle({ start: 0, sweep: 60, ratio: 1 })
        const r = resolveMemberTracks(sweepKeys(p.arc!, { start: 0, sweep: 300, ratio: 1 }), 0.5, undefined)
        const { anchors, closed } = posedAnchors(p, r)
        expect(closed).toBe(false)
        const end = anchors[anchors.length - 1]
        // The chord's midpoint, a lerp of the two ends, would be (125, 100).
        expect(near(end.x, 50) && near(end.y, 100)).toBe(true)
        const pts = flattenVectorPath({ id: "m", anchors, closed, style: { ...STYLE } }, 16)
        const worst = Math.max(...pts.map(q => Math.abs(Math.hypot(q.x - 100, q.y - 100) - 50)))
        expect(worst).toBeLessThan(50 * 1e-4)
    })

    test("a key can change the kind: a pie to a ring half way is a ring", () => {
        const p = circle({ start: 0, sweep: 90, ratio: 0 })
        const r = resolveMemberTracks(sweepKeys(p.arc!, { start: 0, sweep: 90, ratio: 0.5 }), 0.5, undefined)
        const { anchors, closed } = posedAnchors(p, r)
        expect(closed).toBe(true)
        expect(anchors).toHaveLength(10)
        // The inner run at a quarter of the radius.
        expect(near(Math.hypot(anchors[5].x - 100, anchors[5].y - 100), 12.5)).toBe(true)
    })

    test("the ellipse comes from the base anchors: a resized circle keys at its new size", () => {
        const p = circle({ start: 0, sweep: 60, ratio: 1 })
        const wide = { ...p, anchors: p.anchors.map(a => ({ ...a, x: 100 + (a.x - 100) * 2, inDx: a.inDx * 2, outDx: a.outDx * 2 })) }
        const { anchors } = posedAnchors(wide, { arc: { start: 0, sweep: 180, ratio: 1 } })
        const end = anchors[anchors.length - 1]
        expect(near(end.x, 0) && near(end.y, 100)).toBe(true)
    })

    test("held out: no arc key is the morph as before", () => {
        const plain: VectorPath = { id: "p", anchors: ellipseAnchors(0, 0, 10, 10), closed: true, style: { ...STYLE } }
        const d = plain.anchors.map(() => ({ x: 1, y: 0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }))
        const { anchors, closed } = posedAnchors(plain, { anchors: d })
        expect(closed).toBe(true)
        expect(near(anchors[0].x, plain.anchors[0].x + 1)).toBe(true)
    })

    test("held out: an arc key on anchors that miss the arc draws the base", () => {
        const p = circle({ start: 0, sweep: 60, ratio: 1 })
        const edited = { ...p, anchors: p.anchors.map((a, i) => (i === 2 ? { ...a, x: a.x + 7 } : a)) }
        const { anchors } = posedAnchors(edited, { arc: { start: 0, sweep: 300, ratio: 1 } })
        expect(anchors).toEqual(edited.anchors)
    })
})
