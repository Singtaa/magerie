// The joint box (docs/frame-joint-box-design.md): one box around two or more
// selected Frame members of any kinds, along the board's axes. A gesture is
// one world affine J from its start: it previews through the jointLive
// channel (no NodeGraph render per move) and commits as one
// transformFrameMembers action. After a turn the box stays turned while the
// selection holds and its members read as the turn left them; a fresh
// selection, an undo or any other edit to them squares it again (Figma's
// turned multi-selection).

import { useMemo, useRef } from "react"
import type { MutableRefObject } from "react"
import type { Graph, GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import type { VectorFrameParams, FrameStateTransform } from "../../node-types"
import type { DesignTool } from "../../components"
import type { VectorMemberAction } from "../types"
import type { ChangePhase } from "../../utils"
import type { MemberTransformHandle } from "./useMemberTransform"
import { affineInvert, affineMultiply, isIdentityAffine, trsAffine } from "../../pipeline-core"
import { frameElementsWorldBounds, type Bounds } from "../../frame-hierarchy"
import { memberEditTarget, memberOverrideTransform } from "./frameAnimation"
import { applyJointTransform, jointRoots, type JointItem } from "./frameJointTransform"
import type { FrameStateRenderData, JointLiveChannel } from "./types"

export interface UseJointTransformOptions {
    activeDesignTool: DesignTool | null
    selectedVectorPathIds: Set<string>
    selectedFrameImageIds: Set<string>
    selectedTextObjectIds: Set<string>
    selectedFrameGroupIds: Set<string>
    vectorPaths: VectorPath[]
    vectorGroups: VectorGroup[]
    frameImages: FrameImageElement[]
    texts: TextObject[]
    nodes: GraphNode[]
    textRectsRef: MutableRefObject<Map<string, { x: number; y: number; width: number; height: number }>>
    textRectsVersion: number
    /** What the board draws, live gestures merged in. */
    frameStateData: Map<string, FrameStateRenderData> | undefined
    statePreviewFrameId: string | null
    handleVectorMemberAction: (action: VectorMemberAction) => void
    /** Every selected member, groups' members included: the box's snap
     *  ignores them. */
    selectionMembers: () => string[]
    jointLive: JointLiveChannel
}

/** A turned box, kept while the selection holds and reads as `members`. */
interface Hold {
    key: string
    localRect: Bounds
    transformation: FrameStateTransform
    members: string
}

/** JSON with sorted keys: a round trip may rebuild an object in another order. */
function stable(v: unknown): string {
    if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`
    if (v && typeof v === "object") {
        const o = v as Record<string, unknown>
        return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`
    }
    return JSON.stringify(v) ?? "null"
}

/** What the roots are now: each element, and its override where it has one. */
function membersKey(graph: Graph, roots: readonly JointItem[]): string {
    const a = graph.annotations
    return stable(roots.map(r => {
        const el: { frameId?: string } | undefined = (r.kind === "path" ? a?.paths : r.kind === "image" ? a?.images : r.kind === "text" ? a?.texts : a?.groups)
            ?.find((e: { id: string }) => e.id === r.id)
        const frame = el?.frameId ? graph.nodes.find(n => n.id === el.frameId) : undefined
        return [el, frame ? memberOverrideTransform((frame.params ?? {}) as unknown as VectorFrameParams, r.id) : undefined]
    }))
}

