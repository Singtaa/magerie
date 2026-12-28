// Shared by the reducer (useGraphActions) and NodeGraph's local-state
// handlers so the two stay in lockstep.

import type { GraphNode, VectorAnchor, VectorPath, VectorGroup, VectorGroupTransform, FrameImageElement, TextObject } from "../../graph-model"
import type { FrameStateTransform, MemberKeyTracks, VectorFrameParams } from "../../node-types"
import {
    IDENTITY_AFFINE, affineApply, affineApplyVector, affineInvert, affineMultiply, affineToPivotTRS, bakePathAffine, frameAnimationDuration, frameAnimationMode,
    frameHasGroupTransforms, groupAffine, groupIndex, isIdentityAffine, parentChainAffine, parentChainOpacity, resolveFrameAnimation, restDrawnAnchors, trsAffine, flipFromScale,
} from "../../pipeline-core"
import type { Affine, ChainResolved, GroupIndex } from "../../pipeline-core"
import { computeFrameMembers } from "./vectorFrameCapture"
import { affineAnchors, frameGroupResolveInputs } from "./frameGroupChain"
import { buildFrameTree, type FrameTreeNode } from "./vectorFrameTree"
import type { Reexpression, VectorAnnoState } from "./types"

/** parentId null = top level, frameId null = wild. A group's new frameId
 *  propagates to its subtree (descendants keep parentId / order). */
export function applyReparentVectorItem(
    paths: readonly VectorPath[],
    groups: readonly VectorGroup[],
    a: { kind: "path" | "image" | "text" | "group"; id: string; parentId: string | null; frameId: string | null; order: number },
    images: readonly FrameImageElement[] = [],
    texts: readonly TextObject[] = [],
): VectorAnnoState {
    const newFrameId = a.frameId ?? undefined
    const newParentId = a.parentId ?? undefined
    const passthrough = (): VectorAnnoState => ({ paths: [...paths], groups: [...groups], images: [...images], texts: [...texts] })

    // Text can live wild, so a null frameId releases it.
    if (a.kind === "text") {
        const nextTexts = texts.map(t => {
            if (t.id !== a.id) return t
            const rest = { ...t, order: a.order }
            if (newFrameId === undefined) delete rest.frameId
            else rest.frameId = newFrameId
            if (newParentId === undefined) delete rest.parentId
            else rest.parentId = newParentId
            return rest
        })
        return { paths: [...paths], groups: [...groups], images: [...images], texts: nextTexts }
    }

    // Images exist only INSIDE frames: a null frameId leaves it untouched.
    if (a.kind === "image") {
        if (newFrameId === undefined) return passthrough()
        const nextImages = images.map(el => {
            if (el.id !== a.id) return el
            const rest = { ...el, order: a.order, frameId: newFrameId }
            if (newParentId === undefined) delete rest.parentId
            else rest.parentId = newParentId
            return rest
        })
        return { paths: [...paths], groups: [...groups], images: nextImages, texts: [...texts] }
    }

    if (a.kind === "path") {
        const nextPaths = paths.map(p => {
            if (p.id !== a.id) return p
            const rest = { ...p }
            rest.order = a.order
            if (newFrameId === undefined) delete rest.frameId
            else rest.frameId = newFrameId
            if (newParentId === undefined) delete rest.parentId
            else rest.parentId = newParentId
            return rest
        })
        return { paths: nextPaths, groups: [...groups], images: [...images], texts: [...texts] }
    }

    // Groups live only inside frames.
    const grp = groups.find(g => g.id === a.id)
    if (!grp || newFrameId === undefined) return { paths: [...paths], groups: [...groups] }
    const frameChanged = grp.frameId !== newFrameId

    const descPaths = new Set<string>()
    const descGroups = new Set<string>()
    if (frameChanged) {
        const stack = [a.id]
        while (stack.length > 0) {
            const pid = stack.pop() as string
            for (const g of groups) if (g.parentId === pid && !descGroups.has(g.id)) { descGroups.add(g.id); stack.push(g.id) }
            for (const p of paths) if (p.parentId === pid) descPaths.add(p.id)
        }
    }

    const nextGroups = groups.map(g => {
        if (g.id === a.id) {
            const rest = { ...g, order: a.order, frameId: newFrameId }
            if (newParentId === undefined) delete rest.parentId
            else rest.parentId = newParentId
            return rest
        }
        if (frameChanged && descGroups.has(g.id)) return { ...g, frameId: newFrameId }
        return g
    })
    const nextPaths = frameChanged
        ? paths.map(p => descPaths.has(p.id) ? { ...p, frameId: newFrameId } : p)
        : [...paths]
    if (!frameChanged) return { paths: nextPaths, groups: nextGroups }
    // Images and texts under the group cross with it (#997): left behind,
    // they would point at a group in another Frame.
    const inMoved = (parentId: string | undefined) => parentId !== undefined && (parentId === a.id || descGroups.has(parentId))
    return {
        paths: nextPaths,
        groups: nextGroups,
        images: images.map(el => inMoved(el.parentId) ? { ...el, frameId: newFrameId } : el),
        texts: texts.map(t => inMoved(t.parentId) ? { ...t, frameId: newFrameId } : t),
    }
}

/** A new group's children, by kind. Paths and groups always; images and
 *  texts optional, so an older action replays unchanged. */
export interface VectorGroupChildren {
    childPathIds: string[]
    childGroupIds: string[]
    childImageIds?: string[]
    childTextIds?: string[]
}

/** Every item of the Frame in paint order (a group before its children),
 *  with the parent and order it has now. */
