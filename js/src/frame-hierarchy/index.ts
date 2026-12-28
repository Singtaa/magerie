// Frame hierarchy (#993, docs/frame-hierarchy-design.md): where each Frame
// element is drawn through every parent group, and the way back from a
// pointer to the space an element's stored values live in. Smart alignment's
// snapping and the group transform box read it; the composition itself is
// pipeline-core's chain, which the raster shares.

import { posedAnchors, trimVectorPath, vectorPathBounds } from "../vector"
import type { VectorAnchor } from "../graph-model"
import type { VectorFrameParams, FrameStateOverride } from "../node-types"
import {
    resolveFrameAnimation, groupIndex, ancestorIds, elementAffine, parentChainAffine, parentChainVisible,
    affineMultiply, affineInvert, affineApply, affineApplyVector, trsAffine, groupAnimationPivots, IDENTITY_AFFINE, pathRestAffine,
} from "../pipeline-core"
import type { Affine, ChainResolved, GroupIndex } from "../pipeline-core"
import type { FrameScene, Bounds, WorldBounds, FrameBounds } from "./types"

export type { FrameScene, Bounds, WorldBounds, FrameBounds, Affine } from "./types"

/** The Frame's own transform: Frame-local to world, its x / y. A Frame has
 *  no rotation: nothing draws one, so the graph keeps none (#999,
 *  `capabilities.rotates`). */
export function frameToWorldMatrix(frame: FrameScene["frame"]): Affine {
    return [1, 0, 0, 1, frame.x, frame.y]
}

/** The parent group's id, or null at the Frame's top level (a parentId that
 *  names no group of the Frame reads as top level, as the tree shows it). */
export function parentOf(scene: FrameScene, elementId: string): string | null {
    const index = groupIndex(frameGroups(scene))
    const el = findElement(scene, elementId)
    const parentId = el?.parentId
    return parentId !== undefined && index.has(parentId) ? parentId : null
}

/** Frame space to the space the element's stored values live in (its parent
 *  group's, before that group's transform; world units, as stored). */
export function frameToParentMatrix(scene: FrameScene, elementId: string): Affine {
    const ctx = context(scene)
    const el = findElement(scene, elementId)
    const chain = parentChainAffine(ctx.index, el?.parentId, ctx.resolved)
    return affineMultiply(ctx.toWorld, affineInvert(chain))
}

/** The element's stored space to Frame space, through its own override and
 *  every parent group: where a stored point (a path's anchor) is drawn. */
export function elementToFrameMatrix(scene: FrameScene, elementId: string): Affine {
    const ctx = context(scene)
    const el = findElement(scene, elementId)
    const parentId = el?.parentId !== undefined && ctx.index.has(el.parentId) ? el.parentId : undefined
    return affineMultiply(elementAffine(ctx.index, { id: elementId, parentId }, ctx.resolved), ctx.fromWorld)
}

/** World to the element's stored space. Identity while no ancestor moves it. */
export function worldToParentMatrix(scene: FrameScene, elementId: string): Affine {
    return affineMultiply(frameToParentMatrix(scene, elementId), affineInvert(context(scene).toWorld))
}

/** A drag delta in Frame space, as the element's own values take it. */
export function frameDeltaToLocal(scene: FrameScene, elementId: string, dx: number, dy: number): { dx: number; dy: number } {
    const v = affineApplyVector(frameToParentMatrix(scene, elementId), dx, dy)
    return { dx: v.x, dy: v.y }
}

/** A drag delta in world space, as the element's own values take it. */
export function worldDeltaToLocal(scene: FrameScene, elementId: string, dx: number, dy: number): { dx: number; dy: number } {
    const v = affineApplyVector(worldToParentMatrix(scene, elementId), dx, dy)
    return { dx: v.x, dy: v.y }
}

/** Where one element is drawn, in Frame space; null when it isn't drawn
 *  (hidden, unknown, a text with no measured box, an empty group). */
