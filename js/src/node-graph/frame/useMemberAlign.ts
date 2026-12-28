// Align and distribute the selected Frame members (Frame alignment, Figma's
// rules): one member aligns to its container (its group's box, or the Frame),
// several to their joint box; distribute evens the gaps between 3+; an evenly
// spaced 3+ respaces or swaps places (smart selection). Per
// Frame: a selection across Frames aligns within each. Boxes are Frame space
// as drawn (frameSnapBounds over frame-hierarchy, #993); each Frame-space
// delta goes back into the member's stored space (frameDeltaToLocal: through
// the Frame's rotation and every parent group's transform), then through
// useMemberGroupMove's moveMembersBy, so the geometry is one undo entry and a
// member under a state or key moves by its override. A selected group is one
// box; its delta goes to every member under it.

import { useCallback, useMemo, useRef, useState } from "react"
import type { MutableRefObject } from "react"
import type { GraphNode, VectorPath, FrameImageElement, TextObject, VectorGroup } from "../../graph-model"
import { alignDeltas, distributeDeltas, tidyDeltas, evenSpacing, respaceDeltas, swapDeltas } from "../../frame-snap"
import type { AlignMode, Box, DistributeAxis, IdBox, MemberDelta, SpacingLayout } from "../../frame-snap"
import { frameMemberBoxes, frameRectBox } from "./frameSnapBounds"
import type { FrameSnapScene } from "./frameSnapBounds"
import { elementFrameBounds, frameDeltaToLocal, parentOf } from "../../frame-hierarchy"
import type { FrameScene } from "../../frame-hierarchy"
import type { ChangePhase } from "../../utils"
import { inGroups, withGroupMembers } from "./vectorGroupMove"
import type { UseMemberAlignResult, FrameStateRenderData } from "./types"

export interface UseMemberAlignOptions {
    selectedVectorPathIdsRef: MutableRefObject<Set<string>>
    selectedFrameImageIdsRef: MutableRefObject<Set<string>>
    selectedTextObjectIdsRef: MutableRefObject<Set<string>>
    selectedFrameGroupIdsRef?: MutableRefObject<ReadonlySet<string>>
    vectorPathsRef: MutableRefObject<VectorPath[]>
    frameImagesRef: MutableRefObject<FrameImageElement[]>
    textsRef: MutableRefObject<TextObject[]>
    vectorGroupsRef: MutableRefObject<VectorGroup[]>
    latestNodesRef: MutableRefObject<readonly GraphNode[]>
    frameStateDataRef: MutableRefObject<Map<string, FrameStateRenderData> | undefined>
    /** Measured text boxes, world units. */
    textRectsRef: MutableRefObject<Map<string, { x: number; y: number; width: number; height: number }>>
    moveMembersBy: (deltas: readonly MemberDelta[]) => void
    previewMembersBy: (deltas: readonly MemberDelta[]) => void
}

/** 3+ selected members of one Frame, evenly spaced: their layout in Frame
 *  space, and the Frame's world origin. */
export interface FrameSpacing {
    frameId: string
    originX: number
    originY: number
    layout: SpacingLayout
}

function sumById(deltas: readonly MemberDelta[]): MemberDelta[] {
    const by = new Map<string, MemberDelta>()
    for (const d of deltas) {
        const p = by.get(d.id)
        by.set(d.id, p ? { id: d.id, dx: p.dx + d.dx, dy: p.dy + d.dy } : d)
    }
    return [...by.values()]
}

/** One Frame's scene in both forms: frameSnapBounds takes the overrides as
 *  a record, frame-hierarchy as a map. */
interface AlignScene { snap: FrameSnapScene; hier: FrameScene }

const NO_GROUPS: ReadonlySet<string> = new Set()

/** A Frame-space delta into stored ones: a group's to every member under it. */
function toStored(h: FrameScene, d: MemberDelta): MemberDelta[] {
    let ids = [d.id]
    if (h.groups.some(g => g.id === d.id)) {
        const none = new Set<string>()
        const m = withGroupMembers({ paths: none, images: none, texts: none }, new Set([d.id]), h.groups, h)
        ids = [...m.paths, ...m.images, ...m.texts]
    }
    return ids.map(id => ({ id, ...frameDeltaToLocal(h, id, d.dx, d.dy) }))
}