function frameItemsInPaintOrder(frameId: string, lists: Required<VectorAnnoState>): Map<string, { rank: number; parentId?: string; order: number }> {
    const out = new Map<string, { rank: number; parentId?: string; order: number }>()
    const walk = (nodes: readonly FrameTreeNode[], parentId: string | undefined) => {
        for (const n of nodes) {
            out.set(n.id, { rank: out.size, parentId, order: n.order })
            if (n.kind === "group") walk(n.children, n.id)
        }
    }
    walk(buildFrameTree(frameId, lists.paths, lists.groups, lists.images, lists.texts), undefined)
    return out
}

/** Children keep their stacking, whatever their kind: ordered by paint
 *  order, not by list position. Ids not in the group's Frame follow, in
 *  list order. */
export function applyCreateVectorGroup(
    paths: readonly VectorPath[],
    groups: readonly VectorGroup[],
    a: { group: VectorGroup } & VectorGroupChildren,
    images: readonly FrameImageElement[] = [],
    texts: readonly TextObject[] = [],
): Required<VectorAnnoState> {
    const lists = { paths: [...paths], groups: [...groups], images: [...images], texts: [...texts] }
    const ranks = frameItemsInPaintOrder(a.group.frameId, lists)
    const ids = [...a.childPathIds, ...a.childGroupIds, ...(a.childImageIds ?? []), ...(a.childTextIds ?? [])]
    const sorted = ids.map((id, i) => ({ id, key: ranks.get(id)?.rank ?? ranks.size + i })).sort((x, y) => x.key - y.key)
    const order = new Map(sorted.map((e, i) => [e.id, i]))
    const into = <T extends { id: string }>(x: T): T => order.has(x.id)
        ? { ...x, parentId: a.group.id, frameId: a.group.frameId, order: order.get(x.id)! }
        : x
    return {
        paths: lists.paths.map(into),
        groups: [...lists.groups.map(into), a.group],
        images: lists.images.map(into),
        texts: lists.texts.map(into),
    }
}

/** Cmd+G and Contents' Group (Figma's): the selected items wrapped in a new
 *  group that takes the front-most one's place. An item inside another
 *  selected group stays in it. Null: nothing of a Frame is selected;
 *  "frames": the items are in two Frames. */
export function groupSelection(
    lists: Required<VectorAnnoState>,
    ids: ReadonlySet<string>,
    make: { id: string; name: string },
): ({ group: VectorGroup } & Required<VectorGroupChildren>) | "frames" | null {
    type Kind = "path" | "group" | "image" | "text"
    const found: { kind: Kind; id: string; frameId: string }[] = []
    const add = (kind: Kind, items: readonly { id: string; frameId?: string | null }[]) => {
        for (const x of items) if (ids.has(x.id) && x.frameId) found.push({ kind, id: x.id, frameId: x.frameId })
    }
    add("path", lists.paths); add("group", lists.groups); add("image", lists.images); add("text", lists.texts)
    const frames = new Set(found.map(x => x.frameId))
    if (frames.size === 0) return null
    if (frames.size > 1) return "frames"
    const frameId = found[0].frameId
    const ranks = frameItemsInPaintOrder(frameId, lists)
    // An item under a selected group goes with that group.
    const groupParent = new Map(lists.groups.map(g => [g.id, g.parentId]))
    const underSelected = (id: string) => {
        const seen = new Set<string>()
        for (let p = ranks.get(id)?.parentId; p !== undefined && !seen.has(p); p = groupParent.get(p)) {
            if (ids.has(p)) return true
            seen.add(p)
        }
        return false
    }
    const items = found.filter(x => ranks.has(x.id) && !underSelected(x.id))
        .sort((x, y) => ranks.get(x.id)!.rank - ranks.get(y.id)!.rank)
    if (items.length === 0) return null
    const front = ranks.get(items[items.length - 1].id)!
    const group: VectorGroup = { id: make.id, frameId, order: front.order, name: make.name, ...(front.parentId !== undefined ? { parentId: front.parentId } : {}) }
    const of = (kind: Kind) => items.filter(x => x.kind === kind).map(x => x.id)
    return { group, childPathIds: of("path"), childGroupIds: of("group"), childImageIds: of("image"), childTextIds: of("text") }
}

/** Children move up to the group's parent. */
/** Every member kind moves up a level: a text or image left pointing at the
 *  dropped group would be a dangling parentId (#987). */
export function applyUngroupVectorGroup(
    paths: readonly VectorPath[],
    groups: readonly VectorGroup[],
    groupId: string,
    images: readonly FrameImageElement[] = [],
    texts: readonly TextObject[] = [],
): Required<VectorAnnoState> {
    const g = groups.find(x => x.id === groupId)
    if (!g) return { paths: [...paths], groups: [...groups], images: [...images], texts: [...texts] }
    const moveUp = g.parentId
    const reparent = <T extends { parentId?: string }>(x: T): T => {
        if (x.parentId !== groupId) return x
        const rest = { ...x }
        if (moveUp === undefined) delete rest.parentId
        else rest.parentId = moveUp
        return rest
    }
    return {
        paths: paths.map(reparent),
        groups: groups.filter(x => x.id !== groupId).map(reparent),
        images: images.map(reparent),
        texts: texts.map(reparent),
    }
}

/** Delete a group and everything in it: subgroups (their masks go with
 *  them), paths, images and text (#987, the Contents row's ✕). */
export function applyRemoveVectorGroup(
    paths: readonly VectorPath[],
    groups: readonly VectorGroup[],
    groupIds: string | readonly string[],
    images: readonly FrameImageElement[] = [],
    texts: readonly TextObject[] = [],
): Required<VectorAnnoState> {
    const named = new Set(typeof groupIds === "string" ? [groupIds] : groupIds)
    const gone = new Set(groups.filter(g => named.has(g.id)).map(g => g.id))
    for (let grew = gone.size > 0; grew;) {
        grew = false
        for (const g of groups) {
            if (!gone.has(g.id) && g.parentId !== undefined && gone.has(g.parentId)) { gone.add(g.id); grew = true }
        }
    }
    const keep = <T extends { parentId?: string }>(x: T) => x.parentId === undefined || !gone.has(x.parentId)
    return {
        paths: paths.filter(keep),
        groups: groups.filter(g => !gone.has(g.id)),
        images: images.filter(keep),
        texts: texts.filter(keep),
    }
}

