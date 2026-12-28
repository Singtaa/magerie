// The member-level edit handlers of a Frame node (paths, images, text,
// groups) and their THE STATES RULE routing. Every dependency is an option;
// nothing reaches back into NodeGraph. Each edit is one undo entry through
// emitAction.

import { useCallback, useRef } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, Connection, VectorAnchor, VectorPath, VectorPathStyle, VectorGroup, VectorGroupTransform, VectorMask, VectorBlendMode, FrameImageElement, TextObject } from "../../graph-model"
import type { VectorFrameParams } from "../../node-types"
import type { PlaybackStore } from "../../pipeline"
import type { NodeGraphAction, VectorMemberAction, MemberSizeWrite } from "../types"
import { useMemberGroupMove } from "./useMemberGroupMove"
import { useVectorFrameSizing } from "./useVectorFrameSizing"
import { memberEditTarget, translateMemberOverride, animationParamWrite, memberOverrideTransform, routeStylePatchToKeys, anchorEditStaysOpen } from "./frameAnimation"
import { keyframePlayhead, isKeyframesMode } from "../../pipeline-core"
import { sampleChannelAt, writeKeyAt } from "./frameKeyframes"
import { anchorDeltas, morphAnchors, editPoints, type PointEdit } from "../../vector"
import { findCapturingFrameForPath, findFrameAtPoint } from "./vectorFrameCapture"
import { memberDeltaToStored, memberChainDisplay, type MemberChainSources } from "./frameMemberChain"
import { elementWorldBounds } from "../../frame-hierarchy"
import { affineAnchors } from "./frameGroupChain"
import { affineApply, restDrawnAnchors, anchorBoxCentre } from "../../pipeline-core"
import { pathWithArc } from "./pathArc"
import { compensateBaseMove } from "./frameStates"
import { applyReparentVectorItem, applyCreateVectorGroup, applyUngroupVectorGroup, applyRemoveVectorGroup, applySetVectorGroupProps, reexpressEdit, applyReexpression, withRestOpacity, withPathRotation, moveItemsToFrames, type VectorGroupChildren } from "./vectorFrameOps"
import { applyJointTransform } from "./frameJointTransform"
import { applyHideLock } from "./frameMemberFlags"
import { applyItemOrders, type VectorItemOrder } from "./frameMemberOrder"
import { applyMemberSizes } from "./frameMemberSize"
import type { ChangePhase } from "../../utils"
import type { LiveMemberTransform, FrameStateRenderData, Reexpression } from "./types"

export interface UseFrameVectorEditingOptions {
    playbackStore: PlaybackStore | undefined
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    setVectorPaths: Dispatch<SetStateAction<VectorPath[]>>
    setFrameImages: Dispatch<SetStateAction<FrameImageElement[]>>
    frameImagesRef: MutableRefObject<FrameImageElement[]>
    vectorPathsRef: MutableRefObject<VectorPath[]>
    setVectorGroups: Dispatch<SetStateAction<VectorGroup[]>>
    vectorGroupsRef: MutableRefObject<VectorGroup[]>
    setFrameDragOffsets: Dispatch<SetStateAction<Map<string, { dx: number; dy: number; scale?: number; ox?: number; oy?: number }> | null>>
    setSelectedVectorPathIds: Dispatch<SetStateAction<Set<string>>>
    selectedVectorPathIdsRef: MutableRefObject<Set<string>>
    selectedFrameImageIdsRef: MutableRefObject<Set<string>>
    bumpVectorFrameMembership: () => void
    latestNodesRef: MutableRefObject<GraphNode[]>
    latestConnectionsRef: MutableRefObject<Connection[]>
    emitAction: (action: NodeGraphAction) => void
    selectedTextObjectIdsRef: MutableRefObject<Set<string>>
    /** Selected groups: a drag on a member of the selection carries theirs. */
    selectedFrameGroupIdsRef?: MutableRefObject<ReadonlySet<string>>
    frameStateDataRef?: MutableRefObject<Map<string, FrameStateRenderData> | undefined>
    /** The image members' asset textures (the member store's). */
    frameImageTexturesRef: MutableRefObject<Map<string, { textureId: string }>>
    textsRef: MutableRefObject<TextObject[]>
    setTexts: Dispatch<SetStateAction<TextObject[]>>
    handleTextMove: (id: string, x: number, y: number, phase: ChangePhase) => void
    setTextMembership: (id: string, m: { frameId?: string; parentId?: string; order?: number }) => void
    setLiveMemberTransform: Dispatch<SetStateAction<LiveMemberTransform | null>>
}

type MemberLists = { paths: VectorPath[]; groups: VectorGroup[]; images: FrameImageElement[]; texts: TextObject[] }

/** What a board drop moved (#997): the items, and where the drag left them
 *  (anchors, image / text origins, group rests), over the board's lists. */
export type DropItem = { kind: "path" | "image" | "text" | "group"; id: string }
export interface DropPatch {
    anchors?: ReadonlyMap<string, VectorAnchor[]>
    positions?: ReadonlyMap<string, { x: number; y: number }>
    rests?: ReadonlyMap<string, VectorGroupTransform>
}
/** Joins each dropped item to the Frame its drawn centre lands in, in one
 *  action; false when none changes Frame. `beforeEmit` runs first when one
 *  does, for the caller's own writes, which then stage interim. */
export type DropAcrossFrames = (items: readonly DropItem[], patch: DropPatch, beforeEmit?: () => void) => boolean

/** A move between Frames that dropped keys, or carried some past the new
 *  Frame's end, says so (#997). */
function moveToast(re: Reexpression): void {
    if (!magerie.progress) return
    const n = re.keysPastEnd ?? 0
    const label = re.droppedKeys ? "Moved. Its animation was dropped."
        : n > 0 ? `Moved. ${n} ${n === 1 ? "key sits" : "keys sit"} past this Frame's end.` : null
    if (label) magerie.progress.done(magerie.progress.start(label, 1))
}

