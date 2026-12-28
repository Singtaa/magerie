// Contents' fields for a selected Frame GROUP (#993): X / Y (where its pivot
// is drawn, Frame space), W / H (frameMemberSize), Scale,
// Rotation, Opacity, and Pivot X / Y (the pivot in the group's own space,
// which moves without moving the drawing). Pure:
// VectorFramePopover renders, VectorFrameNode writes.
//
// What the fields show is the rest transform R composed with the animation A,
// which acts after R in the parent's space about where R put the pivot
// (pipeline-core groupAnimationPivot). Writes follow THE RULE: at the design
// the rest transform (setVectorGroupProps); at the playhead or in a later
// state the group's own track or override, by the member writers with the
// group's id: there W / H key the animation's scale per axis (#1010), while
// the rest transform keeps its turn on the Frame's axes. Pivot X / Y always
// edit the rest transform: a pivot is not keyed.

import type { VectorGroup, VectorGroupTransform } from "../../graph-model"
import type { VectorFrameParams } from "../../node-types"
import { frameToParentMatrix, frameToWorldMatrix, elementFrameBounds, type FrameScene } from "../../frame-hierarchy"
import { affineInvert, affineMultiply, affineApply, affineApplyVector, groupAnimationPivot } from "../../pipeline-core"
import { applyTransformation } from "../../lasso"
import {
    memberEditTarget, memberOverrideTransform, memberOpacity, translateMemberOverride, setMemberLinear, setMemberOpacity, animationParamWrite,
} from "./frameAnimation"
import type { VectorMemberAction } from "../types"
import { groupSize, resizeGroup, scaledSize, scaleForSize, alongOwnAxes } from "./frameMemberSize"

const DEG = 180 / Math.PI

export interface GroupFieldsSnapshot {
    groupId: string
    /** Frame space: where the pivot is drawn. */
    x: number
    y: number
    /** Degrees, unbounded. */
    rotation: number
    scale: { x: number; y: number }
    /** 0..1 */
    opacity: number
    /** The group's own space (its parent's, Frame-local): the stored pivot. */
    pivotX: number
    pivotY: number
    /** W and H: its content through the rest scale, and past the design
     *  through the animation's too. Absent past the design while the rest
     *  turn leaves the Frame's axes. */
    size?: { width: number; height: number }
}

/** Axis-aligned in the group's own space. */
export interface OwnBox { minX: number; minY: number; maxX: number; maxY: number }

export interface GroupFieldsPatch {
    x?: number
    y?: number
    rotation?: number
    /** Uniform factor. */
    scale?: number
    opacity?: number
    pivotX?: number
    pivotY?: number
    width?: number
    height?: number
}

export type GroupFieldsWrite =
    | { kind: "rest"; action: Extract<VectorMemberAction, { type: "setVectorGroupProps" }> }
    | { kind: "param"; paramKey: string; value: unknown }

interface GroupContext {
    group: VectorGroup
    params: VectorFrameParams
    rest: VectorGroupTransform
    /** Frame space to the group's parent space (Frame-local). */
    toParent: ReturnType<typeof affineInvert>
    editsBase: boolean
}