export function applySetVectorGroupProps(
    groups: readonly VectorGroup[],
    a: { groupId: string; name?: string; visible?: boolean; locked?: boolean; collapsed?: boolean; transform?: VectorGroupTransform | null },
): VectorGroup[] {
    return groups.map(g => {
        if (g.id !== a.groupId) return g
        const rest = { ...g }
        if (a.name !== undefined) rest.name = a.name
        if (a.visible !== undefined) rest.visible = a.visible
        if (a.locked !== undefined) rest.locked = a.locked
        if (a.collapsed !== undefined) rest.collapsed = a.collapsed
        // null clears to identity (stored ABSENT, as before #993). An
        // identity with a moved pivot stays: the pivot is the user's.
        if (a.transform === null) delete rest.transform
        else if (a.transform) rest.transform = a.transform
        return rest
    })
}

// Re-expression (#993, docs/frame-hierarchy-design.md, Editing)
//
// Every structural edit keeps every element where it is on screen. A
// membership op (reparent, group, ungroup) changes an element's chain from
// C_before to C_after; the element is re-expressed by P = C_after^-1 C_before,
// Frame-local, at the playhead: a path's anchors exactly, an image's or a
// text's frame by its nearest TRS, a group's rest transform (its subtree then
// needs nothing). Its own keys are conjugated by the same P (P A P^-1), so
// it stays put at every time; that is exact while P is a similarity and its
// own scale uniform, and nearest otherwise. A pivot-less track gets the pivot
// it turned about, so moving a member out of a turning group cannot shift
// the group's pivot under the others. Opacity is kept the same way (#998):
// an element's rest opacity, or a group's, takes the change in its
// ancestors' opacity at the playhead, up to 1 (a member moved into a faded
// group from a clear one can be no brighter than its rest). An element that
// changes Frame goes through reexpressAcrossFrames (#997), below.

type Lists = { paths: readonly VectorPath[]; groups: readonly VectorGroup[]; images: readonly FrameImageElement[]; texts: readonly TextObject[] }
type Point = { x: number; y: number }

const linear = (m: Affine): Affine => [m[0], m[1], m[2], m[3], 0, 0]
const conjugate = (p: Affine, m: Affine): Affine => affineMultiply(affineMultiply(p, m), affineInvert(p))

/** A TRS about a pivot conjugated by P, split about P(pivot). */
function conjugateTRS<T extends FrameStateTransform>(t: T, p: Affine): T {
    const pivot = affineApply(p, t.pivot.x, t.pivot.y)
    const { trs } = affineToPivotTRS(conjugate(p, trsAffine(t)), pivot)
    return { ...t, pivot: trs.pivot, translate: trs.translate, scale: trs.scale, rotation: trs.rotation }
}

/** A path's stored anchors once what it draws takes `m`, its rest turn kept. */
/** A path under `m` (world), into `out`: its turn goes into the rest
 *  rotation and the rest into its anchors (bakePathAffine), so its angle
 *  reads relative to its new parent, as in Figma. On the board, which has
 *  no box to show an angle, the whole turn bakes. The new rotation, for
 *  its keys. */
function mapPath(out: Reexpression, path: VectorPath, m: Affine, onBoard = false): number | undefined {
    const r = onBoard ? { anchors: affineAnchors(restDrawnAnchors(path), m), rotation: undefined } : bakePathAffine(path, m)
    ;(out.paths ??= {})[path.id] = r.anchors
    if (r.rotation !== path.rotation) (out.pathRotations ??= {})[path.id] = r.rotation ?? null
    return r.rotation
}

/** A member's or group's own keys under P: the pivot mapped, translate keys
 *  and morph deltas by P's linear part; rotation and scale keys as they are.
 *  A path's morph deltas sit under its rest turn, `rest` before and
 *  `restAfter` after, so they take R'^-1 L R. */
function conjugateTrack(tr: MemberKeyTracks, p: Affine, pivot: Point | undefined, rest = 0, restAfter = rest): MemberKeyTracks {
    const l = linear(p)
    const out: MemberKeyTracks = { ...tr }
    const from = tr.pivot ?? pivot
    if (from) out.pivot = affineApply(p, from.x, from.y)
    if (tr.translate) out.translate = tr.translate.map(k => ({ ...k, v: affineApplyVector(l, k.v.x, k.v.y) }))
    const turn = (a: number) => trsAffine({ pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: a })
    const morph = rest || restAfter ? affineMultiply(affineMultiply(affineInvert(turn(restAfter)), l), turn(rest)) : l
    if (tr.anchors) out.anchors = tr.anchors.map(k => ({ ...k, v: affineAnchors(k.v, morph) }))
    return out
}

/** The factor that keeps an element's drawn opacity when its ancestors' goes
 *  from `before` to `after`; 1 under a chain that hides it (nothing can). */
function opacityCarry(before: number, after: number): number {
    const k = after > 0 ? before / after : 1
    return Math.abs(k - 1) < 1e-9 ? 1 : k
}

const hasTransformKeys = (tr: MemberKeyTracks | undefined) => !!tr && ((tr.translate?.length ?? 0) + (tr.scale?.length ?? 0) + (tr.rotation?.length ?? 0) > 0)

function depthOf(index: GroupIndex, id: string): number {
    let d = 0
    const seen = new Set<string>()
    for (let g = index.get(id); g?.parentId !== undefined && index.has(g.parentId) && !seen.has(g.id); g = index.get(g.parentId)) { seen.add(g.id); d++ }
    return d
}

/** A Frame at its playhead, as the board draws it: members and groups
 *  resolved with the shared pivot rule (frameGroupResolveInputs,
 *  frame-hierarchy). */