export function useJointTransform(options: UseJointTransformOptions): MemberTransformHandle | undefined {
    const opts = useRef(options); opts.current = options
    const holdRef = useRef<Hold | null>(null)
    const {
        activeDesignTool, selectedVectorPathIds, selectedFrameImageIds, selectedTextObjectIds, selectedFrameGroupIds,
        vectorPaths, vectorGroups, frameImages, texts, nodes, textRectsVersion, frameStateData, statePreviewFrameId,
    } = options
    return useMemo(() => {
        const items = selectedJointItems(options)
        // Any other selection ends the turned box: the same set picked again
        // is a fresh selection.
        if (activeDesignTool !== "pointer" || items.length < 2) { holdRef.current = null; return undefined }
        return jointHandle(opts, items, holdRef)
    // jointHandle reads these through opts; textRectsVersion stands in for
    // the rect ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeDesignTool, selectedVectorPathIds, selectedFrameImageIds, selectedTextObjectIds, selectedFrameGroupIds, vectorPaths, vectorGroups, frameImages, texts, nodes, textRectsVersion, frameStateData, statePreviewFrameId])
}

/** The selected paths, images, texts and groups, as joint items. */
export function selectedJointItems(s: Pick<UseJointTransformOptions, "selectedVectorPathIds" | "selectedFrameImageIds" | "selectedTextObjectIds" | "selectedFrameGroupIds">): JointItem[] {
    return [
        ...[...s.selectedVectorPathIds].map(id => ({ kind: "path" as const, id })),
        ...[...s.selectedFrameImageIds].map(id => ({ kind: "image" as const, id })),
        ...[...s.selectedTextObjectIds].map(id => ({ kind: "text" as const, id })),
        ...[...s.selectedFrameGroupIds].map(id => ({ kind: "group" as const, id })),
    ]
}

/** The members' graph, their roots and the box around them as drawn. */
export interface JointSelection {
    graph: Graph
    roots: JointItem[]
    union: Bounds
    frameId: string
    editsBase: boolean
}

export type JointSelectionSource = Omit<UseJointTransformOptions, "activeDesignTool" | "selectedVectorPathIds" | "selectedFrameImageIds" | "selectedTextObjectIds" | "selectedFrameGroupIds" | "textRectsVersion" | "handleVectorMemberAction" | "selectionMembers" | "jointLive">

/** Undefined for a wild text, a locked item or a playing Frame. */
export function jointSelection(s: JointSelectionSource, items: readonly JointItem[]): JointSelection | undefined {
    const graph: Graph = {
        nodes: s.nodes, connections: [],
        annotations: { strokes: [], paths: s.vectorPaths, groups: s.vectorGroups, images: s.frameImages, texts: s.texts },
    }
    const roots = jointRoots(graph, items)
    const bounds = new Map<string, Map<string, Bounds>>()
    let union: Bounds | null = null
    let frameId: string | undefined
    let editsBase = true
    for (const r of roots) {
        const el: { frameId?: string; locked?: boolean } | undefined = r.kind === "path" ? s.vectorPaths.find(e => e.id === r.id)
            : r.kind === "image" ? s.frameImages.find(e => e.id === r.id)
                : r.kind === "text" ? s.texts.find(e => e.id === r.id)
                    : s.vectorGroups.find(e => e.id === r.id)
        // A wild text, a locked item or a playing Frame: no box, as today.
        if (!el?.frameId || el.locked) return undefined
        const frame = s.nodes.find(n => n.id === el.frameId && n.type === "vectorFrame")
        if (!frame || s.statePreviewFrameId === frame.id) return undefined
        frameId ??= frame.id
        if (memberEditTarget((frame.params ?? {}) as unknown as VectorFrameParams, r.id) !== "base") editsBase = false
        let drawn = bounds.get(frame.id)
        if (!drawn) {
            const overrides = s.frameStateData?.get(frame.id)?.overrides
            drawn = frameElementsWorldBounds({
                frame, paths: s.vectorPaths, groups: s.vectorGroups, images: s.frameImages, texts: s.texts,
                textRect: id => s.textRectsRef.current.get(id),
                overrides: new Map(Object.entries(overrides ?? {})),
            })
            bounds.set(frame.id, drawn)
        }
        const b = drawn.get(r.id)
        if (b) union = union
            ? { minX: Math.min(union.minX, b.minX), minY: Math.min(union.minY, b.minY), maxX: Math.max(union.maxX, b.maxX), maxY: Math.max(union.maxY, b.maxY) }
            : { ...b }
    }
    if (!union || !frameId) return undefined
    return { graph, roots, union, frameId, editsBase }
}

function jointHandle(opts: MutableRefObject<UseJointTransformOptions>, items: JointItem[], holdRef: MutableRefObject<Hold | null>): MemberTransformHandle | undefined {
    const s = opts.current
    const sel = jointSelection(s, items)
    if (!sel) return undefined
    const { graph, roots, union, frameId, editsBase } = sel

    const key = roots.map(r => r.id).sort().join("\n")
    const h = holdRef.current
    const held = h && h.key === key && h.members === membersKey(graph, roots) ? h : null
    if (!held) holdRef.current = null

    const localRect = held?.localRect ?? union
    const t0: FrameStateTransform = held?.transformation ?? {
        pivot: { x: (union.minX + union.maxX) / 2, y: (union.minY + union.maxY) / 2 },
        translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0,
    }
    const start = affineInvert(trsAffine(t0))
    const write = (next: FrameStateTransform, phase: ChangePhase) => {
        const m = affineMultiply(trsAffine(next), start)
        const live = opts.current.jointLive
        if (phase === "live") { live.set({ transformation: next, items: roots, m, base: graph }); return }
        live.set(null)
        const moved = !isIdentityAffine(m)
        // The members as the commit leaves them (the same pure function the
        // action replays).
        holdRef.current = { key, localRect, transformation: next, members: membersKey(moved ? applyJointTransform(graph, roots, m) : graph, roots) }
        if (moved) opts.current.handleVectorMemberAction({ type: "transformFrameMembers", items: roots, m })
    }
    // "group": the box snaps like a group's, against its Frame less the
    // selection.
    return {
        kind: "group", mode: "full", elementId: roots[0].id, frameId, editsBase, localRect, transformation: t0, write,
        members: [...roots.map(r => r.id), ...s.selectionMembers()],
    }
}
