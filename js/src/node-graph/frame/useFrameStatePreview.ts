// Board-local play preview for Frame animation (States and Keyframes). One
// ticker for the one previewing frame; each tick resolves overrides with the
// SHARED evaluator (pipeline-core/frameAnimation), so preview == raster ==
// bake by construction. Idle frames keep their authoring look: the selected
// arrangement (States) or the tracks at the authoring playhead (Keyframes,
// resolved here because it needs the members' pivots).
//
// Playback does NOT re-render React: the ticker publishes its time on the
// preview-time channel and hands the resolved state to the native lane
// (hooks/useFramePlaybackLane), which writes the member elements. A per-tick
// setState re-rendered NodeGraph ~28x/s at ~16 ms on a 93-member Lottie and
// stuttered pans.

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useFramePlaybackLane, type FramePlaybackLaneSources } from "./useFramePlaybackLane"
import { frameIsAnimated, isKeyframesMode, keyframePlayhead, keyframesClock, keyframesHaveKeys, resolveFrameAnimation, groupTransformIsIdentity } from "../../pipeline-core"
import { setKeyframePlayhead, snapToFrame } from "./frameKeyframes"
import { anchorEditStaysOpen } from "./frameAnimation"
import type { SubscribePreviewTime } from "../PreviewClockContext"
import { computeFrameStateRenderData } from "./frameStates"
import { computeFrameMembers } from "./vectorFrameCapture"
import { frameGroupResolveInputs } from "./frameGroupChain"
import type { GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import type { SharedValue } from "../../animation"
import type { VectorFrameParams, FrameStateOverride, FrameStateTransform } from "../../node-types"
import type { ChangePhase } from "../../utils"
import type { FrameStateRenderData } from "./types"
import { boardNow } from "../../determinism"

/** A resolved transform that leaves the member where its base shape is (the
 *  pivot is irrelevant when nothing moves). */
function isIdentityTransform(t: FrameStateTransform): boolean {
    return t.translate.x === 0 && t.translate.y === 0 && t.scale.x === 1 && t.scale.y === 1 && t.rotation === 0
}

export interface UseFrameStatePreviewResult {
    /** frameId -> render data for the committed-paths overlay. */
    frameStateData: Map<string, FrameStateRenderData> | undefined
    /** Toggle play preview for a frame (stops any other frame's preview). */
    toggleStatePreview: (frameId: string) => void
    statePreviewFrameId: string | null
    /** Keyframes scrub: the board follows the ruler drag LIVE here; the
     *  playhead PARAM is written once on release (one raster re-run). null
     *  clears. */
    scrubPlayhead: (frameId: string, t: number | null) => void
    /** Live tick channel for the panel needle (PreviewClockContext). */
    subscribePreviewTime: SubscribePreviewTime
}

/** Writes a param the way NodeGraph's handleParamChange does
 *  (`phase`, then `transient`). */
export type PreviewParamWriter = (nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase, transient?: boolean) => void

export function useFrameStatePreview(
    nodes: readonly GraphNode[],
    vectorPaths: readonly VectorPath[],
    vectorGroups: readonly VectorGroup[] | undefined,
    frameImages: readonly FrameImageElement[] = [],
    texts: readonly TextObject[] = [],
    /** Stop lands the Keyframes playhead where playback stopped (After
     *  Effects convention: the time indicator stays put). Transient write. */
    onParamChange?: PreviewParamWriter,
    /** Clip rects (clipping frames), for the native lane's mask coverage. */
    frameClips?: Map<string, { x: number; y: number; width: number; height: number }>,
    /** Live board zoom, read at tick time for the coverage resolution. */
    viewportScale?: SharedValue<number>,
    /** Elapsed-time clock in ms, default `Date.now` (see NodeGraph's
     *  `previewClock`). */
    previewClock?: () => number,
): UseFrameStatePreviewResult {
    // Through a ref so a re-render never restarts a running preview. The
    // evaluator is a pure function of t, so this is the animation's only contact
    // with real time.
    const clockRef = useRef(previewClock); clockRef.current = previewClock
    const now = useCallback(() => (clockRef.current ?? boardNow)(), [])

    const [preview, setPreview] = useState<{ frameId: string; t: number } | null>(null)
    const nodesRef = useRef(nodes); nodesRef.current = nodes
    const pathsRef = useRef(vectorPaths); pathsRef.current = vectorPaths
    const groupsRef = useRef(vectorGroups ?? []); groupsRef.current = vectorGroups ?? []
    const imagesRef = useRef(frameImages); imagesRef.current = frameImages
    const textsRef = useRef(texts); textsRef.current = texts
    // The live tick clock. `preview.t` only moves when the React tick is in
    // use; under the native lane this is the one true time.
    const previewTimeRef = useRef(0)
    const laneActiveRef = useRef(false)
    // Bumped at every play start and stop, and carried in the playing frame's
    // render data, so the stop render ALWAYS rebuilds that frame's mask
    // coverage. Without it a mask whose pose happens to land back where it
    // started keeps the texture the lane owns - and the lane releases it.
    const laneEpochRef = useRef(0)
    const laneSourcesRef = useRef<FramePlaybackLaneSources>({ paths: vectorPaths, groups: vectorGroups ?? [], images: frameImages, texts, clips: frameClips, viewportScale })
    laneSourcesRef.current = { paths: vectorPaths, groups: vectorGroups ?? [], images: frameImages, texts, clips: frameClips, viewportScale }
    const lane = useFramePlaybackLane(laneSourcesRef)

    // One resolve per frame that needs it: the playing frame at the ticker
    // clock, plus every idle Keyframes frame with keys at its playhead. The
    // member list comes from the raster's own builder, so anything that rasters
    // is previewable (a hand-rolled list once missed text). Hoisted so the
    // ticker calls it too: the lane resolves with no render.
    const resolveRenderData = useCallback(
        (n: GraphNode, params: VectorFrameParams, playing: boolean, t: number, suppressAnchorEdit: boolean, playheadOverride?: number, live = false, idleKeyframes = false, nativeLane = false): FrameStateRenderData => {
            const members = computeFrameMembers(n, pathsRef.current as VectorPath[], groupsRef.current as VectorGroup[], imagesRef.current as FrameImageElement[], textsRef.current as TextObject[])
            const elementIds = members.map((m, i) => m.id ?? `#${i}`)
            const pivots = new Map<string, { x: number; y: number }>()
            for (const m of members) if (m.id && m.pivot) pivots.set(m.id, m.pivot)
            // Masks are keyable geometry too: without their ids a mask sits at its
            // base while the art it clips animates (the raster's rule).
            const seenMask = new Set<string>()
            for (const m of members) {
                if (!m.masks) continue
                for (const mk of m.masks) if (!seenMask.has(mk.id)) { seenMask.add(mk.id); elementIds.push(mk.id) }
            }
            // Groups as real parents (#993): a group's keys and states resolve
            // beside its members', outside the stagger.
            const elements: Array<{ id: string; parentId?: string }> = []
            for (const p of pathsRef.current) if (p.frameId === n.id) elements.push({ id: p.id, parentId: p.parentId })
            for (const e of imagesRef.current) if (e.frameId === n.id) elements.push({ id: e.id, parentId: e.parentId })
            for (const x of textsRef.current) if (x.frameId === n.id) elements.push({ id: x.id, parentId: x.parentId })
            const groupInputs = frameGroupResolveInputs(n.id, groupsRef.current, members, new Map(elements.map(e => [e.id, e.parentId])))
            for (const id of groupInputs.groupIds) elementIds.push(id)
            groupInputs.pivots.forEach((p, id) => pivots.set(id, p))
            const groupIds = groupInputs.groupIds.length > 0 ? new Set(groupInputs.groupIds) : undefined
            const resolved = resolveFrameAnimation(params, { playing, time: t, elementIds, pivots, playheadOverride, groupIds })
            // An entry with EMPTY overrides still marks override-edit mode: the live
            // gesture channel merges into it and the anchor chrome reads the flag
            // (else the first key drag showed nothing until release).
            const overrides: Record<string, FrameStateOverride> = {}
            resolved?.forEach((r, id) => { overrides[id] = { transform: r.transform, opacity: r.opacity, visible: r.visible, ...(r.trim ? { trim: r.trim } : {}), ...(r.style ? { style: r.style } : {}), ...(r.anchors ? { anchors: r.anchors } : {}), ...(r.arc ? { arc: r.arc } : {}) } })
            // Morph authoring: idle Keyframes members without transform / trim keys
            // keep anchor editing (a drag is a morph key).
            let anchorEditMembers = idleKeyframes && suppressAnchorEdit
                ? new Set(elementIds.filter(id => anchorEditStaysOpen(params, id)))
                : undefined
            // At playhead 0 the anchor chrome draws the BASE shape, so a member keyed
            // off its base at 0 (a Position key, a typed Rotation) stands the chrome
            // down and the transform box edits the keyed pose.
            let suppress = suppressAnchorEdit
            if (idleKeyframes && !suppressAnchorEdit) {
                const displaced = new Set<string>()
                resolved?.forEach((r, id) => { if (!isIdentityTransform(r.transform)) displaced.add(id) })
                if (displaced.size > 0) {
                    suppress = true
                    anchorEditMembers = new Set(elementIds.filter(id => !displaced.has(id)))
                }
            }
            // A member a group moves keeps its anchor chrome: VectorEditOverlay
            // draws it through the chain and maps an edit back (#993).
            return {
                origin: { x: n.x, y: n.y },
                overrides,
                suppressAnchorEdit: suppress,
                ...(anchorEditMembers ? { anchorEditMembers } : {}),
                ...(live ? { liveTransforms: true } : {}),
                ...(nativeLane ? { nativeLane: true, laneEpoch: laneEpochRef.current } : {}),
            }
        },
        [],
    )

    const writerRef = useRef(onParamChange); writerRef.current = onParamChange
    const listenersRef = useRef(new Map<string, Set<(t: number | null) => void>>())
    const subscribePreviewTime = useCallback<SubscribePreviewTime>((frameId, listener) => {
        let set = listenersRef.current.get(frameId)
        if (!set) { set = new Set(); listenersRef.current.set(frameId, set) }
        set.add(listener)
        return () => { set!.delete(listener) }
    }, [])
    const notify = useCallback((frameId: string, t: number | null) => {
        listenersRef.current.get(frameId)?.forEach(l => l(t))
    }, [])
    const [scrub, setScrub] = useState<{ frameId: string; t: number } | null>(null)
    const scrubPlayhead = useCallback((frameId: string, t: number | null) => {
        setScrub(t === null ? null : { frameId, t })
    }, [])
    const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
    const previewRef = useRef(preview); previewRef.current = preview

    const stop = useCallback(() => {
        if (timerRef.current) clearInterval(timerRef.current)
        timerRef.current = null
        const cur = previewRef.current
        const wasLane = laneActiveRef.current
        laneActiveRef.current = false
        laneEpochRef.current++
        setPreview(null)
        if (!cur) { if (wasLane) lane.reset(); return }
        notify(cur.frameId, null)
        // Land the playhead (Keyframes only; States has no playhead).
        const n = nodesRef.current.find(nn => nn.id === cur.frameId)
        const params = n?.params as VectorFrameParams | undefined
        if (!n || !params || !isKeyframesMode(params) || !params.keyframes) { if (wasLane) lane.reset(); return }
        // The lane does not setState per tick, so `cur.t` is frozen at the
        // play-start value - the live clock is the ref.
        const stoppedAt = wasLane ? previewTimeRef.current : cur.t
        const t = snapToFrame(keyframesClock(params.keyframes, stoppedAt), params.keyframes.fps ?? 30)
        const next = setKeyframePlayhead(params, t)
        if (wasLane) {
            // Hand the elements over at EXACTLY the state the idle render is
            // about to show. React's prop diff never saw the lane's writes, so
            // any member it decides not to rewrite has to already be right.
            lane.reset()
            lane.push(cur.frameId, resolveRenderData(n, next, false, 0, keyframePlayhead(next) > 0, undefined, false, true), true)
        }
        if (next.keyframes !== params.keyframes && writerRef.current) writerRef.current(n.id, "keyframes", next.keyframes, "commit", true)
    }, [notify, lane, resolveRenderData])

    const toggleStatePreview = useCallback((frameId: string) => {
        const wasPlaying = timerRef.current !== null
        const sameFrame = previewRef.current?.frameId === frameId
        stop()
        if (wasPlaying && sameFrame) return
        const startedAt = now()
        const node = nodesRef.current.find(nn => nn.id === frameId)
        const useLane = !!node && lane.applies(frameId)
        laneActiveRef.current = useLane
        previewTimeRef.current = 0
        laneEpochRef.current++
        timerRef.current = setInterval(() => {
            const t = (now() - startedAt) / 1000
            previewTimeRef.current = t
            notify(frameId, t)
            if (!laneActiveRef.current) { setPreview({ frameId, t }); return }
            // The whole point: no setState, no render - resolve and write.
            const n = nodesRef.current.find(nn => nn.id === frameId)
            if (!n) return
            lane.push(frameId, resolveRenderData(n, (n.params ?? {}) as unknown as VectorFrameParams, true, t, true, undefined, false, false, true))
        }, 33)
        setPreview({ frameId, t: 0 })
        notify(frameId, 0)
        // Seed AFTER the play-start state is decided: the lane's first tick
        // then rewrites only what actually moved, and a static mask keeps the
        // texture React built for it.
        if (useLane && node) lane.seed(frameId, resolveRenderData(node, (node.params ?? {}) as unknown as VectorFrameParams, true, 0, true, undefined, false, false, true))
    }, [stop, notify, lane, resolveRenderData, now])

    useEffect(() => () => {
        if (timerRef.current) clearInterval(timerRef.current)
    }, [])

    const frameStateData = useMemo(() => {
        let map = computeFrameStateRenderData(nodes)
        const resolveInto = (n: GraphNode, params: VectorFrameParams, playing: boolean, t: number, suppressAnchorEdit: boolean, playheadOverride?: number, live = false, idleKeyframes = false, nativeLane = false) => {
            if (!map) map = new Map()
            map.set(n.id, resolveRenderData(n, params, playing, t, suppressAnchorEdit, playheadOverride, live, idleKeyframes, nativeLane))
        }
        for (const n of nodes) {
            if (n.type !== "vectorFrame") continue
            const params = (n.params ?? {}) as unknown as VectorFrameParams
            if (preview && preview.frameId === n.id && frameIsAnimated(params)) {
                // Anchor editing stays suppressed DURING PLAYBACK: the edit overlay
                // renders a member at its BASE position, so it would drop out of the
                // animation. The live tick time, not `preview.t`: this memo doesn't re-run
                // per tick under the lane, and a render from anything else (a node drag)
                // must place members where the animation is NOW.
                resolveInto(n, params, true, laneActiveRef.current ? previewTimeRef.current : preview.t, true, undefined, !laneActiveRef.current, false, laneActiveRef.current)
            } else if (scrub && scrub.frameId === n.id && isKeyframesMode(params)) {
                // Live scrub: the ruler drag drives the board at the dragged
                // time (clamped like the playhead; no param write yet).
                resolveInto(n, params, false, 0, true, scrub.t, true)
            } else if (isKeyframesMode(params) && (keyframesHaveKeys(params.keyframes) || keyframePlayhead(params) > 0)) {
                // Idle Keyframes: what the user is looking at while they key.
                // Geometry (anchor) edits are base-only, so they are
                // suppressed whenever the playhead is past 0 (THE RULE).
                resolveInto(n, params, false, 0, keyframePlayhead(params) > 0, undefined, false, true)
            } else {
                // Groups that move (#993): a rest transform needs the Frame's
                // origin on the board even with no animation, and the members
                // a group moves (here or in the held state) lose anchor chrome.
                const entry = map?.get(n.id)
                if (vectorGroups?.some(g => g.frameId === n.id && (!groupTransformIsIdentity(g.transform) || entry?.overrides[g.id] !== undefined))) {
                    resolveInto(n, params, false, 0, entry?.suppressAnchorEdit ?? false)
                }
            }
        }
        return map
    }, [nodes, preview, scrub, vectorPaths, vectorGroups, frameImages, texts, resolveRenderData])

    return { frameStateData, toggleStatePreview, statePreviewFrameId: preview?.frameId ?? null, scrubPlayhead, subscribePreviewTime }
}