interface FrameAtPlayhead {
    node: GraphNode
    params: VectorFrameParams
    index: GroupIndex
    resolved: ReadonlyMap<string, ChainResolved> | undefined
    groupPivots: Map<string, Point>
    memberPivots: Map<string, Point>
}

function frameAtPlayhead(frame: GraphNode, lists: Lists): FrameAtPlayhead {
    const fid = frame.id
    const own = <T extends { frameId?: string }>(xs: readonly T[]) => xs.filter(x => x.frameId === fid)
    const params = (frame.params ?? {}) as unknown as VectorFrameParams
    const members = computeFrameMembers(frame, lists.paths, lists.groups, lists.images, lists.texts)
    const parentOf = new Map<string, string | undefined>([...own(lists.paths), ...own(lists.images), ...own(lists.texts)].map(e => [e.id, e.parentId]))
    const { groupIds, pivots: groupPivots } = frameGroupResolveInputs(fid, lists.groups, members, parentOf)
    const memberPivots = new Map<string, Point>()
    for (const m of members) if (m.id && m.pivot) memberPivots.set(m.id, m.pivot)
    const pivots = new Map<string, Point>([...memberPivots, ...groupPivots])
    const resolved: ReadonlyMap<string, ChainResolved> | undefined = resolveFrameAnimation(params, {
        time: 0, playing: false, elementIds: [...memberPivots.keys(), ...groupIds], pivots, groupIds: new Set(groupIds),
    })
    return { node: frame, params, index: groupIndex(own(lists.groups)), resolved, groupPivots, memberPivots }
}

/**
 * The re-expression `after` needs to look exactly like `before` in `frame`
 * at its playhead: `after` is `before` with only membership changed (the
 * pure op's result). Empty when the Frame has no transformed or animated
 * group, so such an edit is exactly what it was before #993.
 */
