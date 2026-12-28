// Frame groups as real parents (#993, docs/frame-hierarchy-design.md): the
// composition chain every surface uses, so the raster, both board lanes, the
// transform box and Lottie export place an element alike.
//
// Transforms act in Frame-local space, as member overrides always have. For
// an element under groups g1 (outermost) .. gn (its parent):
//
//     local(e) = A(g1) R(g1) .. A(gn) R(gn) A(e) local_stored(e)
//
// R is a group's rest transform (VectorGroup.transform), A the resolved
// animation override (a Keyframes track or a state, keyed by the group's id
// exactly as a member's is). Opacity multiplies down the same chain. A group
// with no rest transform and no animation is the identity, which is every
// group before #993.

import type { VectorGroupTransform } from "../graph-model"
import type { Affine, ChainResolved, GroupIndex, HierarchyGroup, PivotTRS } from "./types"

export const IDENTITY_AFFINE: Affine = [1, 0, 0, 1, 0, 0]

/** `m` after `n`: apply `n` first. */
export function affineMultiply(m: Affine, n: Affine): Affine {
    return [
        m[0] * n[0] + m[2] * n[1],
        m[1] * n[0] + m[3] * n[1],
        m[0] * n[2] + m[2] * n[3],
        m[1] * n[2] + m[3] * n[3],
        m[0] * n[4] + m[2] * n[5] + m[4],
        m[1] * n[4] + m[3] * n[5] + m[5],
    ]
}

/** The identity for a degenerate (zero-scale) matrix: nothing to map back. */
export function affineInvert(m: Affine): Affine {
    const det = m[0] * m[3] - m[1] * m[2]
    if (Math.abs(det) < 1e-12) return IDENTITY_AFFINE
    const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det
    return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])]
}

export function affineApply(m: Affine, x: number, y: number): { x: number; y: number } {
    return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] }
}

/** The linear part only: a delta, not a point. */
export function affineApplyVector(m: Affine, dx: number, dy: number): { x: number; y: number } {
    return { x: m[0] * dx + m[2] * dy, y: m[1] * dx + m[3] * dy }
}

export function isIdentityAffine(m: Affine, eps = 1e-9): boolean {
    return Math.abs(m[0] - 1) < eps && Math.abs(m[1]) < eps && Math.abs(m[2]) < eps
        && Math.abs(m[3] - 1) < eps && Math.abs(m[4]) < eps && Math.abs(m[5]) < eps
}

export function trsAffine(t: PivotTRS): Affine {
    const cos = Math.cos(t.rotation), sin = Math.sin(t.rotation)
    const a = cos * t.scale.x, b = sin * t.scale.x, c = -sin * t.scale.y, d = cos * t.scale.y
    const px = t.pivot.x, py = t.pivot.y
    return [a, b, c, d, px + t.translate.x - (a * px + c * py), py + t.translate.y - (b * px + d * py)]
}

/** No geometric effect and full opacity (the pivot alone moves nothing). */
export function groupTransformIsIdentity(t: VectorGroupTransform | undefined): boolean {
    return !t || (t.translate.x === 0 && t.translate.y === 0 && t.scale.x === 1 && t.scale.y === 1 && t.rotation === 0 && t.opacity === 1)
}

/** The pivot a group's ANIMATION turns about: its rest pivot where the rest
 *  transform put it (A(g) acts after R(g), in the parent's space). Writers
 *  record it on a group's track; resolvers pass it in `pivots`. */
export function groupAnimationPivot(t: VectorGroupTransform | undefined, boundsCentre: { x: number; y: number }): { x: number; y: number } {
    return t ? { x: t.pivot.x + t.translate.x, y: t.pivot.y + t.translate.y } : boundsCentre
}

export function groupIndex(groups: readonly HierarchyGroup[]): GroupIndex {
    return new Map(groups.map(g => [g.id, g]))
}

/** Ancestor group ids, outermost first. A parentId naming no group ends the
 *  chain (the tree shows that element at top level), as does a cycle. */