export function useFrameVectorEditing(options: UseFrameVectorEditingOptions) {
    const {
        playbackStore,
        setNodes,
        setVectorPaths,
        setFrameImages,
        frameImagesRef,
        vectorPathsRef,
        setVectorGroups,
        vectorGroupsRef,
        setFrameDragOffsets,
        setSelectedVectorPathIds,
        selectedVectorPathIdsRef,
        selectedFrameImageIdsRef,
        bumpVectorFrameMembership,
        latestNodesRef,
        latestConnectionsRef,
        emitAction,
        selectedTextObjectIdsRef,
        textsRef,
        setTexts,
        handleTextMove,
        setTextMembership,
        setLiveMemberTransform,
        selectedFrameGroupIdsRef,
        frameStateDataRef,
    } = options

    // THE STATES RULE gesture-start snapshot per path (frame params + base
    // anchors): the live preview mutates vectorPaths, so staged override writes
    // carry TOTALS measured against the captured base, not increments.
    const stateMoveGestureRef = useRef(new Map<string, { params: VectorFrameParams; baseAnchors: VectorAnchor[] }>())
    // Morph: the captured base and the delta shown at the playhead at drag
    // start.
    const morphGestureRef = useRef(new Map<string, { params: VectorFrameParams; frameId: string; baseAnchors: VectorAnchor[]; shown: VectorAnchor[] }>())
    // A body drag inside a transformed group (#993): the stored anchors at
    // drag start, so each event maps its TOTAL screen delta through the
    // inverse chain.
    const chainBodyRef = useRef(new Map<string, VectorAnchor[]>())
    // Base-move pin capture for single-path body moves.
    const pathBaseMoveRef = useRef(new Map<string, { params: VectorFrameParams | null; frameNodeId: string | null; baseX: number; baseY: number }>())
    // Dragging ANY member of a 2+ selection (paths, images, text mixed)
    // carries the whole selection.
    // Set below, once the re-expression it needs exists.
    const dropAcrossFramesRef = useRef<DropAcrossFrames | null>(null)
    const { maybeGroupMove } = useMemberGroupMove({
        selectedVectorPathIdsRef, selectedFrameImageIdsRef, selectedTextObjectIdsRef,
        vectorPathsRef, frameImagesRef, textsRef, latestNodesRef,
        setVectorPaths, setFrameImages, setTexts,
        emitAction, bumpVectorFrameMembership, vectorGroupsRef, frameStateDataRef, selectedFrameGroupIdsRef,
        dropAcrossFrames: (items, patch, beforeEmit) => dropAcrossFramesRef.current?.(items, patch, beforeEmit) ?? false,
    })

    /**
     * What a structural edit, or a move between Frames (#997), re-expresses so
     * nothing moves on screen (#993): computed once here from the board's
     * lists (`before` when a drag's own move must be in them), applied here
     * and carried on the action, so the reducer applies the same numbers.
     * Both Frames' re-expressed params go into the local nodes too.
     */
    const reexpressLocal = useCallback((frameId: string | undefined, after: MemberLists, before?: MemberLists): Reexpression => {
        const node = frameId ? latestNodesRef.current.find(n => n.id === frameId && n.type === "vectorFrame") : undefined
        const was = before ?? { paths: vectorPathsRef.current, groups: vectorGroupsRef.current, images: frameImagesRef.current, texts: textsRef.current }
        const re = reexpressEdit(latestNodesRef.current, node, was, after)
        const params = new Map<string, VectorFrameParams>()
        if (re.frameParams && node) params.set(node.id, re.frameParams)
        for (const [id, fp] of Object.entries(re.frameParamsById ?? {})) params.set(id, fp)
        if (params.size > 0) setNodes(prev => prev.map(n => params.has(n.id) ? { ...n, params: params.get(n.id) as unknown as Record<string, unknown> } : n))
        return re
    }, [latestNodesRef, vectorPathsRef, vectorGroupsRef, frameImagesRef, textsRef, setNodes])

    /** The Frame a dropped item's drawn centre lands in, or undefined when it
     *  stays: its own Frame, or empty board for an image or a group (they
     *  only exist inside Frames). A path asks by its drawn box, as its own
     *  drag does; a text by its drawn origin. */
    const dropFrameOf = useCallback((item: DropItem, lists: MemberLists): string | null | undefined => {
        const nodes = latestNodesRef.current
        const src: MemberChainSources = { nodes, ...lists }
        let was: string | undefined
        let to: string | null
        if (item.kind === "path") {
            const p = lists.paths.find(x => x.id === item.id)
            if (!p) return undefined
            const G = memberChainDisplay(src, p)
            was = p.frameId
            const at = restDrawnAnchors(p)
            to = findCapturingFrameForPath(nodes, { ...p, anchors: G ? affineAnchors(at, G) : at })
        } else if (item.kind === "group") {
            const g = lists.groups.find(x => x.id === item.id)
            const frame = g ? nodes.find(n => n.id === g.frameId) : undefined
            const b = g && frame ? elementWorldBounds({ frame, ...lists }, g.id) : null
            if (!g || !b) return undefined
            was = g.frameId
            to = findFrameAtPoint(nodes, (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2)
        } else {
            const el = item.kind === "image" ? lists.images.find(x => x.id === item.id) : lists.texts.find(x => x.id === item.id)
            if (!el) return undefined
            const at = "width" in el ? { x: el.x + el.width / 2, y: el.y + el.height / 2 } : { x: el.x, y: el.y }
            const G = memberChainDisplay(src, el)
            const w = G ? affineApply(G, at.x, at.y) : at
            was = el.frameId
            to = findFrameAtPoint(nodes, w.x, w.y)
        }
        if ((to ?? null) === (was ?? null)) return undefined
        if (to === null && (item.kind === "image" || item.kind === "group")) return undefined
        return to
    }, [latestNodesRef])

    const dropAcrossFrames = useCallback<DropAcrossFrames>((items, patch, beforeEmit) => {
        const refs: MemberLists = { paths: vectorPathsRef.current, groups: vectorGroupsRef.current, images: frameImagesRef.current, texts: textsRef.current }
        const moved: MemberLists = {
            paths: patch.anchors ? refs.paths.map(p => { const a = patch.anchors!.get(p.id); return a ? { ...p, anchors: a } : p }) : refs.paths,
            groups: patch.rests ? refs.groups.map(g => { const t = patch.rests!.get(g.id); return t ? { ...g, transform: t } : g }) : refs.groups,
            images: patch.positions ? refs.images.map(e => { const at = patch.positions!.get(e.id); return at ? { ...e, ...at } : e }) : refs.images,
            texts: patch.positions ? refs.texts.map(t => { const at = patch.positions!.get(t.id); return at ? { ...t, ...at } : t }) : refs.texts,
        }
        const moves = items.flatMap(it => { const frameId = dropFrameOf(it, moved); return frameId === undefined ? [] : [{ ...it, frameId }] })
        if (moves.length === 0) return false
        beforeEmit?.()
        const after = moveItemsToFrames(moved, moves)
        const reexpressed = reexpressLocal(undefined, after, moved)
        const out = applyReexpression(after, reexpressed)
        // Only what changed, over whatever the caller staged this tick.
        const changed = <T extends { id: string }>(next: readonly T[], was: readonly T[]) => new Map(next.filter((e, i) => e !== was[i]).map(e => [e.id, e]))
        const paths = changed(out.paths, refs.paths), groups = changed(out.groups, refs.groups)
        const images = changed(out.images, refs.images), texts = changed(out.texts, refs.texts)
        if (paths.size > 0) setVectorPaths(prev => prev.map(p => paths.get(p.id) ?? p))
        if (groups.size > 0) setVectorGroups(prev => prev.map(g => groups.get(g.id) ?? g))
        if (images.size > 0) setFrameImages(prev => prev.map(e => images.get(e.id) ?? e))
        if (texts.size > 0) setTexts(prev => prev.map(t => texts.get(t.id) ?? t))
        bumpVectorFrameMembership()
        emitAction({ type: "moveVectorItemsToFrames", items: moves, ...(Object.keys(reexpressed).length > 0 ? { reexpressed } : {}) })
        moveToast(reexpressed)
        return true
    }, [dropFrameOf, reexpressLocal, emitAction, bumpVectorFrameMembership, setVectorPaths, setVectorGroups, setFrameImages, setTexts])
    dropAcrossFramesRef.current = dropAcrossFrames


    /** A point added, removed or its mirroring set: the base and every
     *  Shape key take the same edit (vector/points.ts), in ONE undo entry.
     *  The keys go first as an interim write, the path write closes the
     *  entry, and the keys again as a final write (no change, so no entry)
     *  lift the interim hold so the board takes them. */
    const editPathPoints = useCallback((pathId: string, edit: PointEdit) => {
        const path = vectorPathsRef.current.find(p => p.id === pathId)
        if (!path) return
        const frameNode = path.frameId ? latestNodesRef.current.find(n => n.id === path.frameId) : undefined
        const params = frameNode?.type === "vectorFrame" ? (frameNode.params ?? {}) as unknown as VectorFrameParams : undefined
        const kf = params?.keyframes
        const keys = kf?.tracks?.[pathId]?.anchors ?? []
        const r = editPoints(path.anchors, path.closed, keys.map(k => k.v), edit)
        if (!r || r.anchors.length === 0) return
        const next = frameNode && kf && keys.length > 0
            ? { ...kf, tracks: { ...kf.tracks, [pathId]: { ...kf.tracks[pathId], anchors: keys.map((k, i) => ({ ...k, v: r.deltas[i] })) } } }
            : undefined
        if (next) emitAction({ type: "paramChange", nodeId: frameNode!.id, paramKey: "keyframes", value: next, previousValue: kf, interim: true })
        setVectorPaths(prev => prev.map(p => (p.id === pathId ? { ...p, anchors: r.anchors } : p)))
        emitAction({ type: "updateVectorPath", pathId, anchors: r.anchors })
        if (next) emitAction({ type: "paramChange", nodeId: frameNode!.id, paramKey: "keyframes", value: next, previousValue: next, interim: false })
    }, [emitAction, latestNodesRef, vectorPathsRef, setVectorPaths])

    /** `points`: a point edit (vector/points.ts); the writer applies it to the
     *  stored anchors itself, and `rawAnchors` is ignored. */
    const handleVectorPathEdit = useCallback((pathId: string, rawAnchors: VectorAnchor[], phase: ChangePhase, kind?: "anchor" | "in" | "out" | "body", points?: PointEdit) => {
        if (points) {
            if (phase === "commit") editPathPoints(pathId, points)
            return
        }
        // Multi-selection body drag, routed first so the single-member paths
        // below stay simple.
        if (kind === "body" && rawAnchors.length > 0
            && maybeGroupMove("path", pathId, { x: rawAnchors[0].x, y: rawAnchors[0].y }, phase)) {
            return
        }
        // The board drags what it shows: map the screen delta into the stored
        // space under the member's group chain (identity outside one).
        let anchors = rawAnchors
        const chainSrc = (): MemberChainSources => ({ nodes: latestNodesRef.current, paths: vectorPathsRef.current, groups: vectorGroupsRef.current, images: frameImagesRef.current, texts: textsRef.current })
        if (kind === "body" && rawAnchors.length > 0) {
            let start = chainBodyRef.current.get(pathId)
            if (!start) {
                start = vectorPathsRef.current.find(p => p.id === pathId)?.anchors
                if (start && start.length > 0) chainBodyRef.current.set(pathId, start)
            }
            if (phase !== "live") chainBodyRef.current.delete(pathId)
            const path = vectorPathsRef.current.find(p => p.id === pathId)
            if (start && start.length > 0 && path) {
                const d = memberDeltaToStored(chainSrc(), path, rawAnchors[0].x - start[0].x, rawAnchors[0].y - start[0].y)
                if (d.dx !== rawAnchors[0].x - start[0].x || d.dy !== rawAnchors[0].y - start[0].y) {
                    anchors = start.map(a => ({ ...a, x: a.x + d.dx, y: a.y + d.dy }))
                }
            }
        }
        // THE STATES RULE: with a NON-BASE state active, a body move writes the
        // state's translate override (interim writes merge; the commit is one
        // history entry) and base geometry is untouched. Anchor edits are
        // base-only (their chrome is suppressed upstream too).
        const existing = vectorPathsRef.current.find(p => p.id === pathId)
        const frameNode = existing?.frameId ? latestNodesRef.current.find(n => n.id === existing.frameId) : undefined
        const stateParams = frameNode?.type === "vectorFrame" ? (frameNode.params ?? {}) as unknown as VectorFrameParams : undefined
        // A non-base state, or a Keyframes playhead / keyed member, routes the
        // move to the override (state or key).
        if (frameNode && stateParams && memberEditTarget(stateParams, pathId) === "override") {
            // Path morph: an ANCHOR drag in Keyframes mode on a member still
            // showing base geometry writes an `anchors` key at the playhead (two
            // keys the first time, THE RULE). The preview writes base' = edited -
            // delta(t), so base' + delta(t) shows the edit (morph deltas are
            // additive).
            if (kind !== "body" && existing && isKeyframesMode(stateParams) && anchorEditStaysOpen(stateParams, pathId)) {
                let g = morphGestureRef.current.get(pathId)
                if (!g) {
                    const t = keyframePlayhead(stateParams)
                    const delta = sampleChannelAt(stateParams, pathId, "anchors", t)
                    g = { params: stateParams, frameId: frameNode.id, baseAnchors: existing.anchors, shown: morphAnchors(existing.anchors, delta) }
                    morphGestureRef.current.set(pathId, g)
                }
                if (phase === "live") {
                    // base' = edited - delta(t), so base' + delta(t) = edited.
                    const shownDelta = anchorDeltas(g.baseAnchors, g.shown) ?? []
                    const base = morphAnchors(anchors, shownDelta.map(d => ({ ...d, x: -d.x, y: -d.y, inDx: -d.inDx, inDy: -d.inDy, outDx: -d.outDx, outDy: -d.outDy })))
                    setVectorPaths(prev => prev.map(p => (p.id === pathId ? { ...p, anchors: keepTurnCentre(base, g!.baseAnchors, existing.rotation) } : p)))
                    return
                }
                morphGestureRef.current.delete(pathId)
                setVectorPaths(prev => prev.map(p => (p.id === pathId ? { ...p, anchors: g!.baseAnchors } : p)))
                const delta = anchorDeltas(g.baseAnchors, anchors)
                if (!delta) return
                const next = writeKeyAt(g.params, pathId, "anchors", keyframePlayhead(g.params), delta, false, [])
                if (next === g.params) return
                emitAction({ type: "paramChange", nodeId: g.frameId, paramKey: "keyframes", value: next.keyframes, previousValue: g.params.keyframes, interim: false })
                return
            }
            if (kind !== "body" || !existing || existing.anchors.length === 0 || anchors.length === 0) return
            // The override is rebuilt per event from the snapshot + TOTAL delta,
            // measured against the captured base anchors.
            let gesture = stateMoveGestureRef.current.get(pathId)
            if (!gesture) {
                gesture = { params: stateParams, baseAnchors: existing.anchors }
                stateMoveGestureRef.current.set(pathId, gesture)
            }
            const dx = anchors[0].x - gesture.baseAnchors[0].x
            const dy = anchors[0].y - gesture.baseAnchors[0].y
            const next = translateMemberOverride(gesture.params, pathId, dx, dy)
            const write = animationParamWrite(gesture.params, next)
            if (phase === "live") {
                // Preview through the shared override channel: publish the WHOLE
                // override, so the display is exactly what the commit records.
                const liveT = memberOverrideTransform(next, pathId)
                if (liveT) setLiveMemberTransform({ frameId: frameNode.id, elementId: pathId, transform: liveT })
                if (write) {
                    emitAction({
                        type: "paramChange",
                        nodeId: frameNode.id,
                        paramKey: write.paramKey,
                        value: write.value,
                        previousValue: write.previousValue,
                        interim: true,
                    })
                }
                return
            }
            // Commit: ONE history entry with the total; base anchors untouched.
            stateMoveGestureRef.current.delete(pathId)
            setLiveMemberTransform(null)
            if (write) {
                emitAction({
                    type: "paramChange",
                    nodeId: frameNode.id,
                    paramKey: write.paramKey,
                    value: write.value,
                    previousValue: write.previousValue,
                    interim: false,
                })
            }
            return
        }
        if (phase === "live") {
            // BASE body move: capture the start (unmutated on the first call) so the
            // commit can PIN arranged non-base states. Anchor edits are reshapes and
            // flow into states by design.
            if (kind === "body" && !pathBaseMoveRef.current.has(pathId)) {
                const p0 = vectorPathsRef.current.find(p => p.id === pathId)
                const frameNode = p0?.frameId ? latestNodesRef.current.find(n => n.id === p0.frameId) : undefined
                if (p0 && p0.anchors.length > 0) {
                    pathBaseMoveRef.current.set(pathId, {
                        params: frameNode?.type === "vectorFrame" ? (frameNode.params ?? {}) as unknown as VectorFrameParams : null,
                        frameNodeId: frameNode?.id ?? null,
                        baseX: p0.anchors[0].x, baseY: p0.anchors[0].y,
                    })
                }
            }
            setVectorPaths(prev => prev.map(p => (p.id === pathId ? { ...p, anchors } : p)))
            return
        }
        const pathBaseGesture = kind === "body" ? pathBaseMoveRef.current.get(pathId) : undefined
        pathBaseMoveRef.current.delete(pathId)
        // A body move re-evaluates membership by the new bbox centre (in:
        // capture, out: release, another frame: retag), folded into the SAME
        // updateVectorPath so a drag-in is ONE undo entry.
        let frameChange: { apply: boolean; frameId: string | null } = { apply: false, frameId: null }
        if (kind === "body") {
            const existing = vectorPathsRef.current.find(p => p.id === pathId)
            // Membership goes by where the path is DRAWN: inside a turned
            // group its stored anchors can leave the Frame while it stays in.
            const G = existing ? memberChainDisplay(chainSrc(), existing) : null
            const at = existing ? restDrawnAnchors({ rotation: existing.rotation, anchors }) : anchors
            const probe: VectorPath = existing
                ? { ...existing, anchors: G ? affineAnchors(at, G) : at }
                : { id: pathId, anchors, closed: false, style: { fill: "none", stroke: "#ffffff", strokeWidth: 1 } } // eslint-disable-line magerie/no-raw-hex-colors -- throwaway frame-capture probe; style never rendered
            const newFrameId = findCapturingFrameForPath(latestNodesRef.current, probe)
            const currentFrameId = existing?.frameId ?? null
            if ((newFrameId ?? null) !== currentFrameId) frameChange = { apply: true, frameId: newFrameId }
        }
        if (!frameChange.apply) {
            setVectorPaths(prev => prev.map(p => (p.id === pathId ? { ...p, anchors } : p)))
            emitAction({ type: "updateVectorPath", pathId, anchors })
        } else {
            // In, out or across: top level where it lands, drawn where it
            // was dropped (#997), as the reducer does it.
            const was = vectorPathsRef.current.find(p => p.id === pathId)
            const moved = vectorPathsRef.current.map(p => (p.id === pathId ? { ...p, anchors } : p))
            const joined = moved.map(p => {
                if (p.id !== pathId) return p
                const rest = { ...p }
                delete rest.parentId
                if (frameChange.frameId) rest.frameId = frameChange.frameId
                else delete rest.frameId
                return rest
            })
            const others = { groups: vectorGroupsRef.current, images: frameImagesRef.current, texts: textsRef.current }
            const reexpressed = reexpressLocal(was?.frameId, { paths: joined, ...others }, { paths: moved, ...others })
            const placed = reexpressed.paths?.[pathId]
            setVectorPaths(prev => prev.map(p => {
                if (p.id !== pathId) return p
                const next = joined.find(x => x.id === pathId)!
                return withPathRotation(placed ? { ...next, anchors: placed } : next, reexpressed)
            }))
            bumpVectorFrameMembership()
            emitAction({ type: "updateVectorPath", pathId, anchors, setFrameId: frameChange.frameId, ...(Object.keys(reexpressed).length > 0 ? { reexpressed } : {}) })
            moveToast(reexpressed)
        }
        // Base-move pin: a same-frame body move compensates any non-base state
        // that ARRANGED this path. A membership change skips it (the old frame's
        // overrides are moot).
        if (!frameChange.apply && pathBaseGesture?.params && pathBaseGesture.frameNodeId && anchors.length > 0) {
            const comp = compensateBaseMove(
                pathBaseGesture.params, pathId,
                anchors[0].x - pathBaseGesture.baseX, anchors[0].y - pathBaseGesture.baseY,
            )
            if (comp !== pathBaseGesture.params) {
                emitAction({ type: "paramChange", nodeId: pathBaseGesture.frameNodeId, paramKey: "states", value: comp.states, previousValue: pathBaseGesture.params.states, interim: false })
            }
        }
    }, [emitAction, bumpVectorFrameMembership, reexpressLocal, editPathPoints])

    // Live preview per drag frame (`"live"`, no history); `"commit"`
    // on release records ONE undo entry.
    const handleVectorPathStyle = useCallback((pathIds: string[], patch: Partial<VectorPathStyle>, phase: ChangePhase) => {
        if (pathIds.length === 0) return
        // Fill / stroke / strokeWidth land as KEYS under THE RULE
        // (frameAnimation.routeStylePatchToKeys). Only SOLID paints: the paint
        // channels hold colours (`Keyframe<string>`), so a gradient patch falls
        // through to the static style write below.
        const keyable = {
            ...(typeof patch.fill === "string" ? { fill: patch.fill } : {}),
            ...(typeof patch.stroke === "string" ? { stroke: patch.stroke } : {}),
            ...(patch.strokeWidth !== undefined ? { strokeWidth: patch.strokeWidth } : {}),
        }
        const routed = routeStylePatchToKeys(pathIds, keyable, vectorPathsRef.current, latestNodesRef.current)
        for (const w of routed.writes) emitAction({ type: "paramChange", nodeId: w.frameId, paramKey: "keyframes", value: w.next.keyframes, previousValue: w.prev.keyframes, interim: phase === "live" })
        pathIds = routed.remaining
        if (pathIds.length === 0) return
        const idSet = new Set(pathIds)
        // Patch OVER each path's own style: a mixed selection has no single
        // current style, so an untouched field keeps its per-path value.
        setVectorPaths(prev => prev.map(p => (idSet.has(p.id) ? { ...p, style: { ...p.style, ...patch } } : p)))
        if (phase === "live") return
        // One action, one undo entry. A single path sends the FULL style, which
        // the App adopts as the draw-time default.
        const one = pathIds.length === 1 ? vectorPathsRef.current.find(p => p.id === pathIds[0]) : undefined
        if (one) emitAction({ type: "setVectorPathStyle", pathId: one.id, style: { ...one.style, ...patch } })
        else emitAction({ type: "setVectorPathStyles", pathIds, patch })
    }, [emitAction])

    // Delete/Backspace on a selected path under the Pointer tool.
    const handleVectorPathDelete = useCallback((pathId: string) => {
        // A deleted member shrinks its frame's contents — refresh the popover.
        if (vectorPathsRef.current.find(p => p.id === pathId)?.frameId) bumpVectorFrameMembership()
        setVectorPaths(prev => prev.filter(p => p.id !== pathId))
        setSelectedVectorPathIds(prev => {
            if (!prev.has(pathId)) return prev
            const next = new Set(prev)
            next.delete(pathId)
            return next
        })
        emitAction({ type: "removeVectorPath", pathId })
    }, [emitAction, bumpVectorFrameMembership])

    // Node rect and Size params in one action (one undo entry).
    // `live`: a field's drag in progress, on the board only.
    const handleSetVectorFrameSize = useCallback((nodeId: string, width: number, height: number, live?: boolean) => {
        const w = Math.max(1, Math.round(width))
        const h = Math.max(1, Math.round(height))
        setNodes(prev => {
            const next = prev.map(n => {
                if (n.id !== nodeId) return n
                const params = (n.params ?? {}) as Record<string, unknown>
                return { ...n, width: w, height: h, params: { ...params, width: w, height: h } }
            })
            latestNodesRef.current = next
            return next
        })
        if (live) return
        emitAction({ type: "setVectorFrameSize", nodeId, width: w, height: h })
    }, [emitAction])

    // Display-size handlers (corner Scale gesture, its preview, Output rows).
    const { handleScaleVectorFrame, applyFrameScaleLocal, handleFrameScalePreview, handleSetVectorFrameOutputSize } = useVectorFrameSizing({
        latestNodesRef, latestConnectionsRef, vectorPathsRef, frameImagesRef, textsRef, vectorGroupsRef,
        setNodes, setVectorPaths, setFrameImages, setTexts, setVectorGroups, setFrameDragOffsets,
        bumpVectorFrameMembership, emitAction,
    })

    // A frame's member paths; buildFrameTree rebuilds the hierarchy from these
    // + getVectorFrameGroups. Reads a ref, so it can sit in the slot ctx
    // without churn; consumers re-read on the membership version bump.
    const getVectorFrameMembers = useCallback((frameNodeId: string): VectorPath[] => {
        return vectorPathsRef.current.filter(p => p.frameId === frameNodeId)
    }, [])

    const getVectorFrameGroups = useCallback((frameNodeId: string): VectorGroup[] => {
        return vectorGroupsRef.current.filter(g => g.frameId === frameNodeId)
    }, [])

    // Text joins a Frame when its ORIGIN lands over it (paths use the bbox
    // centre; a text block has no measured box here), folded into the same
    // updateTextObject. With a NON-BASE state active, the move writes that
    // state's translate override, as for paths and images, with a gesture
    // snapshot so staged writes carry TOTALS.
    const textStateMoveRef = useRef(new Map<string, { params: VectorFrameParams; baseX: number; baseY: number }>())
    // Base-move pin capture: frame params + start position.
    const textBaseMoveRef = useRef(new Map<string, { params: VectorFrameParams | null; frameNodeId: string | null; baseX: number; baseY: number }>())
    // The stored origin at drag start, for the inverse-chain map (#993).
    const textChainRef = useRef(new Map<string, { x: number; y: number }>())
    const handleTextMoveWithCapture = useCallback((id: string, rawX: number, rawY: number, phase: ChangePhase) => {
        // Mixed multi-selection drag: the whole selection follows.
        if (maybeGroupMove("text", id, { x: rawX, y: rawY }, phase)) return
        const src = textsRef.current.find(t => t.id === id)
        // The board drags what it shows: map the screen delta into the stored
        // space under the text's group chain (identity outside one), and
        // judge membership where it is drawn.
        let x = rawX, y = rawY
        let drawnAt = { x: rawX, y: rawY }
        if (src) {
            const chain = { nodes: latestNodesRef.current, paths: vectorPathsRef.current, groups: vectorGroupsRef.current, images: frameImagesRef.current, texts: textsRef.current }
            const start = textChainRef.current.get(id) ?? { x: src.x, y: src.y }
            if (phase === "live") textChainRef.current.set(id, start)
            else textChainRef.current.delete(id)
            const d = memberDeltaToStored(chain, src, rawX - start.x, rawY - start.y)
            x = start.x + d.dx
            y = start.y + d.dy
            const G = memberChainDisplay(chain, src)
            drawnAt = G ? affineApply(G, x, y) : { x, y }
        }
        const frameNode = src?.frameId ? latestNodesRef.current.find(n => n.id === src.frameId) : undefined
        const stateParams = frameNode?.type === "vectorFrame" ? (frameNode.params ?? {}) as unknown as VectorFrameParams : undefined
        // See handleVectorPathEdit.
        if (frameNode && stateParams && src && memberEditTarget(stateParams, id) === "override") {
            let gesture = textStateMoveRef.current.get(id)
            if (!gesture) {
                gesture = { params: stateParams, baseX: src.x, baseY: src.y }
                textStateMoveRef.current.set(id, gesture)
            }
            const next = translateMemberOverride(gesture.params, id, x - gesture.baseX, y - gesture.baseY)
            const write = animationParamWrite(gesture.params, next)
            if (phase === "live") {
                // Publish the WHOLE override (exactly what the commit records). A
                // base+delta mirror under a frozen override is TRANSLATE-ONLY: under a
                // 90-degree override a rightward drag slid the block down.
                const liveT = memberOverrideTransform(next, id)
                if (liveT) setLiveMemberTransform({ frameId: frameNode.id, elementId: id, transform: liveT })
                if (write) {
                    emitAction({ type: "paramChange", nodeId: frameNode.id, paramKey: write.paramKey, value: write.value, previousValue: write.previousValue, interim: true })
                }
                return
            }
            // Commit: base geometry was never touched.
            textStateMoveRef.current.delete(id)
            setLiveMemberTransform(null)
            if (write) {
                emitAction({ type: "paramChange", nodeId: frameNode.id, paramKey: write.paramKey, value: write.value, previousValue: write.previousValue, interim: false })
            }
            return
        }
        // BASE move: capture the start so the commit can PIN arranged non-base
        // states. `src.x` is still pre-gesture on the first call.
        let baseGesture = textBaseMoveRef.current.get(id)
        if (!baseGesture && src) {
            baseGesture = {
                params: frameNode && stateParams ? stateParams : null,
                frameNodeId: frameNode?.id ?? null,
                baseX: src.x, baseY: src.y,
            }
            textBaseMoveRef.current.set(id, baseGesture)
        }
        if (phase === "live") { handleTextMove(id, x, y, "live"); return }
        textBaseMoveRef.current.delete(id)
        const existing = textsRef.current.find(t => t.id === id)
        const currentFrameId = existing?.frameId ?? null
        const nextFrameId = findFrameAtPoint(latestNodesRef.current, drawnAt.x, drawnAt.y)
        if ((nextFrameId ?? null) === currentFrameId) {
            handleTextMove(id, x, y, "commit")
            if (baseGesture?.params && baseGesture.frameNodeId) {
                const comp = compensateBaseMove(baseGesture.params, id, x - baseGesture.baseX, y - baseGesture.baseY)
                if (comp !== baseGesture.params) {
                    emitAction({ type: "paramChange", nodeId: baseGesture.frameNodeId, paramKey: "states", value: comp.states, previousValue: baseGesture.params.states, interim: false })
                }
            }
            return
        }
        // Patch the mirror first so the board + panel agree immediately, then
        // emit ONE action carrying both the move and the membership change:
        // top level where it lands, drawn where it was dropped (#997).
        const moved = textsRef.current.map(t => (t.id === id ? { ...t, x, y } : t))
        const joined = moved.map(t => {
            if (t.id !== id) return t
            const rest = { ...t }
            delete rest.parentId
            delete rest.order
            if (nextFrameId) rest.frameId = nextFrameId
            else delete rest.frameId
            return rest
        })
        const others = { paths: vectorPathsRef.current, groups: vectorGroupsRef.current, images: frameImagesRef.current }
        const reexpressed = reexpressLocal(existing?.frameId, { ...others, texts: joined }, { ...others, texts: moved })
        setTextMembership(id, { frameId: nextFrameId ?? undefined, parentId: undefined, order: undefined })
        handleTextMove(id, x, y, "live")
        const placed = reexpressed.texts?.[id]
        if (placed) setTexts(prev => prev.map(t => (t.id === id ? { ...t, ...placed } : t)))
        bumpVectorFrameMembership()
        emitAction({ type: "updateTextObject", textId: id, x, y, setFrameId: nextFrameId, ...(Object.keys(reexpressed).length > 0 ? { reexpressed } : {}) })
        moveToast(reexpressed)
    }, [handleTextMove, setTextMembership, setTexts, emitAction, bumpVectorFrameMembership, textsRef, maybeGroupMove, reexpressLocal])


    const getVectorFrameImages = useCallback((frameNodeId: string): FrameImageElement[] => {
        return frameImagesRef.current.filter(el => el.frameId === frameNodeId)
    }, [])

    // Also feeds the state thumbnails.
    const getVectorFrameTexts = useCallback((frameNodeId: string): TextObject[] => {
        return textsRef.current.filter(t => t.frameId === frameNodeId)
    }, [textsRef])
    // Asset cache or live node output; ref-reading so the strip's memo holds.
    const { frameImageTexturesRef } = options
    const getFrameImageTextureId = useCallback((el: FrameImageElement): string | null => {
        if (el.source.kind === "asset") return frameImageTexturesRef.current.get(el.source.assetRef)?.textureId ?? null
        return playbackStore?.getSnapshot().nodeOutputTextures.get(el.source.nodeId) ?? null
    }, [playbackStore, frameImageTexturesRef])

    // Nesting mutations: apply locally, then emit one undo entry each.
    const handleReparentVectorItem = useCallback((
        kind: "path" | "image" | "text" | "group", id: string, parentId: string | null, frameId: string | null, order: number,
    ) => {
        const r = applyReparentVectorItem(vectorPathsRef.current, vectorGroupsRef.current, { kind, id, parentId, frameId, order }, frameImagesRef.current, textsRef.current)
        const lists = { paths: r.paths, groups: r.groups, images: r.images ?? frameImagesRef.current, texts: r.texts ?? textsRef.current }
        const fromFrame = (kind === "path" ? vectorPathsRef.current : kind === "image" ? frameImagesRef.current : kind === "text" ? textsRef.current : vectorGroupsRef.current)
            .find(x => x.id === id)?.frameId
        const reexpressed = reexpressLocal(fromFrame, lists)
        const out = applyReexpression(lists, reexpressed)
        // Text lives in useTextTool's mirror, not the (paths, groups, images)
        // triple the pure op rewrites: patch it through the hook.
        if (kind === "text") {
            setTextMembership(id, {
                frameId: frameId ?? undefined,
                parentId: parentId ?? undefined,
                order,
            })
            const moved = reexpressed.texts?.[id]
            if (moved) setTexts(prev => prev.map(t => t.id === id ? { ...t, ...moved } : t))
        } else {
            setVectorPaths(out.paths)
            setVectorGroups(out.groups)
            if (r.images) setFrameImages(out.images)
            if (r.texts) setTexts(out.texts)
        }
        bumpVectorFrameMembership()
        emitAction({ type: "reparentVectorItem", kind, id, parentId, frameId, order, ...(Object.keys(reexpressed).length > 0 ? { reexpressed } : {}) })
        moveToast(reexpressed)
    }, [emitAction, bumpVectorFrameMembership, setTextMembership, setTexts, reexpressLocal])

    const handleCreateVectorGroup = useCallback((group: VectorGroup, children: VectorGroupChildren) => {
        const r = applyCreateVectorGroup(vectorPathsRef.current, vectorGroupsRef.current, { group, ...children }, frameImagesRef.current, textsRef.current)
        const reexpressed = reexpressLocal(group.frameId, r)
        const out = applyReexpression(r, reexpressed)
        setVectorPaths(out.paths)
        setVectorGroups(out.groups)
        if (children.childImageIds?.length) setFrameImages(out.images)
        if (children.childTextIds?.length) setTexts(out.texts)
        bumpVectorFrameMembership()
        emitAction({ type: "createVectorGroup", group, ...children, ...(Object.keys(reexpressed).length > 0 ? { reexpressed } : {}) })
    }, [emitAction, bumpVectorFrameMembership, setVectorPaths, setVectorGroups, setFrameImages, setTexts, reexpressLocal])

    const handleUngroupVectorGroup = useCallback((groupId: string) => {
        const frameId = vectorGroupsRef.current.find(g => g.id === groupId)?.frameId
        const r = applyUngroupVectorGroup(vectorPathsRef.current, vectorGroupsRef.current, groupId, frameImagesRef.current, textsRef.current)
        // The group's step at the playhead is baked into its children.
        const reexpressed = reexpressLocal(frameId, r)
        const out = applyReexpression(r, reexpressed)
        setVectorPaths(out.paths)
        setVectorGroups(out.groups)
        setFrameImages(out.images)
        setTexts(out.texts)
        bumpVectorFrameMembership()
        emitAction({ type: "ungroupVectorGroup", groupId, ...(Object.keys(reexpressed).length > 0 ? { reexpressed } : {}) })
        if (reexpressed.droppedKeys && magerie.progress) magerie.progress.done(magerie.progress.start("Ungrouped. Its animation was dropped.", 1))
    }, [emitAction, bumpVectorFrameMembership, setVectorPaths, setVectorGroups, setFrameImages, setTexts, reexpressLocal])

    // The group row's ✕ (#987) and Delete on selected groups: the groups and
    // everything in them, one action. Returns the members that went.
    const removeVectorGroups = useCallback((groupIds: readonly string[]): ReadonlySet<string> => {
        const r = applyRemoveVectorGroup(vectorPathsRef.current, vectorGroupsRef.current, groupIds, frameImagesRef.current, textsRef.current)
        if (r.groups.length === vectorGroupsRef.current.length) return new Set()
        const kept = new Set([...r.paths, ...r.images, ...r.texts].map(x => x.id))
        const gone = new Set([...vectorPathsRef.current, ...frameImagesRef.current, ...textsRef.current].map(x => x.id).filter(id => !kept.has(id)))
        setVectorPaths(r.paths)
        setVectorGroups(r.groups)
        setFrameImages(r.images)
        setTexts(r.texts)
        setSelectedVectorPathIds(prev => {
            if (![...prev].some(id => gone.has(id))) return prev
            return new Set([...prev].filter(id => !gone.has(id)))
        })
        bumpVectorFrameMembership()
        const ids = vectorGroupsRef.current.filter(g => groupIds.includes(g.id)).map(g => g.id)
        emitAction({ type: "removeVectorGroup", groupId: ids[0], ...(ids.length > 1 ? { groupIds: ids } : {}) })
        return gone
    }, [emitAction, bumpVectorFrameMembership, setVectorPaths, setVectorGroups, setFrameImages, setTexts, setSelectedVectorPathIds])
    const handleRemoveVectorGroup = useCallback((groupId: string) => { removeVectorGroups([groupId]) }, [removeVectorGroups])

    const handleSetVectorGroupProps = useCallback((props: {
        groupId: string; name?: string; visible?: boolean; locked?: boolean; collapsed?: boolean; transient?: boolean; live?: boolean
        transform?: VectorGroupTransform | null
    }) => {
        setVectorGroups(applySetVectorGroupProps(vectorGroupsRef.current, props))
        // A field's live move is the board's alone, as a box drag's is.
        if (props.live) return
        // A collapse toggle is transient (no undo, no re-raster); other props
        // bump so the panel and raster refresh.
        if (!props.transient) bumpVectorFrameMembership()
        emitAction({ type: "setVectorGroupProps", ...props })
    }, [emitAction, bumpVectorFrameMembership])

    /** One path for every mask edit, the list carried whole. Bumps membership
     *  so the panel, coverage textures and raster re-resolve. */
    const handleSetVectorMasks = useCallback((groupId: string, masks: VectorMask[], live?: boolean) => {
        setVectorGroups(prev => prev.map(g => {
            if (g.id !== groupId) return g
            if (masks.length === 0) { const { masks: _drop, ...rest } = g; return rest }
            return { ...g, masks }
        }))
        bumpVectorFrameMembership()
        if (live) return
        emitAction({ type: "setVectorMasks", groupId, masks })
    }, [emitAction, bumpVectorFrameMembership, setVectorGroups])

    /** Not a style patch: out of VectorPathStyle, so out of the paint keyframe
     *  channels too. */
    const handleSetMemberBlend = useCallback((memberIds: string[], mode: VectorBlendMode) => {
        const apply = <T extends { id: string; blendMode?: VectorBlendMode }>(list: T[]): T[] =>
            list.map(m => {
                if (!memberIds.includes(m.id)) return m
                if (mode === "normal") { const { blendMode: _d, ...rest } = m; return rest as T }
                return { ...m, blendMode: mode }
            })
        setVectorPaths(prev => apply(prev))
        setFrameImages(prev => apply(prev))
        setTexts(prev => apply(prev))
        bumpVectorFrameMembership()
        emitAction({ type: "setVectorMemberBlend", memberIds, blendMode: mode })
    }, [emitAction, bumpVectorFrameMembership, setVectorPaths, setFrameImages, setTexts])

    // The keys' stacking order (frameMemberOrder): applied here, then emitted.
    const handleReorderVectorItems = useCallback((items: VectorItemOrder[]) => {
        if (items.length === 0) return
        const out = applyItemOrders({ paths: vectorPathsRef.current, groups: vectorGroupsRef.current, images: frameImagesRef.current, texts: textsRef.current }, items)
        setVectorPaths(out.paths)
        setVectorGroups(out.groups)
        setFrameImages(out.images)
        setTexts(out.texts)
        bumpVectorFrameMembership()
        emitAction({ type: "reorderVectorItems", items })
    }, [emitAction, bumpVectorFrameMembership, setVectorPaths, setVectorGroups, setFrameImages, setTexts])

    // W / H typed in Contents: the members' design geometry, one entry.
    // `live`: a field's drag, on the board only, as an arc handle's.
    const handleSetMemberSizes = useCallback((writes: MemberSizeWrite[], live?: boolean) => {
        if (writes.length === 0) return
        const out = applyMemberSizes({ paths: vectorPathsRef.current, images: frameImagesRef.current, texts: textsRef.current }, writes)
        setVectorPaths(out.paths)
        setFrameImages(out.images)
        setTexts(out.texts)
        if (live) return
        bumpVectorFrameMembership()
        emitAction({ type: "setVectorMemberSizes", writes })
    }, [emitAction, bumpVectorFrameMembership, setVectorPaths, setFrameImages, setTexts])

    // An eye or lock press (#1009): the flags and the animated Frames' eye
    // writes, one entry.
    const handleHideLockVectorItems = useCallback((action: Extract<VectorMemberAction, { type: "hideLockVectorItems" }>) => {
        if (action.items.length === 0) return
        const before = { paths: vectorPathsRef.current, groups: vectorGroupsRef.current, images: frameImagesRef.current, texts: textsRef.current }
        const r = applyHideLock(before, latestNodesRef.current, action)
        if (r.lists.paths !== before.paths) setVectorPaths(r.lists.paths)
        if (r.lists.groups !== before.groups) setVectorGroups(r.lists.groups)
        if (r.lists.images !== before.images) setFrameImages(r.lists.images)
        if (r.lists.texts !== before.texts) setTexts(r.lists.texts)
        if (r.frameWrites.length > 0) {
            const writes = new Map(r.frameWrites.map(w => [w.nodeId, w]))
            setNodes(prev => prev.map(n => {
                const w = writes.get(n.id)
                return w ? { ...n, params: { ...n.params, [w.paramKey]: w.value } } : n
            }))
        }
        bumpVectorFrameMembership()
        emitAction(action)
    }, [emitAction, bumpVectorFrameMembership, setVectorPaths, setVectorGroups, setFrameImages, setTexts, setNodes])

    // The joint box's commit: every element and Frame write it makes, one entry.
    const handleTransformFrameMembers = useCallback((action: Extract<VectorMemberAction, { type: "transformFrameMembers" }>) => {
        const before = {
            nodes: latestNodesRef.current, connections: [],
            annotations: { strokes: [], paths: vectorPathsRef.current, groups: vectorGroupsRef.current, images: frameImagesRef.current, texts: textsRef.current },
        }
        const after = applyJointTransform(before, action.items, action.m)
        if (after === before) return
        const a = after.annotations!
        if (a.paths !== before.annotations.paths) setVectorPaths(a.paths ?? [])
        if (a.groups !== before.annotations.groups) setVectorGroups(a.groups ?? [])
        if (a.images !== before.annotations.images) setFrameImages(a.images ?? [])
        if (a.texts !== before.annotations.texts) setTexts(a.texts ?? [])
        const params = new Map(after.nodes.filter((n, k) => n !== before.nodes[k]).map(n => [n.id, n.params]))
        if (params.size > 0) setNodes(prev => prev.map(n => params.has(n.id) ? { ...n, params: params.get(n.id)! } : n))
        bumpVectorFrameMembership()
        // A field's live step is the board's alone.
        if (action.live) return
        emitAction(action)
    }, [emitAction, bumpVectorFrameMembership, latestNodesRef, setVectorPaths, setVectorGroups, setFrameImages, setTexts, setNodes])

    /** The rest opacity (#998), like blend a plain member property. */
    const handleSetMemberOpacity = useCallback((opacities: Record<string, number>, live?: boolean) => {
        const apply = <T extends { id: string; opacity?: number }>(list: T[]): T[] =>
            list.map(m => opacities[m.id] !== undefined ? withRestOpacity(m, opacities[m.id]) : m)
        setVectorPaths(prev => apply(prev))
        setFrameImages(prev => apply(prev))
        setTexts(prev => apply(prev))
        // The board reads a member's opacity with its membership.
        bumpVectorFrameMembership()
        if (live) return
        emitAction({ type: "setVectorMemberOpacity", opacities })
    }, [emitAction, bumpVectorFrameMembership, setVectorPaths, setFrameImages, setTexts])

    /** A member's name, a plain member property as opacity is. */
    const handleSetMemberName = useCallback((memberId: string, name: string) => {
        const apply = <T extends { id: string; name?: string }>(list: T[]): T[] =>
            list.map(m => m.id === memberId ? { ...m, name } : m)
        setVectorPaths(prev => apply(prev))
        setFrameImages(prev => apply(prev))
        setTexts(prev => apply(prev))
        bumpVectorFrameMembership()
        emitAction({ type: "setVectorMemberName", memberId, name })
    }, [emitAction, bumpVectorFrameMembership, setVectorPaths, setFrameImages, setTexts])

    /** An ellipse's arc: the same pathWithArc as the graph applies, so the
     *  board and the document agree. A live move stays on the board. */
    const handleSetPathArc = useCallback((action: Extract<VectorMemberAction, { type: "setVectorPathArc" }>) => {
        setVectorPaths(prev => prev.map(p => (p.id === action.pathId ? pathWithArc(p, action.arc) ?? p : p)))
        if (action.live) return
        bumpVectorFrameMembership()
        emitAction(action)
    }, [emitAction, bumpVectorFrameMembership, setVectorPaths])

    /** The panel's action IS the graph action: applied, then emitted. */
    const handleVectorMemberAction = useCallback((action: VectorMemberAction) => {
        switch (action.type) {
            case "reparentVectorItem":
                handleReparentVectorItem(action.kind, action.id, action.parentId, action.frameId, action.order)
                return
            case "createVectorGroup": {
                const { type: _type, group, reexpressed: _re, ...children } = action
                handleCreateVectorGroup(group, children)
                return
            }
            case "ungroupVectorGroup":
                handleUngroupVectorGroup(action.groupId)
                return
            case "removeVectorGroup":
                handleRemoveVectorGroup(action.groupId)
                return
            case "setVectorGroupProps": {
                const { type: _type, ...props } = action
                handleSetVectorGroupProps(props)
                return
            }
            case "setVectorMasks":
                handleSetVectorMasks(action.groupId, action.masks, action.live)
                return
            case "setVectorMemberBlend":
                handleSetMemberBlend(action.memberIds, action.blendMode)
                return
            case "reorderVectorItems":
                handleReorderVectorItems(action.items)
                return
            case "hideLockVectorItems":
                handleHideLockVectorItems(action)
                return
            case "setVectorMemberSizes":
                handleSetMemberSizes(action.writes, action.live)
                return
            case "setVectorMemberOpacity":
                handleSetMemberOpacity(action.opacities, action.live)
                return
            case "setVectorMemberName":
                handleSetMemberName(action.memberId, action.name)
                return
            case "setVectorPathArc":
                handleSetPathArc(action)
                return
            case "transformFrameMembers":
                handleTransformFrameMembers(action)
                return
        }
    }, [handleReparentVectorItem, handleCreateVectorGroup, handleUngroupVectorGroup, handleRemoveVectorGroup, handleSetVectorGroupProps,
        handleSetVectorMasks, handleSetMemberBlend, handleSetMemberOpacity, handleSetMemberName, handleSetPathArc, handleReorderVectorItems, handleHideLockVectorItems, handleTransformFrameMembers, handleSetMemberSizes])

    return {
        maybeGroupMove,
        handleVectorPathEdit,
        handleVectorPathStyle,
        handleVectorPathDelete,
        handleSetVectorFrameSize,
        handleScaleVectorFrame,
        applyFrameScaleLocal,
        handleFrameScalePreview,
        handleSetVectorFrameOutputSize,
        getVectorFrameMembers,
        getVectorFrameGroups,
        handleTextMoveWithCapture,
        getVectorFrameImages,
        getVectorFrameTexts,
        getFrameImageTextureId,
        handleVectorMemberAction,
        removeVectorGroups,
        dropAcrossFrames,
    }
}

/** A live morph preview edits the base, and a turned path turns about its
 *  base's box centre, so `next` shifts by (I - R)(c0 - c) to keep the turn
 *  about `was`'s centre: the pose then draws exactly where it is dragged. */
function keepTurnCentre(next: VectorAnchor[], was: readonly VectorAnchor[], rotation: number | undefined): VectorAnchor[] {
    if (!rotation) return next
    const c0 = anchorBoxCentre(was), c = anchorBoxCentre(next)
    const dx = c0.x - c.x, dy = c0.y - c.y
    const cos = Math.cos(rotation), sin = Math.sin(rotation)
    const sx = dx - (cos * dx - sin * dy), sy = dy - (sin * dx + cos * dy)
    return next.map(a => ({ ...a, x: a.x + sx, y: a.y + sy }))
}