export function reexpressStructure(frame: GraphNode, before: Lists, after: Lists): Reexpression {
    const fid = frame.id
    const own = <T extends { frameId?: string }>(xs: readonly T[]) => xs.filter(x => x.frameId === fid)
    const bGroups = own(before.groups)
    if (bGroups.length === 0) return {}
    const { params, resolved, groupPivots, memberPivots } = frameAtPlayhead(frame, before)
    if (!frameHasGroupTransforms(bGroups, resolved)) return {}

    const out: Reexpression = {}
    const ox = frame.x, oy = frame.y
    const bIndex = groupIndex(bGroups)
    const chainBefore = (parentId: string | undefined) => parentChainAffine(bIndex, parentId, resolved)
    const opacityBefore = (parentId: string | undefined) => parentChainOpacity(bIndex, parentId, resolved)
    let tracks = { ...(params.keyframes?.tracks ?? {}) }
    let states = params.states
    let paramsChanged = false
    const reexpressKeys = (id: string, p: Affine, pivot: Point | undefined, rest?: number, restAfter?: number) => {
        const tr = tracks[id]
        if (tr && (hasTransformKeys(tr) || (tr.anchors?.length ?? 0) > 0)) { tracks[id] = conjugateTrack(tr, p, pivot, rest, restAfter ?? rest); paramsChanged = true }
        if (states?.some(st => st.overrides[id]?.transform)) {
            states = states.map(st => {
                const o = st.overrides[id]
                return o?.transform ? { ...st, overrides: { ...st.overrides, [id]: { ...o, transform: conjugateTRS(o.transform, p) } } } : st
            })
            paramsChanged = true
        }
    }

    // Groups outermost first: a group's new rest is in place before its
    // children read their chain through it.
    const aGroups = own(after.groups).map(g => ({ ...g }))
    const aIndex = () => groupIndex(aGroups)
    const order = [...aGroups].sort((x, y) => depthOf(aIndex(), x.id) - depthOf(aIndex(), y.id))
    for (const g of order) {
        const was = bGroups.find(x => x.id === g.id)
        if (!was) continue
        const p = affineMultiply(affineInvert(parentChainAffine(aIndex(), g.parentId, resolved)), chainBefore(was.parentId))
        const k = opacityCarry(opacityBefore(was.parentId), parentChainOpacity(aIndex(), g.parentId, resolved))
        const moves = !isIdentityAffine(p)
        if (!moves && k === 1) continue
        const pivot = was.transform?.pivot ?? groupPivots.get(g.id) ?? { x: 0, y: 0 }
        const opacity = Math.min(1, (was.transform?.opacity ?? 1) * k)
        let next: VectorGroupTransform
        if (moves) {
            const rest = was.transform ? trsAffine(was.transform) : IDENTITY_AFFINE
            const { trs } = affineToPivotTRS(affineMultiply(p, rest), affineApply(p, pivot.x, pivot.y))
            next = { ...trs, opacity }
        } else {
            next = { ...(was.transform ?? { pivot, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 }), opacity }
        }
        const at = aGroups.findIndex(x => x.id === g.id)
        aGroups[at] = { ...aGroups[at], transform: next }
        ;(out.groups ??= {})[g.id] = next
        if (moves) reexpressKeys(g.id, p, groupPivots.get(g.id))
    }
    const finalIndex = aIndex()
    const moveOf = (id: string, beforeParent: string | undefined, afterParent: string | undefined): Affine | null => {
        const p = affineMultiply(affineInvert(parentChainAffine(finalIndex, afterParent, resolved)), chainBefore(beforeParent))
        return isIdentityAffine(p) ? null : p
    }
    const carryOpacity = (id: string, was: { opacity?: number }, beforeParent: string | undefined, afterParent: string | undefined) => {
        const k = opacityCarry(opacityBefore(beforeParent), parentChainOpacity(finalIndex, afterParent, resolved))
        if (k === 1) return
        const v = Math.min(1, (was.opacity ?? 1) * k)
        if (v !== (was.opacity ?? 1)) (out.opacities ??= {})[id] = v
    }
    // Frame-local P on stored (world) values: conjugate by the Frame origin.
    const toStored = (p: Affine): Affine => affineMultiply(affineMultiply([1, 0, 0, 1, ox, oy], p), [1, 0, 0, 1, -ox, -oy])

    for (const path of own(after.paths)) {
        const was = before.paths.find(x => x.id === path.id)
        if (!was || was.frameId !== fid) continue
        carryOpacity(path.id, was, was.parentId, path.parentId)
        const p = moveOf(path.id, was.parentId, path.parentId)
        if (!p) continue
        const turned = mapPath(out, was, toStored(p))
        reexpressKeys(path.id, p, memberPivots.get(path.id), was.rotation ?? 0, turned ?? 0)
    }
    for (const el of own(after.images)) {
        const was = before.images.find(x => x.id === el.id)
        if (!was || was.frameId !== fid) continue
        carryOpacity(el.id, was, was.parentId, el.parentId)
        const p = moveOf(el.id, was.parentId, el.parentId)
        if (!p) continue
        // The unit square at the origin to the drawn rect, then P.
        const frameOf = trsAffine({ pivot: { x: 0, y: 0 }, translate: { x: was.x - ox + was.width / 2, y: was.y - oy + was.height / 2 }, scale: { x: was.flipX ? -was.width : was.width, y: was.height }, rotation: was.rotation ?? 0 })
        const { trs } = affineToPivotTRS(affineMultiply(p, frameOf), { x: 0, y: 0 })
        const w = Math.abs(trs.scale.x), h = Math.abs(trs.scale.y)
        // A mirrored group leaves the mirror on the image.
        const { flipX, rotation } = flipFromScale(trs.scale.x, trs.scale.y, trs.rotation)
        ;(out.images ??= {})[el.id] = { x: trs.translate.x + ox - w / 2, y: trs.translate.y + oy - h / 2, width: w, height: h, rotation, flipX }
        reexpressKeys(el.id, p, memberPivots.get(el.id))
    }
    for (const t of own(after.texts)) {
        const was = before.texts.find(x => x.id === t.id)
        if (!was || was.frameId !== fid) continue
        carryOpacity(t.id, was, was.parentId, t.parentId)
        const p = moveOf(t.id, was.parentId, t.parentId)
        if (!p) continue
        const frameOf = trsAffine({ pivot: { x: 0, y: 0 }, translate: { x: was.x - ox, y: was.y - oy }, scale: { x: was.flipX ? -1 : 1, y: 1 }, rotation: ((was.rotation ?? 0) * Math.PI) / 180 })
        const { trs } = affineToPivotTRS(affineMultiply(p, frameOf), { x: 0, y: 0 })
        const k = Math.sqrt(Math.abs(trs.scale.x * trs.scale.y))
        const turn = flipFromScale(trs.scale.x, trs.scale.y, trs.rotation)
        const next: NonNullable<Reexpression["texts"]>[string] = { x: trs.translate.x + ox, y: trs.translate.y + oy, rotation: (turn.rotation * 180) / Math.PI, fontSize: was.fontSize * k, flipX: turn.flipX }
        if (was.maxWidth !== undefined) next.maxWidth = was.maxWidth * Math.abs(trs.scale.x)
        ;(out.texts ??= {})[t.id] = next
        reexpressKeys(t.id, p, memberPivots.get(t.id))
    }

    // A group that is gone takes its own keys with it.
    for (const g of bGroups) {
        if (aGroups.some(x => x.id === g.id)) continue
        if (tracks[g.id]) { const { [g.id]: _gone, ...rest } = tracks; tracks = rest; paramsChanged = true; out.droppedKeys = true }
        if (states?.some(st => st.overrides[g.id])) {
            states = states.map(st => { const { [g.id]: _gone, ...rest } = st.overrides; return { ...st, overrides: rest } })
            paramsChanged = true
            out.droppedKeys = true
        }
    }
    // A turning group with no stored pivot turns about its members' box;
    // pin the one it turned about, so a member leaving cannot move the rest.
    for (const g of aGroups) {
        const tr = tracks[g.id]
        if (!tr || tr.pivot || !hasTransformKeys(tr)) continue
        const pv = groupPivots.get(g.id)
        if (pv) { tracks[g.id] = { ...tr, pivot: pv }; paramsChanged = true }
    }

    if (paramsChanged) {
        const next: VectorFrameParams = { ...params }
        if (params.keyframes) next.keyframes = { ...params.keyframes, tracks }
        if (states) next.states = states
        out.frameParams = next
    }
    return out
}

/** A member with its rest opacity set (#998): clamped to 0..1, and 1 stored
 *  as absent, so it serialises like a member that never had one. */
export function withRestOpacity<T extends { opacity?: number }>(m: T, opacity: number): T {
    const v = Math.max(0, Math.min(1, opacity))
    if (v === 1) { const { opacity: _clear, ...rest } = m; return rest as T }
    return { ...m, opacity: v }
}

// Moves between Frames (#997)
//
// A group, path, image or text that changes Frame (or leaves a Frame for the
// board, or joins one from it) keeps where it is on screen at the old
// Frame's playhead. The top of what moved is mapped by the change in its
// WORLD chain, P = Wb^-1 Wa with W = O C O^-1 (O the Frame's origin, C the
// parent chain at its playhead); stored values are world, so P applies to
// them as it is, and a group's Frame-local rest becomes Q R D^-1, with
// Q = Ob^-1 P Oa (old Frame-local to new) and D = Ob^-1 Oa (the shift between
// the two origins). Everything below a moved group keeps its chain, so its
// Frame-local values (rest pivots, key pivots) only shift by D.
// Keys: when both Frames are in Keyframes mode they move with it, conjugated
// by the same maps, times as they are (a key past the new Frame's end is kept
// and counted). Otherwise the old Frame's playhead pose is baked in and the
// keys and state overrides are dropped.