export function elementFrameBounds(scene: FrameScene, elementId: string): FrameBounds | null {
    return frameElementsFrameBounds(scene).get(elementId) ?? null
}

/** Where one element is drawn, in world space. */
export function elementWorldBounds(scene: FrameScene, elementId: string): WorldBounds | null {
    return frameElementsWorldBounds(scene).get(elementId) ?? null
}

/** Every drawn member and group, in Frame space, in one walk. */
export function frameElementsFrameBounds(scene: FrameScene): Map<string, FrameBounds> {
    return allBounds(scene, IDENTITY_AFFINE)
}

/** Every drawn member and group, in world space, in one walk. */
export function frameElementsWorldBounds(scene: FrameScene): Map<string, WorldBounds> {
    return allBounds(scene, context(scene).toWorld)
}

// internals

interface Context {
    index: GroupIndex
    resolved: ReadonlyMap<string, ChainResolved> | undefined
    overrides: ReadonlyMap<string, FrameStateOverride> | undefined
    toWorld: Affine
    fromWorld: Affine
}

function frameGroups(scene: FrameScene) {
    return scene.groups.filter(g => g.frameId === scene.frame.id)
}

function findElement(scene: FrameScene, id: string): { parentId?: string } | undefined {
    const fid = scene.frame.id
    return scene.paths.find(p => p.id === id && p.frameId === fid)
        ?? scene.images.find(e => e.id === id && e.frameId === fid)
        ?? scene.texts.find(t => t.id === id && t.frameId === fid)
        ?? scene.groups.find(g => g.id === id && g.frameId === fid)
}

function context(scene: FrameScene): Context {
    const toWorld = frameToWorldMatrix(scene.frame)
    const fromWorld = affineInvert(toWorld)
    const groups = frameGroups(scene)
    const index = groupIndex(groups)
    let overrides = scene.overrides
    if (!overrides) {
        const params = (scene.frame.params ?? {}) as unknown as VectorFrameParams
        const fid = scene.frame.id
        const members = [
            ...scene.paths.filter(p => p.frameId === fid).map(p => p.id),
            ...scene.images.filter(e => e.frameId === fid).map(e => e.id),
            ...scene.texts.filter(t => t.frameId === fid).map(t => t.id),
        ]
        const groupIds = new Set(groups.map(g => g.id))
        // A track's stored pivot wins; this fills in for a pivot-less one,
        // by the raster's rule (paths' hulls and images' rects, Frame-local).
        const ox = scene.frame.x, oy = scene.frame.y
        const boxes: Array<{ parentId?: string; bounds?: { x: number; y: number; width: number; height: number } }> = []
        // Members fill in too, as the raster does: a path's hull centre, an
        // image's rect centre.
        const memberPivots = new Map<string, { x: number; y: number }>()
        for (const p of scene.paths) {
            if (p.frameId !== fid) continue
            const b = vectorPathBounds(p)
            if (!b) continue
            boxes.push({ parentId: p.parentId, bounds: { x: b.minX - ox, y: b.minY - oy, width: b.maxX - b.minX, height: b.maxY - b.minY } })
            memberPivots.set(p.id, { x: (b.minX + b.maxX) / 2 - ox, y: (b.minY + b.maxY) / 2 - oy })
        }
        for (const e of scene.images) {
            if (e.frameId !== fid) continue
            boxes.push({ parentId: e.parentId, bounds: { x: e.x - ox, y: e.y - oy, width: e.width, height: e.height } })
            memberPivots.set(e.id, { x: e.x - ox + e.width / 2, y: e.y - oy + e.height / 2 })
        }
        const pivots = groupAnimationPivots(groups, boxes)
        memberPivots.forEach((p, id) => pivots.set(id, p))
        overrides = resolveFrameAnimation(params, {
            time: 0, playing: false, elementIds: [...members, ...groupIds], pivots, groupIds, playheadOverride: scene.time,
        })
    }
    return { index, resolved: overrides, overrides, toWorld, fromWorld }
}

