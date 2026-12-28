// Typed Position / Scale / Rotation for the selected Frame member, and a still
// Frame's Opacity, the rest value (#998; animated, the Hierarchy's slider).
//
// Reads come from the member transform box's handle, so the numbers are what
// the box shows in every mode. Writes route by what the box edits:
//   - the DESIGN: the box's own writer (image rect + rotation, text rotation,
//     a path's anchors + rest rotation), or for a path whose points are open
//     the body-move writer (no box then, so Position is its only field);
//   - a STATE override: the box's writer;
//   - KEYFRAMES: one channel per field at the playhead, so typing a rotation
//     keys only rotation.
//
// The channel is ONE stable object for every Frame slot: the numbers change
// per box drag move, and publishing them through slotCtx would re-render
// every slot. Only an open popover's fields subscribe.
//
// Fields commit only (a field drag previews and applies on release), so no
// interim write has to track the box.
//
// A MULTI-selection (#994, the Figma way) has no box: X / Y are the
// selection's bounds and move it whole, Rotation / Scale / Opacity read the
// shared value or null ("Mixed") and a typed value sets each member about its
// own centre. One entry: a moveSelection at the design, one paramChange past
// it; Rotation at the design is one transformFrameMembers, each member with
// its own turn. No Scale at the design, as for one member: W and H size there.

import React from "react"
import type { MutableRefObject } from "react"
import type { GraphNode, VectorAnchor, VectorPath, VectorGroup, FrameImageElement, TextObject, EllipseArc } from "../../graph-model"
import { memberChainDisplay } from "./frameMemberChain"
import { memberSize, resizeMember, scaledSize, scaleForSize, alongOwnAxes, type SizedMember } from "./frameMemberSize"
import type { Affine } from "../../pipeline-core"
import { affineApply, affineApplyVector, affineInvert, keyframePlayhead, trsAffine, anchorBoxCentre, IDENTITY_AFFINE } from "../../pipeline-core"
import type { VectorFrameParams } from "../../node-types"
import type { DesignTool } from "../../components"
import type { NodeGraphAction, VectorMemberAction, MemberSizeWrite } from "../types"
import type { MemberTransformHandle } from "./useMemberTransform"
import {
    frameAnimationMode, memberEditTarget, memberOverrideTransform, translateMemberOverride, setMemberLinear, animationParamWrite,
    memberOpacity, setMemberOpacity, opacityEditTarget,
} from "./frameAnimation"
import { channelHasKeys, keyWriteTarget, sampleChannelAt, writeKeyAt } from "./frameKeyframes"
import { applyTransformation } from "../../lasso"
import { vectorPathBounds, fitEllipseFrame, arcForDisplay, type EllipseFrame } from "../../vector"
import type { ChangePhase } from "../../utils"
import type { MemberFieldsChannel } from "./types"

export interface MemberFieldsSnapshot {
    frameId: string
    elementId: string
    /** Frame-local, the displayed centre. */
    x: number
    y: number
    /** Degrees, unbounded (720 is two turns). Absent for a path whose
     *  points are open (no box). null: a multi-selection's values differ. */
    rotation?: number | null
    /** Absent while editing the design: it is 100% by definition, and
     *  resizing it is the box's job. null: mixed. */
    scale?: { x: number; y: number } | null
    /** The rest opacity on a still Frame (#998); a multi-selection's drawn
     *  opacity in an animation mode (one member's is the Contents row
     *  slider). null: mixed. */
    opacity?: number | null
    /** One ellipse's arc at the design, as it looks (vector/arc.ts):
     *  absent for anything else, or once its anchors miss the arc. */
    arc?: EllipseArc
    /** W and H as drawn in the member's own axes. Past the design: absent
     *  for text and for a member turned off the Frame's axes. null: a
     *  multi-selection's values differ. */
    size?: { width: number | null; height: number | null }
}

/** A Mixed field's typed step: each member's own value in, its new value
 *  out (null leaves that member as it is). utils/fieldMath. */
export type MemberFieldStep = (current: number) => number | null

export interface MemberFieldsPatch {
    x?: number
    y?: number
    /** Degrees. */
    rotation?: number | MemberFieldStep
    /** Uniform factor (1 = 100%). */
    scale?: number | MemberFieldStep
    /** 0..1 */
    opacity?: number | MemberFieldStep
    /** As the snapshot's `arc`: as it looks. */
    arc?: Partial<EllipseArc>
    /** As drawn, the member's own axes. */
    width?: number | MemberFieldStep
    height?: number | MemberFieldStep
}

/** A patch with its steps resolved, for one member. */
interface ResolvedFields { rotation?: number; scale?: number; opacity?: number }

