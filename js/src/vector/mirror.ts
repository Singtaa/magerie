// Handle mirroring per point (Figma): "none" moves one handle alone,
// "angle" turns the other to stay opposite at its own length,
// "angleLength" keeps it opposite and equal. Stored as `corner` (none) and
// `mirror: "angle"`; neither is angle and length.

import type { VectorAnchor } from "../graph-model"
import type { HandleMirroring } from "./types"

export function anchorMirroring(a: VectorAnchor): HandleMirroring {
    return a.corner ? "none" : a.mirror === "angle" ? "angle" : "angleLength"
}

function withFlags(a: VectorAnchor, mode: HandleMirroring): VectorAnchor {
    const next = { ...a }
    delete next.corner
    delete next.mirror
    if (mode === "none") next.corner = true
    else if (mode === "angle") next.mirror = "angle"
    return next
}

/** The other handle for `mode`, given the moved one (relative vectors). */
function opposite(mode: HandleMirroring, moved: { x: number; y: number }, other: { x: number; y: number }): { x: number; y: number } {
    if (mode === "angleLength") return { x: -moved.x, y: -moved.y }
    const h = Math.hypot(moved.x, moved.y)
    if (mode === "none" || h === 0) return other
    const len = Math.hypot(other.x, other.y)
    return { x: (-moved.x / h) * len, y: (-moved.y / h) * len }
}

/** `a` in `mode`; its in handle realigns to its out handle when the mode
 *  ties them (and the out handle has a direction). */
export function withMirroring(a: VectorAnchor, mode: HandleMirroring): VectorAnchor {
    const next = withFlags(a, mode)
    if (mode === "none" || (a.outDx === 0 && a.outDy === 0)) return next
    const o = opposite(mode, { x: a.outDx, y: a.outDy }, { x: a.inDx, y: a.inDy })
    return { ...next, inDx: o.x, inDy: o.y }
}

/** `orig` with one handle moved by (dx, dy); the other follows the point's
 *  mirroring. `breakPair` (Alt): the point becomes "none" first. */
export function dragHandle(orig: VectorAnchor, which: "in" | "out", dx: number, dy: number, breakPair = false): VectorAnchor {
    const mode = breakPair ? "none" : anchorMirroring(orig)
    const moved = which === "out" ? { x: orig.outDx + dx, y: orig.outDy + dy } : { x: orig.inDx + dx, y: orig.inDy + dy }
    const o = opposite(mode, moved, which === "out" ? { x: orig.inDx, y: orig.inDy } : { x: orig.outDx, y: orig.outDy })
    const next = breakPair ? withFlags(orig, "none") : { ...orig }
    if (which === "out") return { ...next, outDx: moved.x, outDy: moved.y, inDx: o.x, inDy: o.y }
    return { ...next, inDx: moved.x, inDy: moved.y, outDx: o.x, outDy: o.y }
}
