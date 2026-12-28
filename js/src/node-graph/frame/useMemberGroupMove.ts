// Moves a selection MIXING paths, images, text and selected groups' members,
// any member leading. planGroupMove (pure) partitions per member: non-base
// Frame members write per-Frame `states` (THE STATES RULE), the rest one
// `moveSelection`: one undo entry.
//
// Live preview: base + delta, overrides frozen at gesture start; a scaled or
// turned override drifts mid-drag, lands exactly on release.
//
// Entries: `maybeGroupMove` (a body drag), `moveSelectedBy` (nudge: a total
// delta, live then commit), `moveMembersBy` (a delta per member: align,
// tidy), `previewMembersBy` (board only: a spacing drag).
//
// Along the screen's axes (#993): under a turned or scaled group or Frame,
// each member's delta maps into its stored space (worldDeltaToLocal, once per
// gesture), members bucketed by their own delta.

import { useCallback, useRef } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import { worldDeltaToLocal } from "../../frame-hierarchy"
import type { VectorFrameParams } from "../../node-types"
import type { NodeGraphAction } from "../types"
import type { MemberDelta } from "../../frame-snap"
import { activeStateIndex } from "./frameStates"
import { memberEditTarget } from "./frameAnimation"
import { planGroupMove, withGroupMembers } from "./vectorGroupMove"
import type { GroupMoveMember, GroupMovePlan } from "./vectorGroupMove"
import type { ChangePhase } from "../../utils"
import type { DropAcrossFrames } from "./useFrameVectorEditing"
import type { FrameStateRenderData, GroupMoveSnapshot } from "./types"

export type MemberKind = "path" | "image" | "text"

export interface UseMemberGroupMoveOptions {
    selectedVectorPathIdsRef: MutableRefObject<Set<string>>
    selectedFrameImageIdsRef: MutableRefObject<Set<string>>
    selectedTextObjectIdsRef: MutableRefObject<Set<string>>
    vectorPathsRef: MutableRefObject<VectorPath[]>
    frameImagesRef: MutableRefObject<FrameImageElement[]>
    textsRef: MutableRefObject<TextObject[]>
    latestNodesRef: MutableRefObject<GraphNode[]>
    setVectorPaths: (updater: (prev: VectorPath[]) => VectorPath[]) => void
    setFrameImages: Dispatch<SetStateAction<FrameImageElement[]>>
    setTexts: Dispatch<SetStateAction<TextObject[]>>
    emitAction: (action: NodeGraphAction) => void
    bumpVectorFrameMembership: () => void
    /** The Frames' groups and the overrides the board draws (#993): with
     *  them, a move goes along the screen's axes through each member's group
     *  chain. */
    vectorGroupsRef?: MutableRefObject<VectorGroup[]>
    frameStateDataRef?: MutableRefObject<Map<string, FrameStateRenderData> | undefined>
    selectedFrameGroupIdsRef?: MutableRefObject<ReadonlySet<string>>
    /** A drag's release: members whose drawn centre lands in another Frame
     *  join it (#997), in the same history entry. Nudges never ask. */
    dropAcrossFrames?: DropAcrossFrames
}

/** A screen delta to a member's stored one: [a, b, c, d], dx' = a dx + c dy. */
type DeltaMap = readonly [number, number, number, number]

const NO_GROUPS: ReadonlySet<string> = new Set()

/** A snapshot and, when any member's is not the identity, the delta maps. */
interface Gesture { snap: GroupMoveSnapshot; maps: Map<string, DeltaMap> | null }

export interface UseMemberGroupMoveResult {
    /** Route a body drag through the group move when the grabbed member is
     *  part of a 2+ member selection (any kinds, selected groups' members
     *  included). Returns false when not
     *  routed - the caller falls through to its single-member logic. `pos`
     *  is the lead's CURRENT reference point (a path's first anchor, an
     *  image/text origin), from which the total delta derives. */
    maybeGroupMove: (kind: MemberKind, leadId: string, pos: { x: number; y: number }, phase: ChangePhase) => boolean
    /** The whole selection (1+ members, any kinds) by a TOTAL delta from the
     *  gesture's start: "live" previews, "commit" writes once and ends it.
     *  False with nothing selected. */
    moveSelectedBy: (dx: number, dy: number, phase: ChangePhase) => boolean
    /** Each member by its own delta, committed at once: geometry as one undo
     *  entry, overrides as one write per frame (the group move's shape). */
    moveMembersBy: (deltas: readonly MemberDelta[]) => void
    /** Each member by its own delta, on the board only: no action, no
     *  history. The caller takes it back before its commit. */
    previewMembersBy: (deltas: readonly MemberDelta[]) => void
}