/** One member's value for a patch field: the number, or the step from its own. */
function resolveField(v: number | MemberFieldStep | undefined, current: number): number | undefined {
    if (typeof v !== "function") return v
    return v(current) ?? undefined
}

/** The one ellipse whose arc can be edited now, and its ellipse as stored. */
export interface ArcTarget {
    path: VectorPath
    frame: EllipseFrame
    /** As stored, at the playhead when the arc is keyed. */
    arc: EllipseArc
    /** Writes go to an arc key at the playhead (Keyframes), not the design. */
    keyed: boolean
    /** The dots draw in the path's own space: not while a transform key moves it. */
    onBoard: boolean
    /** Its groups' transforms, stored space to the Frame's (null: none). The
     *  dots draw through it, as the path does. */
    chain: Affine | null
}

export interface UseMemberFieldsOptions {
    memberTransform: MemberTransformHandle | undefined
    activeDesignTool: DesignTool | null
    selectedVectorPathIds: Set<string>
    selectedFrameImageIds: Set<string>
    selectedTextObjectIds: Set<string>
    vectorPaths: VectorPath[]
    /** A path inside a transformed group reads and moves where it is drawn. */
    vectorGroups: VectorGroup[]
    frameImages: FrameImageElement[]
    texts: TextObject[]
    /** The text engine's boxes (the transform box reads the same map). */
    textRectsRef: MutableRefObject<Map<string, { x: number; y: number; width: number; height: number }>>
    textRectsVersion: number
    nodes: GraphNode[]
    statePreviewFrameId: string | null
    latestNodesRef: MutableRefObject<GraphNode[]>
    emitAction: (action: NodeGraphAction) => void
    /** Applies a member action to the board, then emits it. */
    onMemberAction: (action: VectorMemberAction) => void
    /** A Frame param write that the board shows at once (an arc key's drag). */
    onParamChange: (nodeId: string, paramKey: string, value: unknown, phase: ChangePhase) => void
    handleVectorPathEdit: (pathId: string, anchors: VectorAnchor[], phase: ChangePhase, kind?: "anchor" | "in" | "out" | "body") => void
}

const DEG = 180 / Math.PI

type Rect = { minX: number; minY: number; maxX: number; maxY: number }

/** One member of a multi-selection: its unrotated rect (board space) and own
 *  rotation about the rect centre, as the transform box reads them. */
interface MultiElement { id: string; kind: "path" | "image" | "text"; rect: Rect; ownRotation: number; rest: number }

interface MultiSelection { frame: GraphNode; elements: MultiElement[] }

/** The shared value, or null when any differs (by more than `eps`). */
function shared(values: number[], eps: number): number | null {
    return values.every(v => Math.abs(v - values[0]) <= eps) ? values[0] : null
}

