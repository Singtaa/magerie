// The gesture reports only the lead path; the rest of the selection follows
// by the same delta, routed per member:
//
//   - a member of a frame with a NON-BASE state active -> the state's
//     translate override (THE STATES RULE; base geometry is never touched)
//   - anything else -> plain geometry, batched into one `moveSelection`
//
// The plan returns one write per destination, so a group drag is ONE undo
// entry per frame plus one for the board.
//
// Pure: the caller snapshots at gesture start and re-plans from it with the
// TOTAL delta on every event, so a dropped or duplicated event can't drift.

import { translateAnchors } from "../../vector"
import { compensateBaseMove } from "./frameStates"
import { translateMemberOverride, animationParamWrite } from "./frameAnimation"
import type { AnimationParamKey } from "./frameAnimation"
import type { VectorAnchor, VectorGroup } from "../../graph-model"
import type { VectorFrameParams, FrameState, FrameKeyframes } from "../../node-types"
import type { GroupMoveSnapshot } from "./types"

/** Paths carry `anchors`, images and text their `origin`; `kind` defaults to
 *  "path". */
export interface GroupMoveMember {
    id: string
    kind?: "path" | "image" | "text"
    /** At gesture start, never the live ones. */
    anchors: VectorAnchor[]
    origin?: { x: number; y: number }
    frameId: string | null
    /** 0 = base. */
    stateIndex: number
    /** True when the move lands on an override (a non-base state, or a
     *  Keyframes key). Absent = `stateIndex > 0`. */
    override?: boolean
}

export interface GroupMovePlan {
    /** One write per frame with override-mode members. `states` is set for a
     *  States write; `previous` is the gesture-start value, for undo. */
    stateWrites: Array<{
        frameId: string
        paramKey: AnimationParamKey
        value: FrameState[] | FrameKeyframes | undefined
        previous: FrameState[] | FrameKeyframes | undefined
        states: FrameState[]
    }>
    /** Geometry moves (loose + base-state), for one `moveSelection`. */
    basePathIds: string[]
    baseImageIds: string[]
    baseTextIds: string[]
    /** Overrides stay frozen during the drag, so base+delta displays as the
     *  drag delta for translate-only overrides. */
    previewAnchors: Array<{ id: string; anchors: VectorAnchor[] }>
    previewPositions: Array<{ id: string; kind: "image" | "text"; x: number; y: number }>
}

/** `dx`/`dy` are the TOTAL world delta; a pure translate is the same in
 *  frame-local space, so state overrides take the same numbers. */
export function planGroupMove(snapshot: GroupMoveSnapshot, dx: number, dy: number): GroupMovePlan {
    const stateWrites: GroupMovePlan["stateWrites"] = []
    const basePathIds: string[] = []
    const baseImageIds: string[] = []
    const baseTextIds: string[] = []
    const previewAnchors: GroupMovePlan["previewAnchors"] = []
    const previewPositions: GroupMovePlan["previewPositions"] = []

    const byFrame = new Map<string, GroupMoveMember[]>()
    for (const m of snapshot.members) {
        const kind = m.kind ?? "path"
        if (kind === "path") {
            previewAnchors.push({ id: m.id, anchors: translateAnchors(m.anchors, dx, dy) })
        } else if (m.origin) {
            previewPositions.push({ id: m.id, kind, x: m.origin.x + dx, y: m.origin.y + dy })
        }
        if (m.frameId && (m.override ?? m.stateIndex > 0)) {
            const list = byFrame.get(m.frameId)
            if (list) list.push(m)
            else byFrame.set(m.frameId, [m])
        } else if (kind === "image") {
            baseImageIds.push(m.id)
        } else if (kind === "text") {
            baseTextIds.push(m.id)
        } else {
            basePathIds.push(m.id)
        }
    }

    // Base members of frames WITH states pin their non-base states
    // (compensateBaseMove), in the same per-frame value.
    const baseByFrame = new Map<string, GroupMoveMember[]>()
    for (const m of snapshot.members) {
        if (m.frameId && !(m.override ?? m.stateIndex > 0)) {
            const list = baseByFrame.get(m.frameId)
            if (list) list.push(m)
            else baseByFrame.set(m.frameId, [m])
        }
    }

    const frameIds = new Set([...byFrame.keys(), ...baseByFrame.keys()])
    for (const frameId of frameIds) {
        const start = snapshot.frameParams.get(frameId)
        if (!start) continue
        let next = start
        for (const m of byFrame.get(frameId) ?? []) next = translateMemberOverride(next, m.id, dx, dy)
        for (const m of baseByFrame.get(frameId) ?? []) next = compensateBaseMove(next, m.id, dx, dy)
        const w = animationParamWrite(start, next)
        if (w) {
            stateWrites.push({ frameId, paramKey: w.paramKey, value: w.value, previous: w.previousValue, states: next.states ?? [] })
        }
    }

    return { stateWrites, basePathIds, baseImageIds, baseTextIds, previewAnchors, previewPositions }
}

export interface MemberSelection {
    paths: ReadonlySet<string>
    images: ReadonlySet<string>
    texts: ReadonlySet<string>
}

/** `sel` plus every member under a selected group (#993): what a move of a
 *  selection holding groups carries. `sel` itself when no group is selected. */
export function withGroupMembers(
    sel: MemberSelection,
    groupIds: ReadonlySet<string>,
    groups: readonly VectorGroup[],
    els: { paths: ReadonlyArray<{ id: string; parentId?: string }>; images: ReadonlyArray<{ id: string; parentId?: string }>; texts: ReadonlyArray<{ id: string; parentId?: string }> },
): MemberSelection {
    if (groupIds.size === 0) return sel
    const under = inGroups(groupIds, groups)
    const add = (ids: ReadonlySet<string>, list: ReadonlyArray<{ id: string; parentId?: string }>) => {
        const out = new Set(ids)
        for (const e of list) if (under(e.parentId)) out.add(e.id)
        return out
    }
    return { paths: add(sel.paths, els.paths), images: add(sel.images, els.images), texts: add(sel.texts, els.texts) }
}

/** True for a parent id at or under one of `groupIds`. */
export function inGroups(groupIds: ReadonlySet<string>, groups: readonly VectorGroup[]): (parentId: string | undefined) => boolean {
    const parent = new Map(groups.map(g => [g.id, g.parentId]))
    return (id: string | undefined) => {
        for (let n = 0; id && n < 64; id = parent.get(id), n++) if (groupIds.has(id)) return true
        return false
    }
}