export function useMemberGroupMove(options: UseMemberGroupMoveOptions): UseMemberGroupMoveResult {
    const {
        selectedVectorPathIdsRef, selectedFrameImageIdsRef, selectedTextObjectIdsRef,
        vectorPathsRef, frameImagesRef, textsRef, latestNodesRef,
        setVectorPaths, setFrameImages, setTexts,
        emitAction, bumpVectorFrameMembership, vectorGroupsRef, frameStateDataRef, selectedFrameGroupIdsRef, dropAcrossFrames,
    } = options

    const gestureRef = useRef<Gesture | null>(null)

    const selection = useCallback(() => withGroupMembers(
        { paths: selectedVectorPathIdsRef.current, images: selectedFrameImageIdsRef.current, texts: selectedTextObjectIdsRef.current },
        selectedFrameGroupIdsRef?.current ?? NO_GROUPS, vectorGroupsRef?.current ?? [],
        { paths: vectorPathsRef.current, images: frameImagesRef.current, texts: textsRef.current },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    ), [])

    // Gesture-start capture (first routed event, before any preview
    // mutation): every member in the sets' base geometry + each involved
    // frame's params. Null when `leadId` is not among them.
    const captureSnapshot = useCallback((selPaths: ReadonlySet<string>, selImages: ReadonlySet<string>, selTexts: ReadonlySet<string>,
        leadId: string): GroupMoveSnapshot | null => {
        const frameParams = new Map<string, VectorFrameParams>()
        const resolveFrame = (frameId: string | undefined, id: string): { frameId: string | null; stateIndex: number; override: boolean } => {
            if (!frameId) return { frameId: null, stateIndex: 0, override: false }
            const frameNode = latestNodesRef.current.find(n => n.id === frameId)
            if (!frameNode || frameNode.type !== "vectorFrame") return { frameId: null, stateIndex: 0, override: false }
            const fp = (frameNode.params ?? {}) as unknown as VectorFrameParams
            frameParams.set(frameNode.id, fp)
            return { frameId: frameNode.id, stateIndex: activeStateIndex(fp), override: memberEditTarget(fp, id) === "override" }
        }
        const members: GroupMoveMember[] = []
        for (const p of vectorPathsRef.current) {
            if (!selPaths.has(p.id) || p.anchors.length === 0) continue
            members.push({ id: p.id, kind: "path", anchors: p.anchors, ...resolveFrame(p.frameId, p.id) })
        }
        for (const el of frameImagesRef.current) {
            if (!selImages.has(el.id)) continue
            members.push({ id: el.id, kind: "image", anchors: [], origin: { x: el.x, y: el.y }, ...resolveFrame(el.frameId, el.id) })
        }
        for (const t of textsRef.current) {
            if (!selTexts.has(t.id)) continue
            members.push({ id: t.id, kind: "text", anchors: [], origin: { x: t.x, y: t.y }, ...resolveFrame(t.frameId, t.id) })
        }
        const leadMember = members.find(m => m.id === leadId)
        if (!leadMember) return null
        const leadBase = (leadMember.kind ?? "path") === "path"
            ? { x: leadMember.anchors[0].x, y: leadMember.anchors[0].y }
            : { x: leadMember.origin!.x, y: leadMember.origin!.y }
        return { leadId, leadBase, members, frameParams }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // One or more plans of one gesture, previewed or written: one plan per
    // delta (a single one for a drag), their geometry moves as one undo entry.
    const applyPlans = useCallback((snap: GroupMoveSnapshot, parts: ReadonlyArray<{ plan: GroupMovePlan; dx: number; dy: number }>, phase: ChangePhase, drop = false) => {
        const plan: GroupMovePlan = parts.length === 1 ? parts[0].plan : {
            stateWrites: mergeStateWrites(parts.map(p => p.plan)),
            basePathIds: parts.flatMap(p => p.plan.basePathIds),
            baseImageIds: parts.flatMap(p => p.plan.baseImageIds),
            baseTextIds: parts.flatMap(p => p.plan.baseTextIds),
            previewAnchors: parts.flatMap(p => p.plan.previewAnchors),
            previewPositions: parts.flatMap(p => p.plan.previewPositions),
        }

        // Live preview for every moved member; on commit the STATE members go
        // back to their captured base (their override carries the move) while
        // the geometry half keeps the new position.
        const stateIds = new Set<string>([
            ...plan.previewAnchors.map(a => a.id),
            ...plan.previewPositions.map(p => p.id),
        ])
        for (const id of plan.basePathIds) stateIds.delete(id)
        for (const id of plan.baseImageIds) stateIds.delete(id)
        for (const id of plan.baseTextIds) stateIds.delete(id)
        const previewById = new Map(plan.previewAnchors.map(a => [a.id, a.anchors]))
        const baseAnchorsById = new Map(snap.members.filter(m => (m.kind ?? "path") === "path").map(m => [m.id, m.anchors]))
        setVectorPaths(prev => prev.map(p => {
            const restore = phase === "commit" && stateIds.has(p.id) ? baseAnchorsById.get(p.id) : undefined
            if (restore) return { ...p, anchors: restore }
            const next = previewById.get(p.id)
            return next ? { ...p, anchors: next } : p
        }))
        const posById = new Map(plan.previewPositions.map(p => [p.id, p]))
        const baseOriginById = new Map(snap.members.filter(m => m.kind === "image" || m.kind === "text").map(m => [m.id, m.origin!]))
        setFrameImages(prev => prev.map(el => {
            const restore = phase === "commit" && stateIds.has(el.id) ? baseOriginById.get(el.id) : undefined
            if (restore) return { ...el, x: restore.x, y: restore.y }
            const np = posById.get(el.id)
            return np && np.kind === "image" ? { ...el, x: np.x, y: np.y } : el
        }))
        setTexts(prev => prev.map(t => {
            const restore = phase === "commit" && stateIds.has(t.id) ? baseOriginById.get(t.id) : undefined
            if (restore) return { ...t, x: restore.x, y: restore.y }
            const np = posById.get(t.id)
            return np && np.kind === "text" ? { ...t, x: np.x, y: np.y } : t
        }))

        for (const w of plan.stateWrites) {
            emitAction({
                type: "paramChange",
                nodeId: w.frameId,
                paramKey: w.paramKey,
                value: w.value,
                previousValue: w.previous,
                interim: phase === "live",
            })
        }
        // The geometry half rides ONE `moveSelection`. COMMIT ONLY - it is a
        // DELTA action and the reducer applies every action it sees, so
        // per-move interims would stack (the local preview above is what the
        // user sees during the drag). The state writes are absolute values
        // rebuilt from the snapshot, safe to stage interim.
        // One per part, all but the last interim: one history entry.
        const moves = phase === "commit"
            ? parts.filter(p => (p.dx !== 0 || p.dy !== 0) && p.plan.basePathIds.length + p.plan.baseImageIds.length + p.plan.baseTextIds.length > 0)
            : []
        const emitMoves = (allInterim: boolean) => moves.forEach((p, i) => {
            emitAction({
                type: "moveSelection",
                nodeIds: [],
                strokeIds: [],
                pathIds: p.plan.basePathIds,
                imageIds: p.plan.baseImageIds,
                textIds: p.plan.baseTextIds,
                dx: p.dx,
                dy: p.dy,
                interim: allInterim || i < moves.length - 1,
            })
        })
        // A drag's release over another Frame (#997): the moves stage interim
        // and the membership change closes the one entry.
        const items = [
            ...plan.basePathIds.map(id => ({ kind: "path" as const, id })),
            ...plan.baseImageIds.map(id => ({ kind: "image" as const, id })),
            ...plan.baseTextIds.map(id => ({ kind: "text" as const, id })),
        ]
        const dropped = drop && moves.length > 0 && !!dropAcrossFrames?.(items, {
            anchors: new Map([...previewById].filter(([id]) => !stateIds.has(id))),
            positions: new Map(plan.previewPositions.filter(q => !stateIds.has(q.id)).map(q => [q.id, { x: q.x, y: q.y }])),
        }, () => emitMoves(true))
        if (!dropped) emitMoves(false)
        if (phase === "commit" && plan.basePathIds.length > 0) bumpVectorFrameMembership()
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [emitAction, bumpVectorFrameMembership])

    // The plan for `snap` at a TOTAL delta, previewed or written.
    const applyMove = useCallback((snap: GroupMoveSnapshot, dx: number, dy: number, phase: ChangePhase, drop = false) => {
        applyPlans(snap, [{ plan: planGroupMove(snap, dx, dy), dx, dy }], phase, drop)
    }, [applyPlans])

    // Each member's screen-to-stored delta map at gesture start, through its
    // Frame's group chain as the board draws it; null when every one is the
    // identity (no turned or scaled group, no turned Frame).
    const deltaMaps = useCallback((snap: GroupMoveSnapshot): Map<string, DeltaMap> | null => {
        const groups = vectorGroupsRef?.current
        if (!groups) return null
        const out = new Map<string, DeltaMap>()
        for (const m of snap.members) {
            if (!m.frameId) continue
            const frame = latestNodesRef.current.find(n => n.id === m.frameId)
            if (!frame) continue
            const overrides = frameStateDataRef?.current?.get(m.frameId)?.overrides
            const scene = {
                frame, paths: vectorPathsRef.current, groups, images: frameImagesRef.current, texts: textsRef.current,
                overrides: overrides ? new Map(Object.entries(overrides)) : undefined,
            }
            const ex = worldDeltaToLocal(scene, m.id, 1, 0), ey = worldDeltaToLocal(scene, m.id, 0, 1)
            const map: DeltaMap = [ex.dx, ex.dy, ey.dx, ey.dy]
            if (Math.abs(map[0] - 1) > 1e-12 || Math.abs(map[1]) > 1e-12 || Math.abs(map[2]) > 1e-12 || Math.abs(map[3] - 1) > 1e-12) out.set(m.id, map)
        }
        return out.size > 0 ? out : null
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    const capture = useCallback((leadId?: string): Gesture | null => {
        const sel = selection()
        const lead = leadId ?? [...sel.paths, ...sel.images, ...sel.texts][0]
        const snap = lead === undefined ? null : captureSnapshot(sel.paths, sel.images, sel.texts, lead)
        return snap ? { snap, maps: deltaMaps(snap) } : null
    }, [selection, captureSnapshot, deltaMaps])

    // The gesture at a TOTAL screen delta; `drop`: a drag's (#997).
    const moveGesture = useCallback((gesture: Gesture, dx: number, dy: number, phase: ChangePhase, drop = false) => {
        const { snap, maps } = gesture
        if (!maps) applyMove(snap, dx, dy, phase, drop)
        else {
            // Members in buckets by their own delta, each planned from the
            // gesture-start snapshot at the TOTAL (a repeat rebuilds it all),
            // a Frame's params carried from one bucket to the next.
            const buckets = new Map<string, { dx: number; dy: number; members: GroupMoveMember[] }>()
            for (const m of snap.members) {
                const k = maps.get(m.id)
                const d = k ? { dx: k[0] * dx + k[2] * dy, dy: k[1] * dx + k[3] * dy } : { dx, dy }
                const key = `${d.dx},${d.dy}`
                const b = buckets.get(key)
                if (b) b.members.push(m)
                else buckets.set(key, { ...d, members: [m] })
            }
            const frameParams = new Map(snap.frameParams)
            const parts = [...buckets.values()].map(b => {
                const plan = planGroupMove({ leadId: b.members[0].id, leadBase: snap.leadBase, members: b.members, frameParams: new Map(frameParams) }, b.dx, b.dy)
                for (const w of plan.stateWrites) {
                    const fp = frameParams.get(w.frameId)
                    if (fp) frameParams.set(w.frameId, { ...fp, [w.paramKey]: w.value } as VectorFrameParams)
                }
                return { plan, dx: b.dx, dy: b.dy }
            })
            applyPlans(snap, parts, phase, drop)
        }
    }, [applyMove, applyPlans])

    const maybeGroupMove = useCallback((kind: MemberKind, leadId: string, pos: { x: number; y: number }, phase: ChangePhase): boolean => {
        // Keep routing an IN-FLIGHT gesture even if selection state churns
        // mid-drag; otherwise gate on a real multi-selection with the lead in.
        let gesture = gestureRef.current
        if (gesture?.snap.leadId !== leadId) {
            const sel = selection()
            const leadSelected = (kind === "path" ? sel.paths : kind === "image" ? sel.images : sel.texts).has(leadId)
            if (sel.paths.size + sel.images.size + sel.texts.size < 2 || !leadSelected) return false
            gesture = capture(leadId)
            if (!gesture) return false
            gestureRef.current = gesture
        }
        moveGesture(gesture, pos.x - gesture.snap.leadBase.x, pos.y - gesture.snap.leadBase.y, phase, true)
        if (phase === "commit") gestureRef.current = null
        return true
    }, [selection, capture, moveGesture])

    // Its own gesture, so a nudge never joins a drag's.
    const nudgeRef = useRef<Gesture | null>(null)
    const moveSelectedBy = useCallback((dx: number, dy: number, phase: ChangePhase): boolean => {
        const gesture = nudgeRef.current ?? capture()
        if (!gesture) return false
        nudgeRef.current = gesture
        moveGesture(gesture, dx, dy, phase)
        if (phase === "commit") nudgeRef.current = null
        return true
    }, [capture, moveGesture])

    const showMoved = useCallback((deltas: readonly MemberDelta[]) => {
        const byId = new Map(deltas.map(d => [d.id, d]))
        setVectorPaths(prev => prev.map(p => {
            const g = byId.get(p.id)
            return g ? { ...p, anchors: p.anchors.map(a => ({ ...a, x: a.x + g.dx, y: a.y + g.dy })) } : p
        }))
        setFrameImages(prev => prev.map(el => {
            const g = byId.get(el.id)
            return g ? { ...el, x: el.x + g.dx, y: el.y + g.dy } : el
        }))
        setTexts(prev => prev.map(t => {
            const g = byId.get(t.id)
            return g ? { ...t, x: t.x + g.dx, y: t.y + g.dy } : t
        }))
    }, [setVectorPaths, setFrameImages, setTexts])

    const previewMembersBy = useCallback((deltas: readonly MemberDelta[]) => {
        const moving = deltas.filter(d => d.dx !== 0 || d.dy !== 0)
        if (moving.length > 0) showMoved(moving)
    }, [showMoved])

    const moveMembersBy = useCallback((deltas: readonly MemberDelta[]) => {
        const moving = deltas.filter(d => d.dx !== 0 || d.dy !== 0)
        if (moving.length === 0) return
        const ids = new Set(moving.map(d => d.id))
        const pick = (sel: Iterable<{ id: string }>) => new Set([...sel].filter(m => ids.has(m.id)).map(m => m.id))
        const all = captureSnapshot(pick(vectorPathsRef.current), pick(frameImagesRef.current), pick(textsRef.current), moving[0].id)
        if (!all) return
        // One member at a time, each frame's params carried forward so two
        // members of one frame both land in its one override write.
        const frameParams = new Map(all.frameParams)
        const firstPrevious = new Map<string, { frameId: string; paramKey: string; previous: unknown }>()
        const lastValue = new Map<string, unknown>()
        const geometry: Array<{ member: (typeof all.members)[number]; dx: number; dy: number }> = []
        for (const d of moving) {
            const member = all.members.find(m => m.id === d.id)
            if (!member) continue
            const plan = planGroupMove({ leadId: member.id, leadBase: all.leadBase, members: [member], frameParams }, d.dx, d.dy)
            for (const w of plan.stateWrites) {
                const key = `${w.frameId}\u0000${w.paramKey}`
                if (!firstPrevious.has(key)) firstPrevious.set(key, { frameId: w.frameId, paramKey: w.paramKey, previous: w.previous })
                lastValue.set(key, w.value)
                const fp = frameParams.get(w.frameId)
                if (fp) frameParams.set(w.frameId, { ...fp, [w.paramKey]: w.value } as VectorFrameParams)
            }
            if (plan.basePathIds.length + plan.baseImageIds.length + plan.baseTextIds.length > 0) geometry.push({ member, dx: d.dx, dy: d.dy })
        }
        for (const [key, first] of firstPrevious) {
            emitAction({
                type: "paramChange",
                nodeId: first.frameId,
                paramKey: first.paramKey,
                value: lastValue.get(key),
                previousValue: first.previous,
                interim: false,
            } as NodeGraphAction)
        }
        // Geometry: shown at once, then one moveSelection per member, all but
        // the last interim, so the history keeps ONE entry for them.
        showMoved(geometry.map(g => ({ id: g.member.id, dx: g.dx, dy: g.dy })))
        geometry.forEach((g, i) => {
            const kind = g.member.kind ?? "path"
            emitAction({
                type: "moveSelection",
                nodeIds: [],
                strokeIds: [],
                pathIds: kind === "path" ? [g.member.id] : [],
                imageIds: kind === "image" ? [g.member.id] : [],
                textIds: kind === "text" ? [g.member.id] : [],
                dx: g.dx,
                dy: g.dy,
                interim: i < geometry.length - 1,
            })
        })
        if (geometry.some(g => (g.member.kind ?? "path") === "path")) bumpVectorFrameMembership()
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [captureSnapshot, emitAction, bumpVectorFrameMembership, showMoved])

    return { maybeGroupMove, moveSelectedBy, moveMembersBy, previewMembersBy }
}

/** One write per Frame and key across plans: the first one's gesture-start
 *  `previous` (for undo), the last one's value (it carries the earlier). */
function mergeStateWrites(plans: readonly GroupMovePlan[]): GroupMovePlan["stateWrites"] {
    const out = new Map<string, GroupMovePlan["stateWrites"][number]>()
    for (const p of plans) {
        for (const w of p.stateWrites) {
            const key = `${w.frameId}\u0000${w.paramKey}`
            const first = out.get(key)
            out.set(key, first ? { ...w, previous: first.previous } : w)
        }
    }
    return [...out.values()]
}
