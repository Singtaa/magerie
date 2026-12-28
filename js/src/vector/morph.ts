// Path morph (Frame Keyframes v3a, #636): a member's `anchors` channel holds
// per-anchor DELTAS from its base geometry (x / y / in / out handles), so a
// key is invariant under a frame move, the identity is the empty array, and
// the base stays the one geometry the editor owns. `morphAnchors` applies a
// delta; `anchorDeltas` derives one from an edited copy. The layout guard
// (anchor count and `newSubpath` flags must match) is the single most common
// morph failure in the wild; a mismatched delta is ignored rather than
// producing a garbled path.

import type { VectorAnchor } from "../graph-model"

/** True when a delta of `delta.length` anchors applies to `base`. Empty =
 *  identity, always compatible. */
export function anchorDeltaFits(base: readonly VectorAnchor[], delta: readonly VectorAnchor[]): boolean {
    if (delta.length === 0) return true
    if (delta.length !== base.length) return false
    for (let i = 0; i < base.length; i++) if (!!base[i].newSubpath !== !!delta[i].newSubpath) return false
    return true
}

/** Base + delta; the base itself (same array) when the delta is identity or
 *  does not fit. */
export function morphAnchors(base: readonly VectorAnchor[], delta: readonly VectorAnchor[] | undefined): VectorAnchor[] {
    if (!delta || delta.length === 0 || !anchorDeltaFits(base, delta)) return base as VectorAnchor[]
    const out: VectorAnchor[] = new Array(base.length)
    for (let i = 0; i < base.length; i++) {
        const b = base[i], d = delta[i]
        out[i] = { ...b, x: b.x + d.x, y: b.y + d.y, inDx: b.inDx + d.inDx, inDy: b.inDy + d.inDy, outDx: b.outDx + d.outDx, outDy: b.outDy + d.outDy }
    }
    return out
}

/** edited - base, per anchor; null when the layouts differ (a refused
 *  edit). An all-zero delta collapses to the identity (empty). */
export function anchorDeltas(base: readonly VectorAnchor[], edited: readonly VectorAnchor[]): VectorAnchor[] | null {
    if (edited.length !== base.length) return null
    let any = false
    const out: VectorAnchor[] = new Array(base.length)
    for (let i = 0; i < base.length; i++) {
        const b = base[i], e = edited[i]
        if (!!b.newSubpath !== !!e.newSubpath) return null
        const d: VectorAnchor = { x: e.x - b.x, y: e.y - b.y, inDx: e.inDx - b.inDx, inDy: e.inDy - b.inDy, outDx: e.outDx - b.outDx, outDy: e.outDy - b.outDy, ...(b.newSubpath ? { newSubpath: true } : {}) }
        if (d.x !== 0 || d.y !== 0 || d.inDx !== 0 || d.inDy !== 0 || d.outDx !== 0 || d.outDy !== 0) any = true
        out[i] = d
    }
    return any ? out : []
}

/** Anchor-wise lerp of two deltas. Empty means zeros of the other's
 *  length; mismatched layouts hold `a` (the guard, never a garbled path). */
export function lerpAnchorDeltas(a: readonly VectorAnchor[], b: readonly VectorAnchor[], s: number): VectorAnchor[] {
    if (a.length === 0 && b.length === 0) return []
    const n = Math.max(a.length, b.length)
    if (a.length > 0 && b.length > 0 && a.length !== b.length) return a as VectorAnchor[]
    const zero: VectorAnchor = { x: 0, y: 0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }
    const out: VectorAnchor[] = new Array(n)
    for (let i = 0; i < n; i++) {
        const p = a[i] ?? zero, q = b[i] ?? zero
        const sub = (a[i] ?? b[i]).newSubpath
        out[i] = { x: p.x + (q.x - p.x) * s, y: p.y + (q.y - p.y) * s, inDx: p.inDx + (q.inDx - p.inDx) * s, inDy: p.inDy + (q.inDy - p.inDy) * s, outDx: p.outDx + (q.outDx - p.outDx) * s, outDy: p.outDy + (q.outDy - p.outDy) * s, ...(sub ? { newSubpath: true } : {}) }
    }
    return out
}

/** Scale a delta (a frame resize scales members and their keys together). */
export function scaleAnchorDeltas(delta: readonly VectorAnchor[], s: number): VectorAnchor[] {
    return delta.map(d => ({ ...d, x: d.x * s, y: d.y * s, inDx: d.inDx * s, inDy: d.inDy * s, outDx: d.outDx * s, outDy: d.outDy * s }))
}
