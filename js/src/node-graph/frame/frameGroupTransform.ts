// The group transform box (#993): where a selected group's box sits and how
// a box gesture becomes the group's rest transform (at base) or its
// animation override (a key at the playhead, a later state's override).
//
// Spaces. A group's CONTENT is what it holds with its own step and every
// ancestor's set to identity, in Frame space. The box's localRect is that
// content in world units (Frame space through the Frame's own transform F),
// and its transformation T maps the content to where it is drawn:
//     T = F * Anc * Step * F^-1     Step = A(g) * R(g)
// A gesture hands back T'; then Step' = Anc^-1 * F^-1 * T' * F.

import {
    affineMultiply, affineInvert, affineApply, trsAffine, affineToPivotTRS, groupIndex, parentChainAffine, groupAffine,
    groupAnimationPivot, IDENTITY_AFFINE,
} from "../../pipeline-core"
import type { Affine } from "../../pipeline-core"
import { frameElementsFrameBounds, frameToWorldMatrix } from "../../frame-hierarchy"
import type { FrameScene } from "../../frame-hierarchy"
import type { VectorGroupTransform } from "../../graph-model"
import type { FrameStateTransform } from "../../node-types"

export interface GroupBox {
    /** World units, axis-aligned: the content before the group moves it. */
    localRect: { minX: number; minY: number; maxX: number; maxY: number }
    /** World TRS drawing localRect where the group is (pivot = the group's
     *  pivot dot). */
    transformation: FrameStateTransform
    /** False when the composed transform skews (a squash above a turn): the
     *  box then shows the nearest TRS. */
    exact: boolean
}

/** Null for an empty or hidden group. `scene.overrides` should be what the
 *  board is drawing (live gestures merged in). */
export function groupBox(scene: FrameScene, groupId: string): GroupBox | null {
    const group = scene.groups.find(g => g.id === groupId && g.frameId === scene.frame.id)
    if (!group) return null
    const index = groupIndex(scene.groups.filter(g => g.frameId === scene.frame.id))
    const lineage = new Set([groupId, ...ancestorsOf(index, group.parentId)])
    // Content: the group and its ancestors neither move nor are animated.
    const overrides = new Map(scene.overrides ?? [])
    for (const id of lineage) overrides.delete(id)
    const content = frameElementsFrameBounds({
        ...scene,
        groups: scene.groups.map(g => (lineage.has(g.id) ? { ...g, transform: undefined } : g)),
        overrides,
    }).get(groupId)
    if (!content) return null
    const F = frameToWorldMatrix(scene.frame)
    // Content in world units: for an unrotated Frame, Frame space + origin.
    const corners = [[content.minX, content.minY], [content.maxX, content.minY], [content.maxX, content.maxY], [content.minX, content.maxY]]
        .map(([x, y]) => affineApply(F, x, y))
    const localRect = {
        minX: Math.min(...corners.map(c => c.x)), minY: Math.min(...corners.map(c => c.y)),
        maxX: Math.max(...corners.map(c => c.x)), maxY: Math.max(...corners.map(c => c.y)),
    }
    const T = contentToWorld(scene, groupId)
    // The dot sits on the group's pivot: the rest pivot (Frame-local, in the
    // group's own space) through F; the bounds centre for a group never moved.
    const pivotLocal = group.transform?.pivot ?? { x: (content.minX + content.maxX) / 2, y: (content.minY + content.maxY) / 2 }
    const { trs, exact } = affineToPivotTRS(T, affineApply(F, pivotLocal.x, pivotLocal.y))
    return { localRect, transformation: trs, exact }
}

export interface GroupBoxWrite {
    /** The rest transform to store (base edits, and any pivot move). */
    rest?: VectorGroupTransform
    /** The animation override to write through the writers (THE RULE), with
     *  its pivot where the rest transform puts the group's pivot. */
    override?: FrameStateTransform
}

/**
 * A box gesture's result `next` (world TRS) as the group's new values.
 * `editsBase`: memberEditTarget(params, groupId) === "base".
 */
export function groupBoxWrite(scene: FrameScene, groupId: string, next: FrameStateTransform, editsBase: boolean): GroupBoxWrite | null {
    const group = scene.groups.find(g => g.id === groupId && g.frameId === scene.frame.id)
    if (!group) return null
    const index = groupIndex(scene.groups.filter(g => g.frameId === scene.frame.id))
    const resolved = scene.overrides ? new Map(scene.overrides) : undefined
    const F = frameToWorldMatrix(scene.frame)
    const Finv = affineInvert(F)
    const anc = parentChainAffine(index, group.parentId, resolved)
    const step = affineMultiply(affineInvert(anc), affineMultiply(Finv, affineMultiply(trsAffine(next), F)))
    const pivot = affineApply(Finv, next.pivot.x, next.pivot.y)
    const opacity = group.transform?.opacity ?? 1
    if (editsBase) {
        const { trs } = affineToPivotTRS(step, pivot)
        return { rest: { ...trs, opacity } }
    }
    // Animated: the rest keeps its mapping (the pivot may move under it);
    // the override carries the rest of the step.
    const restM = group.transform ? trsAffine(group.transform) : IDENTITY_AFFINE
    const out: GroupBoxWrite = {}
    const pivotMoved = !group.transform
        ? Math.hypot(pivot.x - centreOf(scene, groupId).x, pivot.y - centreOf(scene, groupId).y) > 1e-6
        : Math.hypot(pivot.x - group.transform.pivot.x, pivot.y - group.transform.pivot.y) > 1e-6
    let rest = group.transform
    if (pivotMoved) {
        const { trs } = affineToPivotTRS(restM, pivot)
        rest = { ...trs, opacity }
        out.rest = rest
    }
    const anim = affineMultiply(step, affineInvert(restM))
    out.override = affineToPivotTRS(anim, groupAnimationPivot(rest, pivot)).trs
    return out
}

/** World units: the group's content to where it is drawn, F * Anc * Step * F^-1. */
export function contentToWorld(scene: FrameScene, groupId: string): Affine {
    const group = scene.groups.find(g => g.id === groupId)!
    const index = groupIndex(scene.groups.filter(g => g.frameId === scene.frame.id))
    const resolved = scene.overrides
    const F = frameToWorldMatrix(scene.frame)
    const chain = affineMultiply(parentChainAffine(index, group.parentId, resolved), groupAffine(group, resolved))
    return affineMultiply(F, affineMultiply(chain, affineInvert(F)))
}

function centreOf(scene: FrameScene, groupId: string): { x: number; y: number } {
    const box = groupBox(scene, groupId)
    if (!box) return { x: 0, y: 0 }
    const F = frameToWorldMatrix(scene.frame)
    return affineApply(affineInvert(F), (box.localRect.minX + box.localRect.maxX) / 2, (box.localRect.minY + box.localRect.maxY) / 2)
}

function ancestorsOf(index: ReturnType<typeof groupIndex>, parentId: string | undefined): string[] {
    const out: string[] = []
    for (let id = parentId; id !== undefined && index.has(id) && !out.includes(id); id = index.get(id)!.parentId) out.push(id)
    return out
}