export function useMemberFields(o: UseMemberFieldsOptions): MemberFieldsChannel {
    const {
        memberTransform, activeDesignTool, selectedVectorPathIds, selectedFrameImageIds, selectedTextObjectIds,
        vectorPaths, vectorGroups, frameImages, texts, textRectsRef, textRectsVersion, nodes, statePreviewFrameId,
    } = o

    // 2+ members of ONE Frame, no box. A text with no layout yet = no fields.
    const multi = React.useMemo((): MultiSelection | null => {
        if (memberTransform || activeDesignTool !== "pointer") return null
        if (selectedVectorPathIds.size + selectedFrameImageIds.size + selectedTextObjectIds.size < 2) return null
        const elements: MultiElement[] = []
        let frameId: string | undefined
        const join = (id: string | undefined) => {
            if (!id || (frameId !== undefined && id !== frameId)) return false
            frameId = id
            return true
        }
        for (const id of selectedVectorPathIds) {
            const p = vectorPaths.find(v => v.id === id)
            const b = p ? vectorPathBounds(p) : null
            if (!p || !b || !join(p.frameId)) return null
            elements.push({ id, kind: "path", rect: b, ownRotation: p.rotation ?? 0, rest: p.opacity ?? 1 })
        }
        for (const id of selectedFrameImageIds) {
            const el = frameImages.find(e => e.id === id)
            if (!el || !join(el.frameId)) return null
            elements.push({ id, kind: "image", rect: { minX: el.x, minY: el.y, maxX: el.x + el.width, maxY: el.y + el.height }, ownRotation: el.rotation ?? 0, rest: el.opacity ?? 1 })
        }
        for (const id of selectedTextObjectIds) {
            const t = texts.find(e => e.id === id)
            const m = textRectsRef.current.get(id)
            if (!t || !m || !join(t.frameId)) return null
            elements.push({ id, kind: "text", rect: { minX: m.x, minY: m.y, maxX: m.x + m.width, maxY: m.y + m.height }, ownRotation: ((t.rotation ?? 0) * Math.PI) / 180, rest: t.opacity ?? 1 })
        }
        const frame = nodes.find(n => n.id === frameId && n.type === "vectorFrame")
        if (!frame || statePreviewFrameId === frame.id) return null
        return { frame, elements }
        // textRectsVersion stands in for the rect ref.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [memberTransform, activeDesignTool, selectedVectorPathIds, selectedFrameImageIds, selectedTextObjectIds, vectorPaths, frameImages, texts, textRectsVersion, nodes, statePreviewFrameId])

    // A path's DESIGN has no box, so Position reads the path itself.
    const basePath = React.useMemo((): { path: VectorPath; frame: GraphNode } | null => {
        if (memberTransform || activeDesignTool !== "pointer") return null
        if (selectedVectorPathIds.size !== 1 || selectedFrameImageIds.size + selectedTextObjectIds.size > 0) return null
        const path = vectorPaths.find(p => p.id === [...selectedVectorPathIds][0])
        const frame = path?.frameId ? nodes.find(n => n.id === path.frameId && n.type === "vectorFrame") : undefined
        if (!path || !frame || statePreviewFrameId === frame.id) return null
        const params = (frame.params ?? {}) as unknown as VectorFrameParams
        return memberEditTarget(params, path.id) === "base" ? { path, frame } : null
    }, [memberTransform, activeDesignTool, selectedVectorPathIds, selectedFrameImageIds, selectedTextObjectIds, vectorPaths, nodes, statePreviewFrameId])

    // One ellipse at the design whose anchors are still its arc.
    const arcPath = React.useMemo((): ArcTarget | null => {
        if (activeDesignTool !== "pointer" || selectedVectorPathIds.size !== 1 || selectedFrameImageIds.size + selectedTextObjectIds.size > 0) return null
        const path = vectorPaths.find(p => p.id === [...selectedVectorPathIds][0])
        if (!path?.arc || !path.frameId || statePreviewFrameId === path.frameId) return null
        const node = nodes.find(n => n.id === path.frameId && n.type === "vectorFrame")
        if (!node) return null
        const params = (node.params ?? {}) as unknown as VectorFrameParams
        const keyframes = frameAnimationMode(params) === "keyframes"
        // States have no arc: past state 1 the arc is the design's.
        if (!keyframes && memberEditTarget(params, path.id) !== "base") return null
        const frame = fitEllipseFrame(path.anchors, path.arc)
        if (!frame) return null
        const keyed = keyframes && keyWriteTarget(params, path.id, "arc") === "key"
        const arc = keyed ? sampleChannelAt(params, path.id, "arc", keyframePlayhead(params), path.arc) : path.arc
        const moved = keyframes && (["translate", "scale", "rotation"] as const).some(ch => channelHasKeys(params, path.id, ch))
        const chain = memberChainDisplay({ nodes, paths: vectorPaths, groups: vectorGroups, images: frameImages, texts }, path)
        return { path, frame, arc, keyed, onBoard: !moved, chain }
    }, [activeDesignTool, selectedVectorPathIds, selectedFrameImageIds, selectedTextObjectIds, vectorPaths, vectorGroups, frameImages, texts, nodes, statePreviewFrameId])

    const snapshot = React.useMemo((): MemberFieldsSnapshot | null => {
        const arcOf = (id: string) => (arcPath && arcPath.path.id === id ? { arc: arcForDisplay(arcPath.frame, arcPath.arc) } : {})
        // A still Frame's member shows its rest opacity (#998).
        const restOpacity = (frame: GraphNode, id: string) => {
            if (frameAnimationMode((frame.params ?? {}) as unknown as VectorFrameParams)) return {}
            const e = vectorPaths.find(p => p.id === id) ?? frameImages.find(el => el.id === id) ?? texts.find(t => t.id === id)
            return e ? { opacity: e.opacity ?? 1 } : {}
        }
        if (memberTransform) {
            const frame = memberTransform.frameId ? nodes.find(n => n.id === memberTransform.frameId) : undefined
            if (!frame) return null   // wild text: not a Frame member
            const r = memberTransform.localRect
            const T = memberTransform.transformation
            const c = applyTransformation(T, { x: (r.minX + r.maxX) / 2, y: (r.minY + r.maxY) / 2 })
            return {
                frameId: frame.id,
                elementId: memberTransform.elementId,
                x: c.x - frame.x,
                y: c.y - frame.y,
                rotation: T.rotation * DEG,
                ...(memberTransform.editsBase ? {} : { scale: { x: T.scale.x, y: T.scale.y } }),
                ...restOpacity(frame, memberTransform.elementId),
                ...arcOf(memberTransform.elementId),
                ...sizeFields(o, [memberTransform.elementId], memberTransform.editsBase ? undefined : frame),
            }
        }
        if (basePath) {
            const b = vectorPathBounds(basePath.path)
            if (!b) return null
            // Where it is drawn: its group chain moves the stored centre.
            const G = memberChainDisplay({ nodes, paths: vectorPaths, groups: vectorGroups, images: frameImages, texts }, basePath.path)
            const c = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }
            const drawn = G ? affineApply(G, c.x, c.y) : c
            return {
                frameId: basePath.frame.id,
                elementId: basePath.path.id,
                x: drawn.x - basePath.frame.x,
                y: drawn.y - basePath.frame.y,
                ...restOpacity(basePath.frame, basePath.path.id),
                ...arcOf(basePath.path.id),
                ...sizeFields(o, [basePath.path.id]),
            }
        }
        if (multi) {
            const ms = multiSnapshot(multi)
            const params = (multi.frame.params ?? {}) as unknown as VectorFrameParams
            return ms ? { ...ms, ...sizeFields(o, multi.elements.map(e => e.id), multiEditsBase(params, multi.elements) ? undefined : multi.frame) } : ms
        }
        return null
    }, [memberTransform, basePath, multi, arcPath, nodes, vectorPaths, vectorGroups, frameImages, texts])

    const stateRef = React.useRef({ snapshot, memberTransform, basePath, multi, arcPath, o })
    stateRef.current = { snapshot, memberTransform, basePath, multi, arcPath, o }

    const listenersRef = React.useRef(new Set<() => void>())
    React.useEffect(() => {
        for (const l of listenersRef.current) l()
    }, [snapshot, arcPath])

    // An arc key's drag is planned from its start, never compounded.
    const arcStartRef = React.useRef<VectorFrameParams | null>(null)
    // A field's drag: what the fields and the Frames were when it started.
    // Every live step and the release are planned from there, so a step is
    // never a step on the last one, and the release is the whole change.
    // `shown`: what a multi-selection's live steps put on the board so far.
    const dragStartRef = React.useRef<{ state: typeof stateRef.current; nodes: GraphNode[]; shown: Shown } | null>(null)

    return React.useMemo((): MemberFieldsChannel => {
        // The design's arc, or an arc key at the playhead (THE RULE's write).
        const writeArc = (arc: EllipseArc, phase: ChangePhase) => {
            const { arcPath: ap, o: opts } = stateRef.current
            if (!ap) return
            if (!ap.keyed) {
                opts.onMemberAction({ type: "setVectorPathArc", pathId: ap.path.id, arc, ...(phase === "live" ? { live: true } : {}) })
                return
            }
            const frameId = ap.path.frameId!
            const start = arcStartRef.current ?? ((opts.latestNodesRef.current.find(n => n.id === frameId)?.params ?? {}) as unknown as VectorFrameParams)
            arcStartRef.current = phase === "commit" ? null : start
            const next = writeKeyAt(start, ap.path.id, "arc", keyframePlayhead(start), arc, false, ap.path.arc)
            if (next.keyframes !== start.keyframes) opts.onParamChange(frameId, "keyframes", next.keyframes, phase)
        }
        return {
        get: () => stateRef.current.snapshot,
        arc: () => stateRef.current.arcPath,
        setArc: (arc, phase) => writeArc(arc, phase),
        subscribe: (listener) => {
            listenersRef.current.add(listener)
            return () => { listenersRef.current.delete(listener) }
        },
        set: (input, phase = "commit") => {
            const live = phase === "live"
            const start = dragStartRef.current ?? { state: stateRef.current, nodes: stateRef.current.o.latestNodesRef.current, shown: NOTHING_SHOWN }
            dragStartRef.current = live ? start : null
            const { snapshot: s, memberTransform: handle, basePath: bp, multi: ms, arcPath: ap, o: opts } = start.state
            const nodesAt = start.nodes
            if (!s) return
            // The arc as it looks in, as it is stored out (a mirror runs it backwards).
            if (input.arc) {
                if (!ap || !s.arc || ap.path.id !== s.elementId) return
                writeArc(arcForDisplay(ap.frame, { ...s.arc, ...input.arc }), phase)
                return
            }
            if (input.width !== undefined || input.height !== undefined) {
                if (!s.size) return
                const ids = ms ? ms.elements.map(e => e.id) : [s.elementId]
                const frameNode = nodesAt.find(n => n.id === s.frameId)
                const params = (frameNode?.params ?? {}) as unknown as VectorFrameParams
                if (!ids.every(id => memberEditTarget(params, id) === "base")) {
                    const action = animatedSizeWrite(opts, frameNode!, ids, input)
                    if (action) opts.emitAction({ ...action, interim: live })
                    return
                }
                const writes: MemberSizeWrite[] = []
                for (const id of ms ? ms.elements.map(e => e.id) : [s.elementId]) {
                    const sm = sizedMember(opts, id)
                    const cur = sm ? memberSize(sm.member, sm.chain) : null
                    if (!sm || !cur) continue
                    // A Mixed step goes from each member's own size.
                    const w = resizeMember(sm.member, sm.chain, { width: resolveField(input.width, cur.width), height: resolveField(input.height, cur.height) })
                    if (w) writes.push(w)
                }
                if (writes.length > 0) opts.onMemberAction({ type: "setVectorMemberSizes", writes, ...(live ? { live: true } : {}) })
                return
            }
            // One member: a step resolves against what the fields show.
            const patch: MemberFieldsPatch & ResolvedFields = ms ? { x: input.x, y: input.y } : {
                ...input,
                rotation: resolveField(input.rotation, s.rotation ?? 0),
                scale: resolveField(input.scale, s.scale?.x ?? 1),
                opacity: resolveField(input.opacity, s.opacity ?? 1),
            }
            // Opacity at the design is the rest (#998), for every member at
            // once; a Mixed step goes from each member's own rest.
            if (input.opacity !== undefined) {
                const params = (nodesAt.find(n => n.id === s.frameId)?.params ?? {}) as unknown as VectorFrameParams
                const ids = ms ? ms.elements.map(e => e.id) : [s.elementId]
                if (ids.every(id => opacityEditTarget(params, id) === "rest")) {
                    const opacities: Record<string, number> = {}
                    if (ms) {
                        for (const e of ms.elements) {
                            const v = resolveField(input.opacity, e.rest)
                            if (v !== undefined) opacities[e.id] = v
                        }
                    } else if (patch.opacity !== undefined) opacities[s.elementId] = patch.opacity
                    if (Object.keys(opacities).length > 0) opts.onMemberAction({ type: "setVectorMemberOpacity", opacities, ...(live ? { live: true } : {}) })
                    return
                }
            }
            const dx = patch.x !== undefined ? patch.x - s.x : 0
            const dy = patch.y !== undefined ? patch.y - s.y : 0
            if (ms) {
                const frameAt = nodesAt.find(n => n.id === ms.frame.id) ?? ms.frame
                const editsBase = multiEditsBase((frameAt.params ?? {}) as unknown as VectorFrameParams, ms.elements)
                // At the design these are a move and a turn by an amount. A
                // drag puts each step on the board alone, by what the last
                // lacked; the release takes back what was shown and writes the
                // whole change from the start, one entry.
                if (editsBase && input.opacity === undefined) {
                    const turns = input.rotation !== undefined ? turnsTo(ms.elements, input.rotation) : {}
                    const was = start.shown
                    if (live) {
                        show(opts, ms.elements, dx - was.dx, dy - was.dy, turnsBetween(turns, was.turns))
                        start.shown = { dx, dy, turns }
                        return
                    }
                    show(opts, ms.elements, -was.dx, -was.dy, turnsBetween({}, was.turns))
                }
                if (input.rotation !== undefined && editsBase) {
                    const turn = designTurn(opts, ms.elements, input.rotation)
                    if (turn) opts.onMemberAction(turn)
                    return
                }
                const action = multiWrite(ms, frameAt, input, dx, dy)
                if (action) opts.emitAction(action.type === "paramChange" ? { ...action, interim: live } : action)
                return
            }
            if (bp) {
                if (dx === 0 && dy === 0) return
                const anchors = bp.path.anchors.map(a => ({ ...a, x: a.x + dx, y: a.y + dy }))
                // The body-move writer captures the start on the first call
                // and re-checks membership on commit, as a drag does.
                opts.handleVectorPathEdit(bp.path.id, anchors, "live", "body")
                if (!live) opts.handleVectorPathEdit(bp.path.id, anchors, "commit", "body")
                return
            }
            if (!handle) return
            const frameNode = nodesAt.find(n => n.id === s.frameId)
            const params = (frameNode?.params ?? {}) as unknown as VectorFrameParams
            if (!handle.editsBase && frameAnimationMode(params) === "keyframes") {
                // The box shows the override composed over the member's own
                // rotation, so the key stores the typed angle minus that part.
                const r = handle.localRect
                const pivot = { x: (r.minX + r.maxX) / 2 - (frameNode?.x ?? 0), y: (r.minY + r.maxY) / 2 - (frameNode?.y ?? 0) }
                const ownRotation = handle.transformation.rotation - (memberOverrideTransform(params, s.elementId)?.rotation ?? 0)
                // The fields read the member as drawn, its group chain G
                // included: a key stores the member's own part (the delta
                // through G^-1, the scale over G's).
                const G = handle.chain
                const d = G && (dx !== 0 || dy !== 0) ? affineApplyVector(affineInvert(G), dx, dy) : { x: dx, y: dy }
                const chainScale = G ? Math.sqrt(Math.abs(G[0] * G[3] - G[1] * G[2])) : 1
                let next = params
                if (dx !== 0 || dy !== 0) next = translateMemberOverride(next, s.elementId, d.x, d.y)
                if (patch.rotation !== undefined) next = setMemberLinear(next, s.elementId, { rotation: patch.rotation / DEG - ownRotation }, pivot)
                if (patch.scale !== undefined) next = setMemberLinear(next, s.elementId, { scale: { x: patch.scale / chainScale, y: patch.scale / chainScale } }, pivot)
                const w = animationParamWrite(params, next)
                if (w) opts.emitAction({ type: "paramChange", nodeId: s.frameId, paramKey: w.paramKey, value: w.value, previousValue: w.previousValue, interim: live })
                return
            }
            const T = handle.transformation
            handle.write({
                pivot: T.pivot,
                translate: { x: T.translate.x + dx, y: T.translate.y + dy },
                scale: patch.scale !== undefined ? { x: patch.scale, y: patch.scale } : T.scale,
                rotation: patch.rotation !== undefined ? patch.rotation / DEG : T.rotation,
            }, phase)
        },
    }
    }, [])
}

/** A member as frameMemberSize sizes it, with its group chain. */
function sizedMember(o: UseMemberFieldsOptions, id: string): { member: SizedMember; chain: Affine | null } | null {
    const sources = { nodes: o.nodes, paths: o.vectorPaths, groups: o.vectorGroups, images: o.frameImages, texts: o.texts }
    const path = o.vectorPaths.find(p => p.id === id)
    if (path) return { member: { kind: "path", path }, chain: memberChainDisplay(sources, path) }
    const image = o.frameImages.find(e => e.id === id)
    if (image) return { member: { kind: "image", image }, chain: memberChainDisplay(sources, image) }
    const text = o.texts.find(t => t.id === id)
    const box = text ? o.textRectsRef.current.get(id) : undefined
    return text && box ? { member: { kind: "text", text, box }, chain: memberChainDisplay(sources, text) } : null
}

/** A member's W and H as drawn: at the design its size, past it (`past`, the
 *  Frame) that size through the override's scale. null past the design for
 *  text and for a member turned off the Frame's axes. */
function drawnSize(o: UseMemberFieldsOptions, id: string, past?: GraphNode): { size: { width: number; height: number }; member: SizedMember } | null {
    const sm = sizedMember(o, id)
    const size = sm ? memberSize(sm.member, sm.chain) : null
    if (!sm || !size) return null
    if (!past) return { size, member: sm.member }
    const m = sm.member
    if (m.kind === "text" || !alongOwnAxes((m.kind === "path" ? m.path.rotation : m.image.rotation) ?? 0)) return null
    const params = (past.params ?? {}) as unknown as VectorFrameParams
    return { size: scaledSize(size, memberOverrideTransform(params, id)?.scale ?? { x: 1, y: 1 }), member: m }
}

/** The W and H fields for these members: shared, or null where they differ. */
function sizeFields(o: UseMemberFieldsOptions, ids: readonly string[], past?: GraphNode): Pick<MemberFieldsSnapshot, "size"> {
    const sizes = ids.map(id => drawnSize(o, id, past)?.size ?? null)
    if (sizes.length === 0 || sizes.some(v => !v)) return {}
    return { size: { width: shared(sizes.map(v => v!.width), 1e-6), height: shared(sizes.map(v => v!.height), 1e-6) } }
}

/** W and H past the design: each member's scale in the override or at the
 *  playhead, about its own centre, as one paramChange. A Mixed step goes from
 *  each member's own drawn size. */
function animatedSizeWrite(o: UseMemberFieldsOptions, frame: GraphNode, ids: readonly string[], input: MemberFieldsPatch): Extract<NodeGraphAction, { type: "paramChange" }> | null {
    const params = (frame.params ?? {}) as unknown as VectorFrameParams
    let next = params
    for (const id of ids) {
        const sm = sizedMember(o, id)
        const design = sm ? memberSize(sm.member, sm.chain) : null
        const drawn = drawnSize(o, id, frame)
        if (!sm || !design || !drawn) continue
        const cur = memberOverrideTransform(params, id)?.scale ?? { x: 1, y: 1 }
        const k = scaleForSize(design, cur, { width: resolveField(input.width, drawn.size.width), height: resolveField(input.height, drawn.size.height) })
        if (k) next = setMemberLinear(next, id, { scale: k }, memberCentre(sm.member, frame))
    }
    const w = animationParamWrite(params, next)
    return w ? { type: "paramChange", nodeId: frame.id, paramKey: w.paramKey, value: w.value, previousValue: w.previousValue, interim: false } : null
}

/** A member's stored centre, Frame-local: what its override scales about. */
function memberCentre(m: SizedMember, frame: GraphNode): { x: number; y: number } {
    const c = storedCentre(m)
    return { x: c.x - frame.x, y: c.y - frame.y }
}

function storedCentre(m: SizedMember): { x: number; y: number } {
    const r = m.kind === "image" ? { x: m.image.x, y: m.image.y, width: m.image.width, height: m.image.height }
        : m.kind === "text" ? m.box
            : (() => { const b = vectorPathBounds(m.path)!; return { x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY } })()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

/** Where a member draws its centre on the board: through its rest turn (a
 *  path's about its anchors' centre, a text's about its origin) and its group
 *  chain. A typed Rotation turns it about this point. */
function drawnCentre(sm: { member: SizedMember; chain: Affine | null }): { x: number; y: number } {
    const m = sm.member
    const c = storedCentre(m)
    const pivot = m.kind === "path" ? anchorBoxCentre(m.path.anchors) : m.kind === "text" ? { x: m.text.x, y: m.text.y } : c
    const rotation = m.kind === "path" ? m.path.rotation ?? 0 : m.kind === "text" ? ((m.text.rotation ?? 0) * Math.PI) / 180 : 0
    const p = affineApply(trsAffine({ pivot, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation }), c.x, c.y)
    return sm.chain ? affineApply(sm.chain, p.x, p.y) : p
}

/** Each member's turn about its own centre to `input`, from where it was at
 *  the drag's start. A Mixed step goes from each one's own. */
function turnsTo(elements: readonly MultiElement[], input: number | MemberFieldStep): Record<string, number> {
    const turns: Record<string, number> = {}
    for (const e of elements) {
        const to = resolveField(input, e.ownRotation * DEG)
        if (to === undefined) continue
        const turn = to / DEG - e.ownRotation
        if (Math.abs(turn) >= 1e-12) turns[e.id] = turn
    }
    return turns
}

/** What `to` adds to `from`, member by member. */
function turnsBetween(to: Record<string, number>, from: Record<string, number>): Record<string, number> {
    const out: Record<string, number> = {}
    for (const id of new Set([...Object.keys(to), ...Object.keys(from)])) {
        const d = (to[id] ?? 0) - (from[id] ?? 0)
        if (Math.abs(d) >= 1e-12) out[id] = d
    }
    return out
}

/** The members turned about their own centres, one joint transform. A turn
 *  about a centre leaves the centre, so turns add up step by step. */
function turnAction(o: UseMemberFieldsOptions, elements: readonly MultiElement[], turns: Record<string, number>): Extract<VectorMemberAction, { type: "transformFrameMembers" }> | null {
    const items: Extract<VectorMemberAction, { type: "transformFrameMembers" }>["items"] = []
    for (const e of elements) {
        const sm = sizedMember(o, e.id)
        if (turns[e.id] === undefined || !sm) continue
        items.push({ kind: e.kind, id: e.id, m: trsAffine({ pivot: drawnCentre(sm), translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: turns[e.id] }) })
    }
    return items.length > 0 ? { type: "transformFrameMembers", items, m: IDENTITY_AFFINE } : null
}

/** Rotation typed at the design: each member turns about its own centre by
 *  what it lacks, all in one entry. */
function designTurn(o: UseMemberFieldsOptions, elements: readonly MultiElement[], input: number | MemberFieldStep): VectorMemberAction | null {
    return turnAction(o, elements, turnsTo(elements, input))
}

/** A multi-selection's drag step on the board alone: a move, or turns. */
function show(o: UseMemberFieldsOptions, elements: readonly MultiElement[], dx: number, dy: number, turns: Record<string, number>): void {
    if (dx !== 0 || dy !== 0) {
        o.onMemberAction({ type: "transformFrameMembers", items: elements.map(e => ({ kind: e.kind, id: e.id })), m: [1, 0, 0, 1, dx, dy], live: true })
    }
    const turn = turnAction(o, elements, turns)
    if (turn) o.onMemberAction({ ...turn, live: true })
}

interface Shown { dx: number; dy: number; turns: Record<string, number> }
const NOTHING_SHOWN: Shown = { dx: 0, dy: 0, turns: {} }

function multiEditsBase(params: VectorFrameParams, elements: readonly MultiElement[]): boolean {
    return elements.every(e => memberEditTarget(params, e.id) === "base")
}

/** The member's centre, frame-local: the pivot its override turns about. */
function centreOf(e: MultiElement, frame: GraphNode) {
    return { x: (e.rect.minX + e.rect.maxX) / 2 - frame.x, y: (e.rect.minY + e.rect.maxY) / 2 - frame.y }
}

function multiSnapshot({ frame, elements }: MultiSelection): MemberFieldsSnapshot | null {
    const params = (frame.params ?? {}) as unknown as VectorFrameParams
    const editsBase = multiEditsBase(params, elements)
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    const rotations: number[] = []
    const scales: number[] = []
    let uniform = true
    for (const e of elements) {
        const c = centreOf(e, frame)
        const T = editsBase ? undefined : memberOverrideTransform(params, e.id)
        const own = { pivot: c, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: e.ownRotation }
        const r = e.rect
        for (const [px, py] of [[r.minX, r.minY], [r.maxX, r.minY], [r.maxX, r.maxY], [r.minX, r.maxY]]) {
            let p = applyTransformation(own, { x: px - frame.x, y: py - frame.y })
            if (T) p = applyTransformation(T, p)
            minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y)
        }
        rotations.push((e.ownRotation + (T?.rotation ?? 0)) * DEG)
        const sc = T?.scale ?? { x: 1, y: 1 }
        if (Math.abs(sc.x - sc.y) > 1e-6) uniform = false
        scales.push(sc.x)
    }
    if (!Number.isFinite(minX)) return null
    const animated = frameAnimationMode(params) !== undefined
    const sharedScale = uniform ? shared(scales, 1e-6) : null
    return {
        frameId: frame.id,
        elementId: "",
        x: (minX + maxX) / 2,
        y: (minY + maxY) / 2,
        rotation: shared(rotations, 1e-6),
        ...(editsBase ? {} : { scale: sharedScale === null ? null : { x: sharedScale, y: sharedScale } }),
        opacity: shared(elements.map(e => e.rest * (animated ? memberOpacity(params, e.id) : 1)), 1e-6),
    }
}

/** ONE action for the whole selection. */
function multiWrite({ elements }: MultiSelection, frame: GraphNode, patch: MemberFieldsPatch, dx: number, dy: number): NodeGraphAction | null {
    const params = (frame.params ?? {}) as unknown as VectorFrameParams
    if (multiEditsBase(params, elements) && patch.opacity === undefined) {
        if (dx === 0 && dy === 0) return null
        const ids = (kind: MultiElement["kind"]) => elements.filter(e => e.kind === kind).map(e => e.id)
        return { type: "moveSelection", nodeIds: [], strokeIds: [], pathIds: ids("path"), imageIds: ids("image"), textIds: ids("text"), dx, dy, interim: false }
    }
    let next = params
    for (const e of elements) {
        const pivot = centreOf(e, frame)
        // A Mixed field's step goes from each member's own value.
        const T = memberOverrideTransform(params, e.id)
        const rotation = resolveField(patch.rotation, (e.ownRotation + (T?.rotation ?? 0)) * DEG)
        const scale = resolveField(patch.scale, T?.scale.x ?? 1)
        // Opacity shows the rest times the override (#998): a step goes from that.
        const opacity = resolveField(patch.opacity, e.rest * memberOpacity(params, e.id))
        if (dx !== 0 || dy !== 0) next = translateMemberOverride(next, e.id, dx, dy)
        if (rotation !== undefined) next = setMemberLinear(next, e.id, { rotation: rotation / DEG - e.ownRotation }, pivot)
        if (scale !== undefined) next = setMemberLinear(next, e.id, { scale: { x: scale, y: scale } }, pivot)
        // The override that draws what was typed over the rest (#998).
        if (opacity !== undefined) next = setMemberOpacity(next, e.id, e.rest > 0 ? Math.min(1, opacity / e.rest) : 1)
    }
    const w = animationParamWrite(params, next)
    return w ? { type: "paramChange", nodeId: frame.id, paramKey: w.paramKey, value: w.value, previousValue: w.previousValue, interim: false } : null
}
