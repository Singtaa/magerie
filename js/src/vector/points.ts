// Point edits on a path's anchor list: insert a point on a segment without
// changing the shape (a de Casteljau split), or remove one and join its
// neighbours. `editPoints` applies the same edit to every Shape key's morph
// delta (#636, morph.ts), so the keys keep the base's layout and an insert
// keeps every key's shape.
//
// An edit names a segment and a curve parameter, which an affine map keeps:
// the board finds the spot on the DRAWN outline (through a group chain) and
// the stored anchors take the same edit.

import type { VectorAnchor } from "../graph-model"
import type { Point, PointEdit, SegmentPoint } from "./types"
import { contourRanges } from "./pathData"
import { anchorDeltaFits, anchorDeltas, morphAnchors } from "./morph"
import { withMirroring } from "./mirror"

type Cubic = [Point, Point, Point, Point]

const lerp = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

/** The anchor a segment ends at; null when `seg` starts none (an open
 *  contour's last anchor, a one-point contour). */
export function segmentEnd(anchors: readonly VectorAnchor[], closed: boolean, seg: number): number | null {
    for (const [s, e] of contourRanges(anchors)) {
        if (seg < s || seg > e) continue
        if (seg < e) return seg + 1
        return closed && e > s ? s : null
    }
    return null
}

function cubicOf(a: VectorAnchor, b: VectorAnchor): Cubic {
    return [
        { x: a.x, y: a.y },
        { x: a.x + a.outDx, y: a.y + a.outDy },
        { x: b.x + b.inDx, y: b.y + b.inDy },
        { x: b.x, y: b.y },
    ]
}

function pointOn(c: Cubic, t: number): Point {
    const ab = lerp(c[0], c[1], t), bc = lerp(c[1], c[2], t), cd = lerp(c[2], c[3], t)
    return lerp(lerp(ab, bc, t), lerp(bc, cd, t), t)
}

/** True when a segment's two handles are both zero: it draws as a straight
 *  line, and a point on it gets no handles either. */
function segmentIsStraight(anchors: readonly VectorAnchor[], closed: boolean, seg: number): boolean {
    const j = segmentEnd(anchors, closed, seg)
    if (j === null) return false
    const a = anchors[seg], b = anchors[j]
    return a.outDx === 0 && a.outDy === 0 && b.inDx === 0 && b.inDy === 0
}

const COARSE_SAMPLES = 24
const REFINE_STEPS = 16

/** The point on the outline nearest (x, y); null for a path with no
 *  segment. Coarse samples per segment, then a halving search around the
 *  best. */
export function nearestOnOutline(anchors: readonly VectorAnchor[], closed: boolean, x: number, y: number): SegmentPoint | null {
    let best: SegmentPoint | null = null
    const d2 = (p: Point) => (p.x - x) * (p.x - x) + (p.y - y) * (p.y - y)
    for (let seg = 0; seg < anchors.length; seg++) {
        const j = segmentEnd(anchors, closed, seg)
        if (j === null) continue
        const c = cubicOf(anchors[seg], anchors[j])
        let t = 0
        let bd = Infinity
        for (let i = 0; i <= COARSE_SAMPLES; i++) {
            const d = d2(pointOn(c, i / COARSE_SAMPLES))
            if (d < bd) { bd = d; t = i / COARSE_SAMPLES }
        }
        let h = 1 / COARSE_SAMPLES
        for (let k = 0; k < REFINE_STEPS; k++) {
            h /= 2
            for (const u of [t - h, t + h]) {
                if (u < 0 || u > 1) continue
                const d = d2(pointOn(c, u))
                if (d < bd) { bd = d; t = u }
            }
        }
        if (!best || bd < best.dist * best.dist) {
            const p = pointOn(c, t)
            best = { seg, t, x: p.x, y: p.y, dist: Math.sqrt(bd) }
        }
    }
    return best
}

/** A point at `t` on the segment from `seg`, inserted after `seg`. A split
 *  keeps the curve: the new point takes de Casteljau's handles and its
 *  neighbours' facing handles shorten. `straight`: the point sits on the line
 *  with no handles (a corner), as the shape tools make them. */