type Movable = { id: string; frameId?: string; parentId?: string }

/** True when an element or group in `after` is in a different Frame (or on
 *  the board) than in `before`. */
export function movesAcrossFrames(before: Lists, after: Lists): boolean {
    const moved = (b: readonly Movable[], a: readonly Movable[]) => a.some(x => {
        const w = b.find(y => y.id === x.id)
        return !!w && (w.frameId ?? undefined) !== (x.frameId ?? undefined)
    })
    return moved(before.paths, after.paths) || moved(before.groups, after.groups) || moved(before.images, after.images) || moved(before.texts, after.texts)
}

/** The re-expression for any membership edit: a move between Frames, or a
 *  structural edit within `frame`. */
export function reexpressEdit(nodes: readonly GraphNode[], frame: GraphNode | undefined, before: Lists, after: Lists): Reexpression {
    if (movesAcrossFrames(before, after)) return reexpressAcrossFrames(nodes, before, after)
    return frame ? reexpressStructure(frame, before, after) : {}
}

const translateAffine = (x: number, y: number): Affine => [1, 0, 0, 1, x, y]

/** An image's stored rect and turn under a world affine (nearest TRS). */
function mapImage(el: FrameImageElement, m: Affine): NonNullable<Reexpression["images"]>[string] {
    const unit = trsAffine({ pivot: { x: 0, y: 0 }, translate: { x: el.x + el.width / 2, y: el.y + el.height / 2 }, scale: { x: el.flipX ? -el.width : el.width, y: el.height }, rotation: el.rotation ?? 0 })
    const { trs } = affineToPivotTRS(affineMultiply(m, unit), { x: 0, y: 0 })
    const w = Math.abs(trs.scale.x), h = Math.abs(trs.scale.y)
    const { flipX, rotation } = flipFromScale(trs.scale.x, trs.scale.y, trs.rotation)
    return { x: trs.translate.x - w / 2, y: trs.translate.y - h / 2, width: w, height: h, rotation, flipX }
}

/** A text's origin, turn and size under a world affine (nearest TRS). */
function mapText(t: TextObject, m: Affine): NonNullable<Reexpression["texts"]>[string] {
    const at = trsAffine({ pivot: { x: 0, y: 0 }, translate: { x: t.x, y: t.y }, scale: { x: t.flipX ? -1 : 1, y: 1 }, rotation: ((t.rotation ?? 0) * Math.PI) / 180 })
    const { trs } = affineToPivotTRS(affineMultiply(m, at), { x: 0, y: 0 })
    const k = Math.sqrt(Math.abs(trs.scale.x * trs.scale.y))
    const turn = flipFromScale(trs.scale.x, trs.scale.y, trs.rotation)
    const next: NonNullable<Reexpression["texts"]>[string] = { x: trs.translate.x, y: trs.translate.y, rotation: (turn.rotation * 180) / Math.PI, fontSize: t.fontSize * k, flipX: turn.flipX }
    if (t.maxWidth !== undefined) next.maxWidth = t.maxWidth * Math.abs(trs.scale.x)
    return next
}

/** Keys of every channel later than `end` seconds. */
function keysPast(tr: MemberKeyTracks, end: number): number {
    let n = 0
    for (const v of Object.values(tr)) if (Array.isArray(v)) for (const k of v as { t: number }[]) if (k.t > end + 1e-9) n++
    return n
}

/** The pivot-less turning groups among `ids`, pinned to the pivot they turn
 *  about now, so a member joining or leaving cannot move the others. */
function pinPivots(tracks: Record<string, MemberKeyTracks>, ids: readonly string[], pivots: ReadonlyMap<string, Point>): boolean {
    let changed = false
    for (const id of ids) {
        const tr = tracks[id]
        const pv = pivots.get(id)
        if (!tr || tr.pivot || !hasTransformKeys(tr) || !pv) continue
        tracks[id] = { ...tr, pivot: pv }
        changed = true
    }
    return changed
}

type MoveKind = "path" | "image" | "text" | "group"

/** The membership half of a board drop that changes Frame (#997): each item
 *  to the top level of its Frame, its order kept, a group's subtree with it.
 *  Images and groups only exist inside Frames, so one sent to the board stays. */
export function moveItemsToFrames(lists: Required<VectorAnnoState>, items: readonly { kind: MoveKind; id: string; frameId: string | null }[]): Required<VectorAnnoState> {
    let r = lists
    for (const it of items) {
        if (it.frameId === null && (it.kind === "image" || it.kind === "group")) continue
        const list: readonly (Movable & { order?: number })[] = it.kind === "path" ? r.paths : it.kind === "image" ? r.images : it.kind === "text" ? r.texts : r.groups
        const was = list.find(x => x.id === it.id)
        if (!was || ((was.frameId ?? null) === it.frameId && was.parentId === undefined)) continue
        const next = applyReparentVectorItem(r.paths, r.groups, { kind: it.kind, id: it.id, parentId: null, frameId: it.frameId, order: was.order ?? 0 }, r.images, r.texts)
        r = { paths: next.paths, groups: next.groups, images: next.images ?? r.images, texts: next.texts ?? r.texts }
    }
    return r
}
type Moved = Map<string, { kind: MoveKind; was: Movable; now: Movable }>

/**
 * The re-expression a move between Frames needs (#997): `after` is `before`
 * with only membership changed. What moved is taken a pair of Frames (old,
 * new; the board is a Frame of its own) at a time, each Frame's params
 * carried from one pair to the next. Every top item gets its new values, so
 * the result alone places it. Empty when nothing changed Frame.
 */