export function useMemberAlign(options: UseMemberAlignOptions): UseMemberAlignResult {
    const optionsRef = useRef(options)
    optionsRef.current = options

    // Each Frame's selected members and groups (a member under a selected
    // group goes with it) with their scene; loose members (no Frame) have no
    // Frame space and are left as they are.
    const selectionByFrame = useCallback(() => {
        const o = optionsRef.current
        const paths = o.vectorPathsRef.current, images = o.frameImagesRef.current, texts = o.textsRef.current
        const groups = o.vectorGroupsRef.current
        const picked = o.selectedFrameGroupIdsRef?.current ?? NO_GROUPS
        const under = inGroups(picked, groups)
        const byFrame = new Map<string, string[]>()
        const add = (id: string, frameId: string | undefined) => {
            if (!frameId) return
            const list = byFrame.get(frameId)
            if (list) list.push(id)
            else byFrame.set(frameId, [id])
        }
        for (const p of paths) if (o.selectedVectorPathIdsRef.current.has(p.id) && !under(p.parentId)) add(p.id, p.frameId)
        for (const i of images) if (o.selectedFrameImageIdsRef.current.has(i.id) && !under(i.parentId)) add(i.id, i.frameId)
        for (const t of texts) if (o.selectedTextObjectIdsRef.current.has(t.id) && !under(t.parentId)) add(t.id, t.frameId)
        for (const g of groups) if (picked.has(g.id) && !under(g.parentId)) add(g.id, g.frameId)
        const textRect = (id: string) => o.textRectsRef.current.get(id)
        const out: Array<{ scene: AlignScene; ids: string[] }> = []
        for (const [frameId, ids] of byFrame) {
            const frame = o.latestNodesRef.current.find(n => n.id === frameId)
            if (!frame || frame.type !== "vectorFrame") continue
            const overrides = o.frameStateDataRef.current?.get(frameId)?.overrides
            out.push({
                scene: {
                    snap: { frame, paths, groups, images, texts, textRect, overrides },
                    hier: { frame, paths, groups, images, texts, textRect, overrides: overrides ? new Map(Object.entries(overrides)) : undefined },
                },
                ids,
            })
        }
        return out
    }, [])

    // A lone member's container: its parent group's drawn box, or the Frame.
    const containerOf = useCallback((scene: AlignScene, id: string): Box => {
        const groupId = parentOf(scene.hier, id)
        const box = groupId ? elementFrameBounds(scene.hier, groupId) : null
        return box ?? frameRectBox(scene.snap.frame)
    }, [])

    const run = useCallback((deltasFor: (scene: AlignScene, boxes: IdBox[]) => MemberDelta[]) => {
        const deltas: MemberDelta[] = []
        for (const { scene, ids } of selectionByFrame()) {
            for (const d of deltasFor(scene, frameMemberBoxes(scene.snap, ids))) deltas.push(...toStored(scene.hier, d))
        }
        if (deltas.length > 0) optionsRef.current.moveMembersBy(deltas)
    }, [selectionByFrame])

    const alignMembers = useCallback((mode: AlignMode) => {
        run((scene, boxes) => alignDeltas(boxes, mode, boxes.length === 1 ? containerOf(scene, boxes[0].id) : undefined))
    }, [run, containerOf])

    const distributeMembers = useCallback((axis: DistributeAxis) => {
        run((_scene, boxes) => distributeDeltas(boxes, axis))
    }, [run])

    const tidyMembers = useCallback(() => {
        run((_scene, boxes) => tidyDeltas(boxes))
    }, [run])

    // A hidden or locked member has no box, so it breaks the layout.
    const spacingOf = useCallback(() => {
        const o = optionsRef.current
        const groups = o.selectedFrameGroupIdsRef?.current.size ?? 0
        if (o.selectedVectorPathIdsRef.current.size + o.selectedFrameImageIdsRef.current.size + o.selectedTextObjectIdsRef.current.size + groups < 3) return null
        const frames = selectionByFrame()
        if (frames.length !== 1 || frames[0].ids.length < 3) return null
        const { scene, ids } = frames[0]
        const boxes = frameMemberBoxes(scene.snap, ids)
        const layout = boxes.length === ids.length ? evenSpacing(boxes) : null
        return layout ? { scene, layout } : null
    }, [selectionByFrame])

    const spacing = useCallback((): FrameSpacing | null => {
        const s = spacingOf()
        if (!s) return null
        const frame = s.scene.snap.frame
        return { frameId: frame.id, originX: frame.x, originY: frame.y, layout: s.layout }
    }, [spacingOf])

    // A spacing gesture keeps its start layout; `applied` is what the board shows.
    const gestureRef = useRef<{ scene: AlignScene; layout: SpacingLayout; applied: MemberDelta[] } | null>(null)
    const gesture = useCallback((phase: ChangePhase, deltasOf: (layout: SpacingLayout) => MemberDelta[]) => {
        let g = gestureRef.current
        if (!g) {
            const s = spacingOf()
            if (!s) return
            g = gestureRef.current = { ...s, applied: [] }
        }
        const scene = g.scene
        const target = deltasOf(g.layout).flatMap(d => toStored(scene.hier, d))
        const o = optionsRef.current
        const undoApplied = g.applied.map(d => ({ id: d.id, dx: -d.dx, dy: -d.dy }))
        if (phase === "live") {
            o.previewMembersBy(sumById([...undoApplied, ...target]))
            g.applied = target
            return
        }
        o.previewMembersBy(undoApplied)
        gestureRef.current = null
        if (target.length > 0) o.moveMembersBy(target)
    }, [spacingOf])

    const respaceMembers = useCallback((gapX: number | null, gapY: number | null, phase: ChangePhase) => {
        gesture(phase, layout => respaceDeltas(layout, gapX, gapY))
    }, [gesture])

    const [lifted, setLifted] = useState<string | null>(null)
    const swapMember = useCallback((id: string, dx: number, dy: number, phase: ChangePhase) => {
        gesture(phase, layout => {
            const { deltas } = swapDeltas(layout, id, dx, dy)
            return phase === "live" ? [...deltas.filter(d => d.id !== id), { id, dx, dy }] : deltas
        })
        setLifted(phase === "live" ? id : null)
    }, [gesture])

    return useMemo(() => ({ alignMembers, distributeMembers, tidyMembers, spacing, respaceMembers, swapMember, lifted }), [alignMembers, distributeMembers, tidyMembers, spacing, respaceMembers, swapMember, lifted])
}
