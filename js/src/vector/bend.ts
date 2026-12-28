// Bend (Figma, Cmd-drag on a segment): the grabbed spot of a cubic follows
// the pointer. Both inner control points move by d / (3t(1-t)), which moves
// the curve at t by exactly d; t is kept off the ends so a grab beside an
// anchor stays bounded. Each end's other handle follows its mirroring;
// a zero one (a straight neighbour, an open end) stays zero.

import type { VectorAnchor } from "../graph-model"
import { dragHandle } from "./mirror"
import { segmentEnd } from "./points"

const T_MIN = 0.1
const T_MAX = 0.9

/** The anchors with segment `seg` bent by (dx, dy) at `t`; null when `seg`
 *  starts no segment. */
export function bendSegment(anchors: readonly VectorAnchor[], closed: boolean, seg: number, t: number, dx: number, dy: number): VectorAnchor[] | null {
    const j = segmentEnd(anchors, closed, seg)
    if (j === null) return null
    const u = Math.min(T_MAX, Math.max(T_MIN, t))
    const k = 1 / (3 * u * (1 - u))
    const next = anchors.slice()
    next[seg] = bendEnd(anchors[seg], "out", dx * k, dy * k)
    next[j] = bendEnd(next[j], "in", dx * k, dy * k)
    return next
}

function bendEnd(a: VectorAnchor, which: "in" | "out", dx: number, dy: number): VectorAnchor {
    const straight = which === "out" ? a.inDx === 0 && a.inDy === 0 : a.outDx === 0 && a.outDy === 0
    if (!straight) return dragHandle(a, which, dx, dy)
    return which === "out" ? { ...a, outDx: a.outDx + dx, outDy: a.outDy + dy } : { ...a, inDx: a.inDx + dx, inDy: a.inDy + dy }
}