export function ancestorIds(index: GroupIndex, parentId: string | undefined): string[] {
    const out: string[] = []
    const seen = new Set<string>()
    for (let id = parentId; id !== undefined && index.has(id) && !seen.has(id); id = index.get(id)!.parentId) {
        seen.add(id)
        out.push(id)
    }
    return out.reverse()
}

/** One group's own step in the chain: its animation over its rest transform. */
export function groupAffine(group: HierarchyGroup, resolved?: ReadonlyMap<string, ChainResolved>): Affine {
    const rest = group.transform && !groupTransformIsIdentity(group.transform) ? trsAffine(group.transform) : IDENTITY_AFFINE
    const anim = resolved?.get(group.id)?.transform
    return anim ? affineMultiply(trsAffine(anim), rest) : rest
}

/** The Frame-local affine an element's OWN override is applied under: every
 *  ancestor group's step, outermost first. Identity at top level. */
export function parentChainAffine(index: GroupIndex, parentId: string | undefined, resolved?: ReadonlyMap<string, ChainResolved>): Affine {
    let m = IDENTITY_AFFINE
    for (const id of ancestorIds(index, parentId)) m = affineMultiply(m, groupAffine(index.get(id)!, resolved))
    return m
}

/** An element's complete Frame-local affine: the parent chain, then its own
 *  override (an element that is a group: its own step). */
export function elementAffine(index: GroupIndex, element: { id: string; parentId?: string }, resolved?: ReadonlyMap<string, ChainResolved>): Affine {
    const chain = parentChainAffine(index, element.parentId, resolved)
    const group = index.get(element.id)
    if (group) return affineMultiply(chain, groupAffine(group, resolved))
    const own = resolved?.get(element.id)?.transform
    return own ? affineMultiply(chain, trsAffine(own)) : chain
}

/** The centre of the anchors' box, handles left out: the point a path's rest
 *  rotation turns about. */
export function anchorBoxCentre(anchors: readonly { x: number; y: number }[]): { x: number; y: number } {
    if (anchors.length === 0) return { x: 0, y: 0 }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const a of anchors) {
        if (a.x < x0) x0 = a.x
        if (a.y < y0) y0 = a.y
        if (a.x > x1) x1 = a.x
        if (a.y > y1) y1 = a.y
    }
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }
}

/** A path's rest rotation (VectorPath.rotation) as the link UNDER its own
 *  override: a turn about its anchors' box centre. Identity when unset.
 *  Not part of `elementAffine`: moving every anchor moves the centre with
 *  them, so a move or a drag delta never passes through the turn. */
export function pathRestAffine(p: { rotation?: number; anchors: readonly { x: number; y: number }[] }): Affine {
    if (!p.rotation) return IDENTITY_AFFINE
    return trsAffine({ pivot: anchorBoxCentre(p.anchors), translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: p.rotation })
}

interface AnchorLike { x: number; y: number; inDx: number; inDy: number; outDx: number; outDy: number }

/** Where a path's anchors and handles draw at rest: its stored anchors
 *  through its rest rotation. A reader of raw anchors (bounds, glide,
 *  stamping, MCP, the Frame preview) takes these. The same list when unset. */
export function restDrawnAnchors<A extends AnchorLike>(p: { rotation?: number; anchors: readonly A[] }): A[] {
    if (!p.rotation) return p.anchors.slice()
    const m = pathRestAffine(p)
    return p.anchors.map(a => {
        const q = affineApply(m, a.x, a.y), i = affineApplyVector(m, a.inDx, a.inDy), o = affineApplyVector(m, a.outDx, a.outDy)
        return { ...a, x: q.x, y: q.y, inDx: i.x, inDy: i.y, outDx: o.x, outDy: o.y }
    })
}

/**
 * The stored anchors that draw `drawn` under a rest rotation: `drawn` turned
 * back about the origin, then shifted so the turn about the new box's centre
 * lands it where it was drawn. For drawn points y and z = R^-1 y, stored =
 * z - centre(z) + R centre(z). A point drag, the path box and a reparent all
 * write through this one function.
 */