export function reexpressAcrossFrames(nodes: readonly GraphNode[], before: Lists, after: Lists): Reexpression {
    const moved: Moved = new Map()
    const scan = (kind: MoveKind, b: readonly Movable[], a: readonly Movable[]) => {
        for (const x of a) {
            const w = b.find(y => y.id === x.id)
            if (w && (w.frameId ?? undefined) !== (x.frameId ?? undefined)) moved.set(x.id, { kind, was: w, now: x })
        }
    }
    scan("path", before.paths, after.paths)
    scan("image", before.images, after.images)
    scan("text", before.texts, after.texts)
    scan("group", before.groups, after.groups)
    if (moved.size === 0) return {}
    const pairs = new Map<string, { fromId: string | undefined; toId: string | undefined }>()
    for (const m of moved.values()) pairs.set(`${m.was.frameId ?? ""}\u0000${m.now.frameId ?? ""}`, { fromId: m.was.frameId, toId: m.now.frameId })
    const params = new Map<string, VectorFrameParams>()
    const out: Reexpression = {}
    for (const { fromId, toId } of pairs.values()) {
        const part: Moved = new Map([...moved].filter(([, m]) => m.was.frameId === fromId && m.now.frameId === toId))
        const r = reexpressPair(nodes, before, moved, part, fromId, toId, params)
        for (const key of ["paths", "pathRotations", "images", "texts", "groups", "opacities"] as const) {
            if (r[key]) (out as Record<string, unknown>)[key] = { ...(out[key] ?? {}), ...r[key] }
        }
        if (r.droppedKeys) out.droppedKeys = true
        if (r.keysPastEnd) out.keysPastEnd = (out.keysPastEnd ?? 0) + r.keysPastEnd
    }
    if (params.size > 0) out.frameParamsById = Object.fromEntries(params)
    return out
}

/** One (old Frame, new Frame) pair of a move; `params` holds each touched
 *  Frame's params so far, and takes this pair's. */
function reexpressPair(
    nodes: readonly GraphNode[], before: Lists, moved: Moved, part: Moved,
    fromId: string | undefined, toId: string | undefined, params: Map<string, VectorFrameParams>,
): Reexpression {
    const frameNode = (id: string | undefined) => (id ? nodes.find(n => n.id === id && n.type === "vectorFrame") : undefined)
    const fromNode = frameNode(fromId), toNode = frameNode(toId)
    // Both Frames as they were: the new one before anything joins it, so its
    // own groups resolve (and pin) as they drew.
    const A = fromNode ? frameAtPlayhead(fromNode, before) : null
    const B = toNode ? frameAtPlayhead(toNode, before) : null
    const Oa = A ? translateAffine(A.node.x, A.node.y) : IDENTITY_AFFINE
    const Ob = B ? translateAffine(B.node.x, B.node.y) : IDENTITY_AFFINE
    const OaInv = affineInvert(Oa), ObInv = affineInvert(Ob)
    const D = affineMultiply(ObInv, Oa)
    const worldA = (parentId: string | undefined) => (A ? affineMultiply(affineMultiply(Oa, parentChainAffine(A.index, parentId, A.resolved)), OaInv) : IDENTITY_AFFINE)
    const worldB = (parentId: string | undefined) => (B ? affineMultiply(affineMultiply(Ob, parentChainAffine(B.index, parentId, B.resolved)), ObInv) : IDENTITY_AFFINE)
    const carry = !!A && !!B && frameAnimationMode(A.params) === "keyframes" && frameAnimationMode(B.params) === "keyframes"
    /** An element's own animation at the old playhead, in world terms. */
    const ownAnim = (id: string): Affine => {
        const t = A?.resolved?.get(id)?.transform
        return t ? affineMultiply(affineMultiply(Oa, trsAffine(t)), OaInv) : IDENTITY_AFFINE
    }
    const isTop = (m: { now: Movable }) => m.now.parentId === undefined || moved.get(m.now.parentId)?.kind !== "group"
    // Opacity as a reparent carries it (#998): the top takes the change in its
    // ancestors' fade, up to 1; dropped keys leave their fade in the rest.
    const fadeA = (parentId: string | undefined) => (A ? parentChainOpacity(A.index, parentId, A.resolved) : 1)
    const fadeB = (parentId: string | undefined) => (B ? parentChainOpacity(B.index, parentId, B.resolved) : 1)
    const ownFade = (id: string) => (carry ? 1 : (A?.resolved?.get(id)?.opacity ?? 1))

    const out: Reexpression = {}
    const carried: Record<string, MemberKeyTracks> = {}
    const fromParams = A ? (params.get(A.node.id) ?? A.params) : undefined
    const fromTracks = { ...(fromParams?.keyframes?.tracks ?? {}) }
    let fromStates = fromParams?.states
    let fromChanged = false, removed = false

    for (const [id, m] of part) {
        // The map for this item's stored values, and for its Frame-local keys.
        let world: Affine, local: Affine
        const k = isTop(m) ? opacityCarry(fadeA(m.was.parentId), fadeB(m.now.parentId)) : 1
        if (isTop(m)) {
            const p = affineMultiply(affineInvert(worldB(m.now.parentId)), worldA(m.was.parentId))
            world = p
            local = affineMultiply(affineMultiply(ObInv, p), Oa)
        } else {
            world = IDENTITY_AFFINE
            local = D
        }
        if (m.kind === "group") {
            const g = before.groups.find(x => x.id === id)!
            const restM = g.transform ? trsAffine(g.transform) : IDENTITY_AFFINE
            // Dropped keys leave their pose at the playhead in the rest.
            const step = carry ? restM : (A ? groupAffine(g, A.resolved) : restM)
            const next = affineMultiply(affineMultiply(local, step), affineInvert(D))
            const pivot = g.transform?.pivot ?? A?.groupPivots.get(id) ?? { x: 0, y: 0 }
            const at = affineApply(D, pivot.x, pivot.y)
            const fade = Math.min(1, (g.transform?.opacity ?? 1) * ownFade(id) * k)
            if (isTop(m) || g.transform || !isIdentityAffine(next) || fade !== 1) {
                const { trs } = affineToPivotTRS(next, at)
                ;(out.groups ??= {})[id] = { ...trs, opacity: fade }
            }
            if (carry && fromTracks[id]) carried[id] = conjugateTrack(fromTracks[id], local, A?.groupPivots.get(id))
        } else {
            const bake = carry ? IDENTITY_AFFINE : ownAnim(id)
            const map = affineMultiply(world, bake)
            if (isTop(m) || !isIdentityAffine(map)) {
                if (m.kind === "path") {
                    mapPath(out, before.paths.find(x => x.id === id)!, map, toId === undefined)
                } else if (m.kind === "image") {
                    ;(out.images ??= {})[id] = mapImage(before.images.find(x => x.id === id)!, map)
                } else {
                    ;(out.texts ??= {})[id] = mapText(before.texts.find(x => x.id === id)!, map)
                }
            }
            const was = (m.kind === "path" ? before.paths : m.kind === "image" ? before.images : before.texts).find(x => x.id === id) as { opacity?: number } | undefined
            const v = Math.min(1, (was?.opacity ?? 1) * ownFade(id) * k)
            if (Math.abs(v - (was?.opacity ?? 1)) > 1e-9) (out.opacities ??= {})[id] = v
            const rest = m.kind === "path" ? before.paths.find(x => x.id === id)?.rotation ?? 0 : 0
            const restAfter = m.kind === "path" && out.pathRotations && id in out.pathRotations ? out.pathRotations[id] ?? 0 : rest
            if (carry && fromTracks[id]) carried[id] = conjugateTrack(fromTracks[id], local, A?.memberPivots.get(id), rest, restAfter)
        }
        if (fromTracks[id]) { delete fromTracks[id]; fromChanged = true; removed = true }
        if (fromStates?.some(st => st.overrides[id])) {
            fromStates = fromStates.map(st => {
                if (!st.overrides[id]) return st
                const { [id]: _gone, ...rest } = st.overrides
                return { ...st, overrides: rest }
            })
            fromChanged = true
            removed = true
        }
    }

    // The groups a top item left, and the ones it joined: pinned, so their
    // other members turn exactly as before.
    const tops = [...part.values()].filter(isTop)
    const leftGroups = A ? [...new Set(tops.flatMap(m => (m.was.parentId ? [m.was.parentId, ...ancestorsIn(A.index, m.was.parentId)] : [])))] : []
    const joinedGroups = B ? [...new Set(tops.flatMap(m => (m.now.parentId ? [m.now.parentId, ...ancestorsIn(B.index, m.now.parentId)] : [])))] : []
    if (A && pinPivots(fromTracks, leftGroups, A.groupPivots)) fromChanged = true
    if (A && fromParams && fromChanged) {
        const next: VectorFrameParams = { ...fromParams }
        if (fromParams.keyframes) next.keyframes = { ...fromParams.keyframes, tracks: fromTracks }
        if (fromStates) next.states = fromStates
        params.set(A.node.id, next)
    }
    if (B) {
        const toParams = params.get(B.node.id) ?? B.params
        const toTracks = { ...(toParams.keyframes?.tracks ?? {}), ...carried }
        const pinned = pinPivots(toTracks, joinedGroups, B.groupPivots)
        if (Object.keys(carried).length > 0 || pinned) {
            params.set(B.node.id, { ...toParams, keyframes: { ...(toParams.keyframes ?? {}), tracks: toTracks } as VectorFrameParams["keyframes"] })
        }
        if (carry) {
            const end = frameAnimationDuration(B.params)
            const past = Object.values(carried).reduce((n, tr) => n + keysPast(tr, end), 0)
            if (past > 0) out.keysPastEnd = past
        }
    }
    if (removed && !carry) out.droppedKeys = true
    return out
}