export function insertPoint(anchors: readonly VectorAnchor[], closed: boolean, seg: number, t: number, straight: boolean): VectorAnchor[] | null {
    const j = segmentEnd(anchors, closed, seg)
    if (j === null) return null
    const a = anchors[seg], b = anchors[j]
    const c = cubicOf(a, b)
    const out = anchors.slice()
    let point: VectorAnchor
    if (straight) {
        const m = pointOn(c, t)
        point = { x: m.x, y: m.y, inDx: 0, inDy: 0, outDx: 0, outDy: 0, corner: true }
    } else {
        const ab = lerp(c[0], c[1], t), bc = lerp(c[1], c[2], t), cd = lerp(c[2], c[3], t)
        const abc = lerp(ab, bc, t), bcd = lerp(bc, cd, t), m = lerp(abc, bcd, t)
        out[seg] = { ...a, outDx: ab.x - a.x, outDy: ab.y - a.y }
        out[j] = { ...b, inDx: cd.x - b.x, inDy: cd.y - b.y }
        point = { x: m.x, y: m.y, inDx: abc.x - m.x, inDy: abc.y - m.y, outDx: bcd.x - m.x, outDy: bcd.y - m.y }
    }
    out.splice(seg + 1, 0, point)
    return out
}

/** Points `indices` removed, in one pass; their neighbours join with their
 *  own handles. A contour left with one point goes too. `keep`: the old
 *  index of each anchor left, in order (what a morph delta keeps). Null
 *  when `indices` is empty or names a point the path does not have. */
export function removePoints(anchors: readonly VectorAnchor[], indices: readonly number[]): { anchors: VectorAnchor[]; keep: number[] } | null {
    if (indices.length === 0 || indices.some(i => i < 0 || i >= anchors.length)) return null
    const gone = new Set(indices)
    const ranges = contourRanges(anchors)
    const keep: number[] = []
    const contourOf: number[] = []
    ranges.forEach(([s, e], ci) => {
        let left = 0
        for (let i = s; i <= e; i++) if (!gone.has(i)) left++
        if (left <= 1) return
        for (let i = s; i <= e; i++) {
            if (gone.has(i)) continue
            keep.push(i)
            contourOf.push(ci)
        }
    })
    const out = keep.map((k, n) => withContourStart(anchors[k], n > 0 && contourOf[n] !== contourOf[n - 1]))
    return { anchors: out, keep }
}

function withContourStart(a: VectorAnchor, starts: boolean): VectorAnchor {
    if (!!a.newSubpath === starts) return a
    if (starts) return { ...a, newSubpath: true }
    const rest = { ...a }
    delete rest.newSubpath
    return rest
}

/** One point edit on a path's base anchors and on each Shape key's delta
 *  (`deltas`, morph.ts; identity `[]` stays identity). An insert keeps the
 *  base's shape and every key's; it is a straight-line point only when the
 *  segment is straight in the base and in every key, so a tween between keys
 *  keeps its shape too. Mirroring is the base point's flag (not animated);
 *  each key's pose turns its own handle. A delta that already did not fit
 *  stays as it was.
 *  Null when the edit names no segment or point. */
export function editPoints(
    base: readonly VectorAnchor[],
    closed: boolean,
    deltas: readonly (readonly VectorAnchor[])[],
    edit: PointEdit,
): { anchors: VectorAnchor[]; deltas: VectorAnchor[][] } | null {
    if (edit.kind === "insert") {
        const shown = deltas.map(d => (d.length > 0 && anchorDeltaFits(base, d) ? morphAnchors(base, d) : null))
        const straight = segmentIsStraight(base, closed, edit.seg)
            && shown.every(s => !s || segmentIsStraight(s, closed, edit.seg))
        const anchors = insertPoint(base, closed, edit.seg, edit.t, straight)
        if (!anchors) return null
        const next = deltas.map((d, i) => {
            const s = shown[i]
            if (!s) return d.slice()
            const m = insertPoint(s, closed, edit.seg, edit.t, straight)
            return (m && anchorDeltas(anchors, m)) ?? d.slice()
        })
        return { anchors, deltas: next }
    }
    if (edit.kind === "mirror") {
        if (edit.indices.length === 0 || edit.indices.some(i => !base[i])) return null
        const on = new Set(edit.indices)
        const turn = (a: readonly VectorAnchor[]) => a.map((p, i) => (on.has(i) ? withMirroring(p, edit.mode) : p))
        const anchors = turn(base)
        const next = deltas.map(d => (d.length === 0 || !anchorDeltaFits(base, d)
            ? d.slice()
            : anchorDeltas(anchors, turn(morphAnchors(base, d))) ?? d.slice()))
        return { anchors, deltas: next }
    }
    const r = removePoints(base, edit.indices)
    if (!r) return null
    const next = deltas.map(d => (d.length === 0 || !anchorDeltaFits(base, d)
        ? d.slice()
        : r.keep.map((k, n) => withContourStart(d[k], !!r.anchors[n].newSubpath))))
    return { anchors: r.anchors, deltas: next }
}
