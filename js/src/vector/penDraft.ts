// The Pen tool's draft: the path a click-to-place pen holds until it is
// committed. A press places a point, the drag after it pulls that point's
// handles, a press on the first point closes the path. Pure and immutable:
// each press links to the draft before it, so one step back undoes a press
// together with what its drag did. World space, like every drawn shape.

import type { VectorAnchor, VectorPath, VectorPathStyle } from "../graph-model"
import type { Point, PenDraft } from "./types"
import { stepTo45 } from "./shapes"

export const EMPTY_PEN_DRAFT: PenDraft = { anchors: [], closed: false, prev: null }

/** A press: a corner point with no handles. Shift steps it to 45° from the
 *  last point. A closed draft takes no more points. */
export function penPlace(d: PenDraft, p: Point, shift: boolean): PenDraft {
    if (d.closed) return d
    const last = d.anchors[d.anchors.length - 1]
    const at = shift && last ? stepTo45(last, p) : p
    const corner: VectorAnchor = { x: at.x, y: at.y, inDx: 0, inDy: 0, outDx: 0, outDy: 0, corner: true }
    return { anchors: [...d.anchors, corner], closed: false, prev: d }
}

/**
 * The drag after a press, pointer at `to`. It pulls the pressed point's out
 * handle to `to` and mirrors the in handle, same angle and length. `broken`
 * (Alt) moves the out handle alone and keeps the in one, so the segment
 * already drawn keeps its shape.
 *
 * After a close the pressed point is the first one, and the drag shapes the
 * closing segment through its in handle. Mirrored, the out handle follows;
 * broken, it stays, so the first segment keeps its shape.
 *
 * Shift steps the handle to 45°. A pull back onto the point leaves a plain
 * corner. Each move replaces the last: the pull is live.
 */
export function penPull(d: PenDraft, to: Point, broken: boolean, shift: boolean): PenDraft {
    if (d.anchors.length === 0) return d
    const i = d.closed ? 0 : d.anchors.length - 1
    const a = d.anchors[i]
    const end = shift ? stepTo45(a, to) : to
    const dx = end.x - a.x
    const dy = end.y - a.y
    let next: VectorAnchor
    if (dx === 0 && dy === 0 && !broken) {
        next = { ...a, inDx: 0, inDy: 0, outDx: 0, outDy: 0, corner: true }
    } else if (d.closed) {
        next = broken
            ? { ...a, inDx: -dx, inDy: -dy, corner: true }
            : { ...a, inDx: -dx, inDy: -dy, outDx: dx, outDy: dy, corner: undefined }
    } else {
        next = broken
            ? { ...a, outDx: dx, outDy: dy, corner: true }
            : { ...a, inDx: -dx, inDy: -dy, outDx: dx, outDy: dy, corner: undefined }
    }
    if (next.corner === undefined) delete next.corner
    const anchors = d.anchors.slice()
    anchors[i] = next
    return { anchors, closed: d.closed, prev: d.prev }
}

/** A press on the first point: the last point joins it. Needs two points. */
export function penClose(d: PenDraft): PenDraft {
    if (d.closed || d.anchors.length < 2) return d
    return { anchors: d.anchors, closed: true, prev: d }
}

/** One step back: the draft before the last press. */
export function penBack(d: PenDraft): PenDraft {
    return d.prev ?? EMPTY_PEN_DRAFT
}

/** The path to commit, or null under two points (nothing to draw). */
export function penPath(d: PenDraft, id: string, style: VectorPathStyle): VectorPath | null {
    if (d.anchors.length < 2) return null
    return { id, anchors: d.anchors.map(a => ({ ...a })), closed: d.closed, style }
}