function context(scene: FrameScene, groupId: string): GroupContext | null {
    const group = scene.groups.find(g => g.id === groupId && g.frameId === scene.frame.id)
    if (!group) return null
    const params = (scene.frame.params ?? {}) as unknown as VectorFrameParams
    // frameToParentMatrix lands in stored (world) units; the group's values
    // are Frame-local, so take the Frame's own transform back off.
    const toParent = affineMultiply(affineInvert(frameToWorldMatrix(scene.frame)), frameToParentMatrix(scene, groupId))
    let rest = group.transform
    if (!rest) {
        // Identity until first set; its pivot is the bounds centre then.
        const b = elementFrameBounds(scene, groupId)
        if (!b) return null
        const c = affineApply(toParent, (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2)
        rest = { pivot: c, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, opacity: 1 }
    }
    return { group, params, rest, toParent, editsBase: memberEditTarget(params, groupId) === "base" }
}

export function groupFieldsSnapshot(scene: FrameScene, groupId: string): GroupFieldsSnapshot | null {
    const c = context(scene, groupId)
    if (!c) return null
    const { rest, params } = c
    const anim = c.editsBase ? undefined : memberOverrideTransform(params, groupId)
    const placed = { x: rest.pivot.x + rest.translate.x, y: rest.pivot.y + rest.translate.y }
    const drawn = anim ? applyTransformation(anim, placed) : placed
    const toFrame = affineInvert(c.toParent)
    const p = affineApply(toFrame, drawn.x, drawn.y)
    const animScale = anim?.scale ?? { x: 1, y: 1 }
    return {
        groupId,
        x: p.x,
        y: p.y,
        rotation: (rest.rotation + (anim?.rotation ?? 0)) * DEG,
        scale: { x: rest.scale.x * animScale.x, y: rest.scale.y * animScale.y },
        opacity: rest.opacity * (c.editsBase ? 1 : memberOpacity(params, groupId)),
        pivotX: rest.pivot.x,
        pivotY: rest.pivot.y,
        ...sizeOf(scene, groupId, rest, c.editsBase ? undefined : animScale),
    }
}

const IDENTITY = { pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 }

/** The group's content in its own space: drawn with it and every group
 *  above it at rest, where the own space is the Frame's. The design's
 *  drawing, no overrides. */
export function groupOwnBox(scene: FrameScene, groupId: string): OwnBox | null {
    const chain = new Set<string>()
    for (let id: string | undefined = groupId; id !== undefined && !chain.has(id); id = scene.groups.find(g => g.id === id)?.parentId) chain.add(id)
    const groups = scene.groups.map(g => chain.has(g.id) ? { ...g, transform: { ...IDENTITY, opacity: g.transform?.opacity ?? 1 } } : g)
    return elementFrameBounds({ ...scene, overrides: new Map(), groups }, groupId)
}

/** The nine points of a box a group's pivot dot snaps to: corners, edge
 *  middles, centre (frameSnapBounds' groupPivotTargets). */
export const PIVOT_POINTS = ["tl", "t", "tr", "l", "c", "r", "bl", "b", "br"] as const
export type PivotPoint = typeof PIVOT_POINTS[number]

export function groupPivotPoints(box: OwnBox): { key: PivotPoint; x: number; y: number }[] {
    const xs = [box.minX, (box.minX + box.maxX) / 2, box.maxX]
    const ys = [box.minY, (box.minY + box.maxY) / 2, box.maxY]
    return PIVOT_POINTS.map((key, i) => ({ key, x: xs[i % 3], y: ys[Math.floor(i / 3)] }))
}

/** The group's own space to Frame space, as it is drawn now: through its
 *  own transform and animation and every group above. Null for a group with
 *  nothing in it. */
export function groupOwnToFrame(scene: FrameScene, groupId: string): ReturnType<typeof affineInvert> | null {
    // Frame space to a child's stored space is Frame space to the group's
    // own space; Frame-local, as the group's values are.
    const child = [...scene.paths, ...scene.groups, ...scene.images, ...scene.texts].find(e => e.parentId === groupId)
    if (!child) return null
    return affineInvert(affineMultiply(affineInvert(frameToWorldMatrix(scene.frame)), frameToParentMatrix(scene, child.id)))
}

function sizeOf(scene: FrameScene, groupId: string, rest: VectorGroupTransform, anim?: { x: number; y: number }): Pick<GroupFieldsSnapshot, "size"> {
    if (anim && !alongOwnAxes(rest.rotation)) return {}
    const size = groupSize(scene, groupId, rest)
    return size ? { size: anim ? scaledSize(size, anim) : size } : {}
}

/** ONE write for the patch: the rest transform, or one Frame param. */
export function groupFieldsWrite(scene: FrameScene, groupId: string, patch: GroupFieldsPatch): GroupFieldsWrite | null {
    const c = context(scene, groupId)
    const s = groupFieldsSnapshot(scene, groupId)
    if (!c || !s) return null
    const { rest, params } = c
    const d = affineApplyVector(c.toParent, patch.x !== undefined ? patch.x - s.x : 0, patch.y !== undefined ? patch.y - s.y : 0)
    const movesPivot = patch.pivotX !== undefined || patch.pivotY !== undefined

    if (c.editsBase || movesPivot) {
        let next: VectorGroupTransform = { ...rest, translate: { x: rest.translate.x + d.x, y: rest.translate.y + d.y } }
        if (patch.rotation !== undefined) next = { ...next, rotation: patch.rotation / DEG }
        if (patch.scale !== undefined) next = { ...next, scale: { x: patch.scale, y: patch.scale } }
        if (patch.opacity !== undefined) next = { ...next, opacity: patch.opacity }
        if (movesPivot) next = movePivot(next, { x: patch.pivotX ?? next.pivot.x, y: patch.pivotY ?? next.pivot.y })
        if (c.editsBase && (patch.width !== undefined || patch.height !== undefined)) {
            const sized = resizeGroup(scene, groupId, next, { width: patch.width, height: patch.height })
            if (!sized) return null
            next = sized
        }
        return { kind: "rest", action: { type: "setVectorGroupProps", groupId, transform: next } }
    }

    const pivot = groupAnimationPivot(c.group.transform, rest.pivot)
    let next = params
    if (d.x !== 0 || d.y !== 0) next = translateMemberOverride(next, groupId, d.x, d.y)
    if (patch.rotation !== undefined) next = setMemberLinear(next, groupId, { rotation: patch.rotation / DEG - rest.rotation }, pivot)
    if (patch.scale !== undefined) {
        const k = { x: rest.scale.x === 0 ? 1 : patch.scale / rest.scale.x, y: rest.scale.y === 0 ? 1 : patch.scale / rest.scale.y }
        next = setMemberLinear(next, groupId, { scale: k }, pivot)
    }
    if ((patch.width !== undefined || patch.height !== undefined) && s.size) {
        const base = groupSize(scene, groupId, rest)
        const anim = memberOverrideTransform(next, groupId)?.scale ?? { x: 1, y: 1 }
        const k = base ? scaleForSize(base, anim, { width: patch.width, height: patch.height }) : null
        if (k) next = setMemberLinear(next, groupId, { scale: k }, pivot)
    }
    if (patch.opacity !== undefined) next = setMemberOpacity(next, groupId, rest.opacity > 0 ? Math.min(1, patch.opacity / rest.opacity) : 1)
    const w = animationParamWrite(params, next)
    return w ? { kind: "param", paramKey: w.paramKey, value: w.value } : null
}

/** A new pivot that leaves the drawing where it is: R S (x - p) + p + t is
 *  unchanged when t' = t + (R S - I)(p' - p). */
function movePivot(t: VectorGroupTransform, pivot: { x: number; y: number }): VectorGroupTransform {
    const dx = pivot.x - t.pivot.x, dy = pivot.y - t.pivot.y
    const cos = Math.cos(t.rotation), sin = Math.sin(t.rotation)
    const sx = dx * t.scale.x, sy = dy * t.scale.y
    const rx = sx * cos - sy * sin, ry = sx * sin + sy * cos
    return { ...t, pivot, translate: { x: t.translate.x + rx - dx, y: t.translate.y + ry - dy } }
}