export function anchorsUnderRotation<A extends AnchorLike>(drawn: readonly A[], rotation: number | undefined): A[] {
    if (!rotation) return drawn.slice()
    const cos = Math.cos(rotation), sin = Math.sin(rotation)
    const back = (x: number, y: number) => ({ x: cos * x + sin * y, y: -sin * x + cos * y })
    const z = drawn.map(a => {
        const p = back(a.x, a.y), i = back(a.inDx, a.inDy), o = back(a.outDx, a.outDy)
        return { ...a, x: p.x, y: p.y, inDx: i.x, inDy: i.y, outDx: o.x, outDy: o.y }
    })
    const c = anchorBoxCentre(z)
    const tx = cos * c.x - sin * c.y - c.x, ty = sin * c.x + cos * c.y - c.y
    return z.map(a => ({ ...a, x: a.x + tx, y: a.y + ty }))
}

/**
 * A path under a box gesture's affine `m` (world space): the turn in `m`
 * (its polar rotation) adds to the path's rest rotation, and the rest of `m`
 * bakes into the anchors, so the path draws exactly `m` times what it drew,
 * a skew included. A flip has no one turn, so it bakes whole and the
 * rotation stays. Every box that moves, scales or turns a path writes it
 * through this.
 */
export function bakePathAffine<A extends AnchorLike>(p: { rotation?: number; anchors: readonly A[] }, m: Affine): { anchors: A[]; rotation: number | undefined } {
    const turn = m[0] * m[3] - m[1] * m[2] > 0 ? Math.atan2(m[1] - m[2], m[0] + m[3]) : 0
    const sum = (p.rotation ?? 0) + turn
    const rotation = Math.abs(sum) < 1e-12 ? undefined : Math.atan2(Math.sin(sum), Math.cos(sum))
    const drawn = restDrawnAnchors(p).map(a => {
        const q = affineApply(m, a.x, a.y), i = affineApplyVector(m, a.inDx, a.inDy), o = affineApplyVector(m, a.outDx, a.outDy)
        return { ...a, x: q.x, y: q.y, inDx: i.x, inDy: i.y, outDx: o.x, outDy: o.y }
    })
    return { anchors: anchorsUnderRotation(drawn, rotation), rotation }
}

/** The product of every ancestor's rest and animated opacity. */
export function parentChainOpacity(index: GroupIndex, parentId: string | undefined, resolved?: ReadonlyMap<string, ChainResolved>): number {
    let o = 1
    for (const id of ancestorIds(index, parentId)) {
        o *= index.get(id)!.transform?.opacity ?? 1
        o *= resolved?.get(id)?.opacity ?? 1
    }
    return o
}

/**
 * A signed scale under a rotation, as an image stores it: `flipX` (a mirror in
 * its own x, under the rotation) and the rotation. Negative x alone is
 * flipX; negative y alone is flipX plus a half turn; both is a half turn and
 * no mirror. The one rule for the box, Ungroup and text (whose corners are
 * uniform, so a flip is always the half turn).
 */
export function flipFromScale(sx: number, sy: number, rotation: number): { flipX: boolean; rotation: number } {
    if (sy >= 0) return { flipX: sx < 0, rotation }
    const turned = rotation + Math.PI
    return { flipX: sx >= 0, rotation: Math.atan2(Math.sin(turned), Math.cos(turned)) }
}

/** A member's drawn opacity (#998): its rest opacity times its animation's
 *  override. Undefined when neither is set, so an unfaded member draws as
 *  it always has. Ancestors' opacity is `parentChainOpacity`'s. */
export function elementDrawnOpacity(el: { opacity?: number }, override: number | undefined): number | undefined {
    return el.opacity === undefined ? override : el.opacity * (override ?? 1)
}

/** False when an ancestor's animation hides it (a group's own `visible`
 *  flag is the tree's, read where the tree is flattened). */