type Acc = { minX: number; minY: number; maxX: number; maxY: number }
const empty = (): Acc => ({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity })
const add = (b: Acc, x: number, y: number) => {
    if (x < b.minX) b.minX = x
    if (x > b.maxX) b.maxX = x
    if (y < b.minY) b.minY = y
    if (y > b.maxY) b.maxY = y
}
const finite = (b: Acc): Bounds | null => Number.isFinite(b.minX) ? { ...b } : null

/** Exact bounds of the drawn curve: each cubic's extrema, not its hull. */
function addCubicPath(b: Acc, anchors: readonly VectorAnchor[], closed: boolean, m: Affine): void {
    const pts = anchors.map(a => ({
        p: affineApply(m, a.x, a.y),
        i: affineApplyVector(m, a.inDx, a.inDy),
        o: affineApplyVector(m, a.outDx, a.outDy),
        start: a.newSubpath === true,
    }))
    for (const q of pts) add(b, q.p.x, q.p.y)
    const n = pts.length
    for (let k = 0; k < n; k++) {
        const next = (k + 1) % n
        if (next === 0 && !closed) break
        if (pts[next].start) continue
        const p0 = pts[k].p, p3 = pts[next].p
        const p1 = { x: p0.x + pts[k].o.x, y: p0.y + pts[k].o.y }
        const p2 = { x: p3.x + pts[next].i.x, y: p3.y + pts[next].i.y }
        for (const t of cubicExtremaT(p0.x, p1.x, p2.x, p3.x).concat(cubicExtremaT(p0.y, p1.y, p2.y, p3.y))) {
            const u = 1 - t
            add(b, u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
                u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y)
        }
    }
}

/** t in (0, 1) where one coordinate of a cubic has a turning point. */
function cubicExtremaT(p0: number, p1: number, p2: number, p3: number): number[] {
    const a = -p0 + 3 * p1 - 3 * p2 + p3
    const b = 2 * (p0 - 2 * p1 + p2)
    const c = p1 - p0
    const out: number[] = []
    const keep = (t: number) => { if (t > 0 && t < 1) out.push(t) }
    if (Math.abs(a) < 1e-12) {
        if (Math.abs(b) > 1e-12) keep(-c / b)
        return out
    }
    const disc = b * b - 4 * a * c
    if (disc < 0) return out
    const s = Math.sqrt(disc)
    keep((-b + s) / (2 * a))
    keep((-b - s) / (2 * a))
    return out
}

function addRect(b: Acc, m: Affine, x: number, y: number, w: number, h: number): void {
    for (const [px, py] of [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]) {
        const q = affineApply(m, px, py)
        add(b, q.x, q.y)
    }
}