/** A group's ancestors in `index`, nearest first (a cycle ends the walk). */
function ancestorsIn(index: GroupIndex, id: string): string[] {
    const out: string[] = []
    for (let p = index.get(id)?.parentId; p !== undefined && index.has(p) && !out.includes(p) && p !== id; p = index.get(p)!.parentId) out.push(p)
    return out
}

/** An image with its mirror set: false is stored as absent. */
export function withFlipX<T extends { flipX?: boolean }>(e: T, flipX: boolean | undefined): T {
    if (flipX === undefined) return e
    if (flipX) return { ...e, flipX: true }
    const { flipX: _clear, ...rest } = e
    return rest as T
}

/** `p` with its rest rotation from `r`, when the edit turned it. */
export function withPathRotation(p: VectorPath, r: Reexpression): VectorPath {
    if (!r.pathRotations || !(p.id in r.pathRotations)) return p
    const rotation = r.pathRotations[p.id]
    const next = { ...p, rotation: rotation ?? undefined }
    if (rotation === null) delete next.rotation
    return next
}

/** A re-expression onto the op's lists. */
export function applyReexpression(lists: Lists, r: Reexpression): { paths: VectorPath[]; groups: VectorGroup[]; images: FrameImageElement[]; texts: TextObject[] } {
    const fade = <T extends { id: string; opacity?: number }>(e: T): T => {
        const v = r.opacities?.[e.id]
        return v === undefined ? e : withRestOpacity(e, v)
    }
    return {
        paths: lists.paths.map(p => fade(withPathRotation(r.paths?.[p.id] ? { ...p, anchors: r.paths[p.id] } : p, r))),
        groups: lists.groups.map(g => r.groups?.[g.id] ? { ...g, transform: r.groups[g.id] } : g),
        images: lists.images.map(e => { const ri = r.images?.[e.id]; return fade(ri ? withFlipX({ ...e, ...ri }, ri.flipX) : e) }),
        texts: lists.texts.map(t => { const rt = r.texts?.[t.id]; return fade(rt ? withFlipX({ ...t, ...rt }, rt.flipX) : t) }),
    }
}