export function parentChainVisible(index: GroupIndex, parentId: string | undefined, resolved?: ReadonlyMap<string, ChainResolved>): boolean {
    return ancestorIds(index, parentId).every(id => resolved?.get(id)?.visible !== false)
}

/** True when no ancestor moves, scales, rotates or fades the element: the
 *  switch that keeps a pre-#993 Frame on today's exact code paths. */
export function chainIsIdentity(index: GroupIndex, parentId: string | undefined, resolved?: ReadonlyMap<string, ChainResolved>): boolean {
    return isIdentityAffine(parentChainAffine(index, parentId, resolved)) && parentChainOpacity(index, parentId, resolved) === 1
}

/** True when any group in the list carries a rest transform, or `resolved`
 *  animates any of them: a Frame whose groups are all folders is false. */
export function frameHasGroupTransforms(groups: readonly HierarchyGroup[], resolved?: ReadonlyMap<string, ChainResolved>): boolean {
    return groups.some(g => {
        if (!groupTransformIsIdentity(g.transform)) return true
        const r = resolved?.get(g.id)
        return !!r && ((!!r.transform && !isIdentityAffine(trsAffine(r.transform))) || (r.opacity ?? 1) !== 1 || r.visible === false)
    })
}

/**
 * The pivot-relative TRS that draws `m`, about `pivot`. `exact` is false when
 * `m` skews (a non-uniform scale under a rotation), which a TRS can't hold:
 * the result then keeps the rotation, the x scale and the area (the nearest
 * an image or a text can draw); a path takes `m` itself instead.
 */
export function affineToPivotTRS(m: Affine, pivot: { x: number; y: number }): { trs: PivotTRS; exact: boolean } {
    const [a, b, c, d] = m
    const sx = Math.hypot(a, b)
    const rotation = sx > 1e-12 ? Math.atan2(b, a) : 0
    const cos = Math.cos(rotation), sin = Math.sin(rotation)
    // Column 2 = sy * (-sin, cos) when there is no skew.
    const sy = sx > 1e-12 ? (a * d - b * c) / sx : Math.hypot(c, d)
    const skew = c * cos + d * sin   // the component of column 2 along column 1
    const exact = Math.abs(skew) <= 1e-9 * Math.max(1, Math.abs(sx), Math.abs(sy))
    const p = affineApply(m, pivot.x, pivot.y)
    return {
        trs: { pivot: { x: pivot.x, y: pivot.y }, translate: { x: p.x - pivot.x, y: p.y - pivot.y }, scale: { x: sx, y: sy }, rotation },
        exact,
    }
}

/**
 * The pivot each group's ANIMATION turns about when its track or state
 * stores none: groupAnimationPivot over the Frame-local bounds centre of the
 * members under it. One rule for the raster, the board and the bounds API.
 * `members` give their own Frame-local box (a path's control hull, an
 * image's rect; text has none, as only the board can measure it) and parent.
 */
export function groupAnimationPivots(
    groups: readonly HierarchyGroup[],
    members: ReadonlyArray<{ parentId?: string; bounds?: { x: number; y: number; width: number; height: number } }>,
): Map<string, { x: number; y: number }> {
    const index = groupIndex(groups)
    const box = new Map<string, { minX: number; minY: number; maxX: number; maxY: number }>()
    for (const m of members) {
        if (!m.bounds) continue
        const b = m.bounds
        for (const gid of ancestorIds(index, m.parentId)) {
            const cur = box.get(gid) ?? { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
            box.set(gid, { minX: Math.min(cur.minX, b.x), minY: Math.min(cur.minY, b.y), maxX: Math.max(cur.maxX, b.x + b.width), maxY: Math.max(cur.maxY, b.y + b.height) })
        }
    }
    const out = new Map<string, { x: number; y: number }>()
    for (const g of groups) {
        const b = box.get(g.id)
        out.set(g.id, groupAnimationPivot(g.transform, b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : { x: 0, y: 0 }))
    }
    return out
}