/** `outer` maps Frame space to the answer's space. */
function allBounds(scene: FrameScene, outer: Affine): Map<string, Bounds> {
    const ctx = context(scene)
    const fid = scene.frame.id
    const out = new Map<string, Bounds>()
    const groups = frameGroups(scene)
    const hiddenGroup = new Set(groups.filter(g => g.visible === false).map(g => g.id))
    const drawn = (id: string, parentId: string | undefined, visible?: boolean) => {
        if (visible === false || ctx.overrides?.get(id)?.visible === false) return false
        if (!parentChainVisible(ctx.index, parentId, ctx.resolved)) return false
        return !ancestorIds(ctx.index, parentId).some(g => hiddenGroup.has(g))
    }
    // Stored values are world units: into Frame space, through the element's
    // whole chain, then into the answer's space.
    const place = (el: { id: string; parentId?: string }) =>
        affineMultiply(outer, affineMultiply(elementAffine(ctx.index, el, ctx.resolved), ctx.fromWorld))
    const parentKey = (parentId: string | undefined) => parentId !== undefined && ctx.index.has(parentId) ? parentId : undefined

    for (const p of scene.paths) {
        if (p.frameId !== fid || !drawn(p.id, parentKey(p.parentId), p.visible)) continue
        const o = ctx.overrides?.get(p.id)
        // The rest rotation turns the stored anchors under the chain.
        const m = affineMultiply(place({ id: p.id, parentId: parentKey(p.parentId) }), pathRestAffine(p))
        let { anchors, closed } = posedAnchors(p, o)
        if (o?.trim) {
            // The trim cuts the drawn (transformed) curve, as the board does.
            const moved = anchors.map(a => {
                const q = affineApply(m, a.x, a.y), i = affineApplyVector(m, a.inDx, a.inDy), v = affineApplyVector(m, a.outDx, a.outDy)
                return { ...a, x: q.x, y: q.y, inDx: i.x, inDy: i.y, outDx: v.x, outDy: v.y }
            })
            const cut = trimVectorPath(moved, closed, o.trim)
            anchors = cut.anchors; closed = cut.closed
            const b = empty(); addCubicPath(b, anchors, closed, IDENTITY_AFFINE)
            const r = finite(b); if (r) out.set(p.id, r)
            continue
        }
        const b = empty(); addCubicPath(b, anchors, closed, m)
        const r = finite(b); if (r) out.set(p.id, r)
    }
    for (const el of scene.images) {
        if (el.frameId !== fid || !drawn(el.id, parentKey(el.parentId), el.visible)) continue
        let m = place({ id: el.id, parentId: parentKey(el.parentId) })
        if (el.rotation) {
            m = affineMultiply(m, trsAffine({ pivot: { x: el.x + el.width / 2, y: el.y + el.height / 2 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: el.rotation }))
        }
        const b = empty(); addRect(b, m, el.x, el.y, el.width, el.height)
        out.set(el.id, finite(b)!)
    }
    for (const t of scene.texts) {
        if (t.frameId !== fid || !drawn(t.id, parentKey(t.parentId), t.visible)) continue
        const box = scene.textRect?.(t.id)
        if (!box) continue
        let m = place({ id: t.id, parentId: parentKey(t.parentId) })
        // Its own turn and mirror, both about the origin.
        if (t.rotation || t.flipX) {
            m = affineMultiply(m, trsAffine({ pivot: { x: box.x, y: box.y }, translate: { x: 0, y: 0 }, scale: { x: t.flipX ? -1 : 1, y: 1 }, rotation: ((t.rotation ?? 0) * Math.PI) / 180 }))
        }
        const b = empty(); addRect(b, m, box.x, box.y, box.width, box.height)
        out.set(t.id, finite(b)!)
    }
    // A group is the union of its drawn descendants.
    const children = new Map<string, string[]>()
    const push = (parent: string | undefined, id: string) => {
        if (parent === undefined) return
        const list = children.get(parent) ?? []
        list.push(id)
        children.set(parent, list)
    }
    for (const p of scene.paths) if (p.frameId === fid) push(parentKey(p.parentId), p.id)
    for (const e of scene.images) if (e.frameId === fid) push(parentKey(e.parentId), e.id)
    for (const t of scene.texts) if (t.frameId === fid) push(parentKey(t.parentId), t.id)
    for (const g of groups) push(parentKey(g.parentId), g.id)
    const visit = (gid: string, seen: Set<string>): Bounds | null => {
        if (out.has(gid)) return out.get(gid)!
        if (seen.has(gid) || hiddenGroup.has(gid)) return null
        seen.add(gid)
        const b = empty()
        for (const c of children.get(gid) ?? []) {
            const r = ctx.index.has(c) ? visit(c, seen) : out.get(c)
            if (r) { add(b, r.minX, r.minY); add(b, r.maxX, r.maxY) }
        }
        const r = finite(b)
        if (r) out.set(gid, r)
        return r
    }
    for (const g of groups) visit(g.id, new Set())
    return out
}
