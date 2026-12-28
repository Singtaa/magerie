// Presentational: every mutation goes back through the callbacks the timeline
// wires into its timelineOps commit funnel.

import React, { useEffect, useMemo, useRef, useState } from "react"
import type { MutableRefObject } from "react"
import { View, Text, Pressable, Path, Image } from "../../components"
import { useColors, useTypography } from "../../theme"
import { getPortColor } from "../../graph-model"
import { Tooltip } from "../../tooltip"
import { nudgeClip, trimClipEnd, SIGNAL_BINDABLE_PARAMS, setClipSignalBinding, clearClipSignalBinding, clearClipSignalGraph, normalizeKind, maxTransitionDuration, adjacentNextClip, setClipTransitionOut, setClipLoop, extendClipToEnd, setVolumePointAt, moveVolumePoint, removeVolumePoint, clearVolumeRamps, volumeAtTime, setTransformKeyAt, removeTransformKey, clearTransformKeys, setClipFit, setClipTransform, setClipFades, findClip, splitClipAt, placeClip, addTrack, generateClipId, mergeClips, detachAudio, deleteClip, rippleDeleteClip, insertTrackAt, removeTrackAt, setTrackEnabled, snapTime, collectSnapCandidates, SIGNAL_CHANNELS_STATE_KEY, hasPendingAudioEnvelopes, decodeRegionRef, EPS } from "../../video"
import { computeTimelineLaneLayout } from "../videoNodeShared"
import { hexAlpha } from "../../utils"
import { resolveUpstreamVideoSources } from "../../video"
import { useNodeOutputTexture, type PlaybackStore } from "../../pipeline"
import type { TimelineTrack, TimelineClip, GetSourceDuration, ClipFitMode, ClipTransform, TransitionOut, SignalBindableParam } from "../../video"
import type { MenuItemOrSeparator, ContextMenuPosition } from "../../components"
import type { PointerEvent } from "../../styles"
import type { TransitionDropRequest, TimelineDropRequest } from "../hooks"
import { sampleChannelInSpan } from "../../signal"
import type { SignalChannel } from "../../signal"
import type { TimelineDropResolver } from "../videoNodeShared"
import type { SignalChannelOption } from "../../video"
import type { ChangePhase } from "../../utils"
import { runAsOneStep } from "../../actions"
import { useLiveValue } from "./liveValue"
import type { LiveValue } from "./liveValue"

export function TimelineGutter({ nodeId, top, width, height, tracks, laneHeight, laneTop, laneLabel, onLaneMenu, onToggleMute, onToggleSolo }: {
    nodeId: string
    top: number
    width: number
    height: number
    tracks: TimelineTrack[]
    laneHeight: number
    laneTop: (ti: number) => number
    laneLabel: (ti: number) => string
    onLaneMenu: (ti: number, x: number, y: number) => void
    onToggleMute: (ti: number) => void
    onToggleSolo: (ti: number) => void
}) {
    const colors = useColors()
    const typo = useTypography()
    const toggle = (ti: number, kind: "mute" | "solo", active: boolean | undefined, tip: string, glyph: string, onBg: string, onPress: () => void) => (
        <Tooltip description={tip} testID={`timeline-lane-${kind}-tip-${nodeId}-${ti}`}>
            <Pressable
                testID={`timeline-lane-${kind}-${nodeId}-${ti}`}
                onPress={onPress}
                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                style={({ hovered }) => ({
                    width: 12, height: 12, borderRadius: 3, alignItems: "center", justifyContent: "center",
                    backgroundColor: active ? onBg : (hovered ? colors.surfaceHover : "transparent"),
                })}
            >
                <Text style={{ fontSize: 8, fontWeight: "semibold", color: active ? colors.background : colors.textSecondary }}>{glyph}</Text>
            </Pressable>
        </Tooltip>
    )
    return (
        <View
            testID={`timeline-gutter-${nodeId}`}
            style={{ position: "absolute", top, left: 0, width, height, overflow: "hidden", pointerEvents: "box-none" }}
        >
            {tracks.map((t, ti) => (
                <View
                    key={`gl-${ti}`}
                    style={{
                        position: "absolute", top: laneTop(ti), left: 0, right: 0, height: laneHeight,
                        alignItems: "center", justifyContent: "center", gap: 2, pointerEvents: "box-none",
                    }}
                >
                    {/* The lane number is the per-lane gutter menu target
                        (right-click) + dims when the lane is disabled. */}
                    <View onPointerDown={(e: PointerEvent) => { if (e.button === 2) { e.stopPropagation(); onLaneMenu(ti, e.x, e.y) } }}>
                        <Text
                            testID={`timeline-lanelabel-${nodeId}-${ti}`}
                            style={{ fontSize: typo.fontSizeXs, color: t.enabled === false ? hexAlpha(colors.textSecondary, 0.4) : colors.textSecondary }}
                        >
                            {laneLabel(ti)}
                        </Text>
                    </View>
                    <View style={{ flexDirection: "row", gap: 2 }}>
                        {toggle(ti, "mute", t.muted, "Mute lane", "M", colors.error, () => onToggleMute(ti))}
                        {toggle(ti, "solo", t.solo, "Solo lane", "S", colors.accent, () => onToggleSolo(ti))}
                    </View>
                </View>
            ))}
        </View>
    )
}

/** The playhead line. Follows the playhead itself, so a playing Monitor
 *  moves it without re-rendering the Timeline (#1056). */
export function TimelinePlayhead({ nodeId, playhead, timeToX, contentWidth, left, height, color }: {
    nodeId: string
    playhead: LiveValue<number>
    timeToX: (t: number) => number
    contentWidth: number
    left: number
    height: number
    color: string
}) {
    const x = timeToX(useLiveValue(playhead))
    if (x < 0 || x > contentWidth) return null
    return (
        <View
            testID={`timeline-playhead-${nodeId}`}
            style={{ position: "absolute", left: left + x, top: 0, width: 1, height, backgroundColor: color, pointerEvents: "none" }}
        />
    )
}

// Test-only probes: suites string-match these formats, so keep them stable.

function DebugPlayhead({ nodeId, playhead }: { nodeId: string; playhead: LiveValue<number> }) {
    const t = useLiveValue(playhead)
    return <Text testID={`timeline-debug-playhead-${nodeId}`}>{t.toFixed(2)}</Text>
}

export function TimelineDebugState({ nodeId, selectedClipId, tracks, displayTracks, playhead, bodyRenders, pxPerSec, offsetSec, trimDragUI, compW, compH, compFps }: {
    nodeId: string
    selectedClipId: string | null
    tracks: TimelineTrack[]
    displayTracks: TimelineTrack[]
    playhead: LiveValue<number>
    /** The Timeline body's render count. */
    bodyRenders: number
    pxPerSec: number
    offsetSec: number
    trimDragUI: { mode: string; clipId: string } | null
    compW: number
    compH: number
    compFps: number
}) {
    return (
        <View style={{ position: "absolute", left: -9999, top: -9999, pointerEvents: "none" }}>
            <Text testID={`timeline-debug-selected-${nodeId}`}>{selectedClipId ?? "none"}</Text>
            <Text testID={`timeline-debug-clipcount-${nodeId}`}>{String(tracks.reduce((n, t) => n + t.clips.length, 0))}</Text>
            <Text testID={`timeline-debug-trackcounts-${nodeId}`}>{tracks.map(t => t.clips.length).join(",")}</Text>
            <DebugPlayhead nodeId={nodeId} playhead={playhead} />
            <Text testID={`timeline-debug-renders-${nodeId}`}>{String(bodyRenders)}</Text>
            <Text testID={`timeline-debug-pxpersec-${nodeId}`}>{pxPerSec.toFixed(1)}</Text>
            <Text testID={`timeline-debug-offset-${nodeId}`}>{offsetSec.toFixed(2)}</Text>
            <Text testID={`timeline-debug-trimdrag-${nodeId}`}>{trimDragUI ? `${trimDragUI.mode}:${trimDragUI.clipId}` : "none"}</Text>
            <Text testID={`timeline-debug-comp-${nodeId}`}>{`${compW}x${compH}@${compFps}`}</Text>
            <Text testID={`timeline-debug-tkeys-${nodeId}`}>{displayTracks.flatMap(t => t.clips.filter(c => c.transformKeys?.length).map(c => `${c.id}:${c.transformKeys!.map(k => `${k.t.toFixed(2)}@${k.x.toFixed(2)}`).join("+")}`)).join(",") || "none"}</Text>
            <Text testID={`timeline-debug-volramps-${nodeId}`}>{displayTracks.flatMap(t => t.clips.filter(c => c.volumeRamps?.length).map(c => `${c.id}:${c.volumeRamps!.map(pnt => `${pnt.t.toFixed(2)}@${pnt.v.toFixed(2)}`).join("+")}`)).join(",") || "none"}</Text>
            <Text testID={`timeline-debug-transitions-${nodeId}`}>{displayTracks.flatMap(t => t.clips.filter(c => c.transitionOut).map(c => `${c.id}:${c.transitionOut!.durationSec}${c.transitionOut!.type === "custom" ? `#${c.transitionOut!.graphRef}` : ""}`)).join(",") || "none"}</Text>
        </View>
    )
}

export const DEFAULT_TRANSITION_SEC = 0.5

export interface JunctionInfo {
    /** Owns transitionOut. */
    outgoingId: string
    /** The edge-gesture fall-through target. */
    incomingId: string
    /** Within the lanes container. */
    x: number
    laneTop: number
    laneH: number
    /** Null on a bare junction (diamond). */
    durationSec: number | null
    wedgeW: number
    /** The outgoing clip has no tail handle (full-source clip, the alt-drop
     *  default): the diamond renders muted and a click explains by toast. */
    blocked: boolean
    /** A custom graph: the wedge draws the graph glyph. */
    custom: boolean
}

/** Flush video -> video cuts. */
export function computeJunctions(
    tracks: TimelineTrack[],
    pxPerSec: number,
    offsetSec: number,
    contentWidth: number,
    laneTop: (ti: number) => number,
    laneHeight: number,
    getSourceDuration?: GetSourceDuration,
): JunctionInfo[] {
    const out: JunctionInfo[] = []
    for (let ti = 0; ti < tracks.length; ti++) {
        const clips = tracks[ti].clips
        for (const a of clips) {
            if (normalizeKind(a.kind) !== "video") continue
            const aEnd = a.timelineStart + a.duration
            const b = clips.find(c => c.id !== a.id
                && normalizeKind(c.kind) !== "audio"
                && Math.abs(c.timelineStart - aEnd) <= EPS * 100)
            if (!b) continue
            const durationSec = a.transitionOut?.durationSec ?? null
            const wedgeW = durationSec !== null ? durationSec * pxPerSec : 0
            const x = (aEnd - offsetSec) * pxPerSec
            if (x + wedgeW < -24 || x > contentWidth + 24) continue
            const blocked = durationSec === null && maxTransitionDuration(a, b, getSourceDuration) <= EPS
            out.push({ outgoingId: a.id, incomingId: b.id, x, laneTop: laneTop(ti) + 3, laneH: laneHeight - 6, durationSec, wedgeW, blocked, custom: a.transitionOut?.type === "custom" })
        }
    }
    return out
}

/** Renders AFTER the clip pills so it sits above them. */
export function TimelineTransitionChrome({ nodeId, junctions, onAdd, onMenu, onEdgeDown, onEdgeMove, onEdgeUp, onEdgeLost, revealJunctions, dropJunctionId, pxPerSec, getScale, onResize }: {
    nodeId: string
    junctions: JunctionInfo[]
    onAdd: (outgoingId: string) => void
    onMenu: (outgoingId: string, x: number, y: number) => void
    /** A MODIFIED pointer-down on the diamond is a roll/trim at the shared
     *  edge, not an add. The junction x IS the incoming clip's left edge, so
     *  forwarding into the clip drag (capture lands on the diamond, hence the
     *  move/up forwards) resolves the gesture the clip would have. */
    onEdgeDown: (e: PointerEvent, incomingClipId: string) => void
    onEdgeMove: (e: PointerEvent) => void
    onEdgeUp: (e: PointerEvent) => void
    /** Capture lost (alt-tab, a modal): end as a release would. */
    onEdgeLost: () => void
    /** While a transition subgraph is alt-dragged, drop targets must not be
     *  hover-gated. */
    revealJunctions?: boolean
    dropJunctionId?: string
    /** Wedge resize: screen dx / scale = local dx. */
    pxPerSec: number
    getScale: () => number
    onResize: (outgoingId: string, durationSec: number, phase: ChangePhase) => void
}) {
    const colors = useColors()
    const forwardingRef = React.useRef(false)
    // Pointer-down arms; a move past the threshold switches to RESIZE
    // (absolute from the drag start, no accumulation); a below-threshold
    // release is a click and opens the menu.
    const wedgeDragRef = React.useRef<{ id: string; startX: number; startDur: number; resizing: boolean; lastDur?: number } | null>(null)
    return (
        <>
            {junctions.map(j => j.durationSec === null ? (
                <Pressable
                    key={`jx-${j.outgoingId}`}
                    testID={`timeline-junction-${j.outgoingId}`}
                    onPointerDown={(e: PointerEvent) => {
                        if (e.altKey || e.metaKey || e.ctrlKey) {
                            forwardingRef.current = true
                            onEdgeDown(e, j.incomingId)
                            return
                        }
                        forwardingRef.current = false
                        e.stopPropagation()
                    }}
                    onPointerMove={(e: PointerEvent) => { if (forwardingRef.current) onEdgeMove(e) }}
                    onPointerUp={(e: PointerEvent) => {
                        if (forwardingRef.current) { forwardingRef.current = false; onEdgeUp(e); return }
                        onAdd(j.outgoingId)
                    }}
                    onLostPointerCapture={() => {
                        if (forwardingRef.current) { forwardingRef.current = false; onEdgeLost() }
                    }}
                    style={({ hovered }) => ({
                        position: "absolute", left: j.x - 8, top: j.laneTop + j.laneH / 2 - 8,
                        width: 16, height: 16, alignItems: "center", justifyContent: "center",
                        opacity: hovered || revealJunctions ? 1 : 0,
                    })}
                >
                    <View style={{
                        width: 10, height: 10, borderRadius: 1,
                        backgroundColor: j.blocked ? hexAlpha(colors.textSecondary, 0.6) : colors.accent,
                        borderWidth: 1, borderColor: colors.background,
                        transform: [{ rotate: "45deg" }, ...(j.outgoingId === dropJunctionId ? [{ scale: 1.5 }] : [])],
                        ...(j.outgoingId === dropJunctionId ? { glow: { radius: 8, color: colors.accent } } : {}),
                    }} />
                </Pressable>
            ) : (
                <Pressable
                    key={`jw-${j.outgoingId}`}
                    testID={`timeline-wedge-${j.outgoingId}`}
                    onPointerDown={(e: PointerEvent) => {
                        e.stopPropagation()
                        if (e.button === 2) { onMenu(j.outgoingId, e.x, e.y); return }
                        // Capture is explicit in this engine: without it a
                        // leftward drag (the wedge shrinks away from the cursor)
                        // dies the moment the pointer leaves the pill.
                        ;(e.currentTarget as { setPointerCapture?: () => void } | undefined)?.setPointerCapture?.()
                        wedgeDragRef.current = { id: j.outgoingId, startX: e.x, startDur: j.durationSec ?? DEFAULT_TRANSITION_SEC, resizing: false }
                    }}
                    onPointerMove={(e: PointerEvent) => {
                        const d = wedgeDragRef.current
                        if (!d || d.id !== j.outgoingId) return
                        if (!d.resizing && Math.abs(e.x - d.startX) <= 3) return
                        d.resizing = true
                        const scale = getScale() || 1
                        d.lastDur = d.startDur + (e.x - d.startX) / scale / Math.max(1e-6, pxPerSec)
                        onResize(j.outgoingId, d.lastDur, "live")
                    }}
                    onPointerUp={(e: PointerEvent) => {
                        const d = wedgeDragRef.current
                        wedgeDragRef.current = null
                        if (e.button === 2) return   // menu already opened on down
                        if (d?.resizing) {
                            const scale = getScale() || 1
                            onResize(j.outgoingId, d.startDur + (e.x - d.startX) / scale / Math.max(1e-6, pxPerSec), "commit")
                            return
                        }
                        // Plain click opens the menu too: right-click alone
                        // was undiscoverable.
                        onMenu(j.outgoingId, e.x, e.y)
                    }}
                    onLostPointerCapture={() => {
                        // Capture lost mid-resize: commit the reached duration;
                        // never a menu.
                        const d = wedgeDragRef.current
                        wedgeDragRef.current = null
                        if (d?.resizing && d.lastDur !== undefined) onResize(j.outgoingId, d.lastDur, "commit")
                    }}
                    style={{
                        position: "absolute", left: j.x, top: j.laneTop, width: Math.max(6, j.wedgeW), height: j.laneH,
                        backgroundColor: hexAlpha(colors.accent, j.outgoingId === dropJunctionId ? 0.4 : 0.22),
                        borderWidth: 1, borderColor: colors.accent, borderRadius: 3,
                        overflow: "hidden",
                        ...(j.outgoingId === dropJunctionId ? { glow: { radius: 8, color: colors.accent } } : {}),
                    }}
                >
                    {/* Bowtie cross: the classic dissolve glyph. A custom graph
                        transition (#456) adds the horizontal midline. */}
                    <Path
                        d={`M 0 0 L ${Math.max(6, j.wedgeW)} ${j.laneH} M 0 ${j.laneH} L ${Math.max(6, j.wedgeW)} 0`
                            + (j.custom ? ` M 0 ${j.laneH / 2} L ${Math.max(6, j.wedgeW)} ${j.laneH / 2}` : "")}
                        style={{ stroke: colors.accent, strokeWidth: 1, width: Math.max(6, j.wedgeW), height: j.laneH }}
                    />
                </Pressable>
            ))}
        </>
    )
}

export function formatTick(sec: number, step: number): string {
    if (step < 1) return `${sec.toFixed(1)}s`
    const total = Math.round(sec)
    const m = Math.floor(total / 60)
    const s = total % 60
    return `${m}:${s < 10 ? "0" : ""}${s}`
}

/** Loop needs a known source length (the wrap span); turning it OFF re-clamps the window inside setClipLoop. */
export function useClipLoop(d: {
    selected: { trackIndex: number; clip: TimelineClip } | null
    tracks: TimelineTrack[]
    sourceDurationRef: MutableRefObject<GetSourceDuration>
    commit: (next: TimelineTrack[] | null, phase: ChangePhase) => boolean
}) {
    const { selected, tracks, sourceDurationRef, commit } = d
    const selectedLoop = selected?.clip.loop === true
    // A held clip (speed 0) shows one frame: nothing to wrap.
    const canLoop = !!selected
        && selected.clip.speed > 0
        && sourceDurationRef.current(selected.clip.sourceGuid) !== undefined
    const onToggleLoop = () => {
        if (!selected) return
        const next = setClipLoop(tracks, selected.clip.id, !selectedLoop, sourceDurationRef.current)
        if (next) commit(next, "commit")
    }
    return { selectedLoop, canLoop, onToggleLoop }
}

/** A slider or scrub stages its interim edits on workingTracks; the commit
 *  is the one undo step. */
function stageTracks(next: TimelineTrack[] | null, phase: ChangePhase,
                     commit: (next: TimelineTrack[] | null, phase: ChangePhase) => boolean,
                     setWorkingTracks: (t: TimelineTrack[] | null) => void): void {
    if (!next) return
    if (phase === "commit") { commit(next, "commit"); setWorkingTracks(null) }
    else { setWorkingTracks(next); commit(next, "live") }
}

/** The Inspector's typed Start and Duration are the clip
 *  gestures' own edits. Start moves the clip as an arrow nudge does, clamped
 *  into the gap its neighbours leave. Duration is the right-edge trim, so it
 *  stops at the next clip, and past the source only a looping clip goes. Both
 *  read the committed clip, so a scrub's interim values stay absolute. */
export function useClipTiming(d: {
    selected: { trackIndex: number; clip: TimelineClip } | null
    tracks: TimelineTrack[]
    sourceDurationRef: MutableRefObject<GetSourceDuration>
    commit: (next: TimelineTrack[] | null, phase: ChangePhase) => boolean
    setWorkingTracks: (t: TimelineTrack[] | null) => void
}) {
    const { selected, tracks, sourceDurationRef, commit, setWorkingTracks } = d
    const committed = () => (selected ? findClip(tracks, selected.clip.id)?.clip : undefined)
    const onStartChange = (start: number, phase: ChangePhase) => {
        const clip = committed()
        if (clip) stageTracks(nudgeClip(tracks, clip.id, Math.max(0, start) - clip.timelineStart), phase, commit, setWorkingTracks)
    }
    const onDurationChange = (duration: number, phase: ChangePhase) => {
        const clip = committed()
        if (clip) stageTracks(trimClipEnd(tracks, clip.id, clip.timelineStart + duration, sourceDurationRef.current(clip.sourceGuid)), phase, commit, setWorkingTracks)
    }
    return { onStartChange, onDurationChange }
}

/** Everything commits through the timeline's funnel (normalize runs
 *  there); interim slider drags ride workingTracks. */
export function useTimelineTransitions(d: {
    selected: { trackIndex: number; clip: TimelineClip } | null
    displayTracks: TimelineTrack[]
    tracks: TimelineTrack[]
    tracksRef: MutableRefObject<TimelineTrack[]>
    sourceDurationRef: MutableRefObject<GetSourceDuration>
    commit: (next: TimelineTrack[] | null, phase: ChangePhase) => boolean
    setWorkingTracks: (t: TimelineTrack[] | null) => void
    showToast: (msg: string) => void
    ctxMenu: { openContextMenu: (items: MenuItemOrSeparator[], pos: ContextMenuPosition) => void } | null
    /** Called on menu open; absent = no custom section. */
    listTransitionGraphs?: () => Array<{ ref: string; label: string }>
    /** Nonce-keyed; consumed here so clamp and refusal share this hook's
     *  wiring. */
    transitionDropRequest?: TransitionDropRequest | null
}) {
    const { selected, displayTracks, tracks, tracksRef, sourceDurationRef, commit, setWorkingTracks, showToast, ctxMenu, listTransitionGraphs } = d

    // Duration carries over from what was installed; fresh junctions get the
    // default. A clamp-to-nothing refusal says so, as the diamond does.
    const lastDropNonceRef = useRef(0)
    useEffect(() => {
        const req = d.transitionDropRequest
        if (!req || req.nonce === lastDropNonceRef.current) return
        lastDropNonceRef.current = req.nonce
        const current = findClip(tracksRef.current, req.outgoingClipId)?.clip.transitionOut
        const next = setClipTransitionOut(tracksRef.current, req.outgoingClipId,
            { type: "custom", durationSec: current?.durationSec ?? DEFAULT_TRANSITION_SEC, graphRef: req.graphRef },
            sourceDurationRef.current)
        if (!next) { showToast("Transition needs unused media at the end of the left clip. Trim its right edge in first."); return }
        commit(next, "commit")
    }, [d.transitionDropRequest])
    const selectedNext = selected ? adjacentNextClip(displayTracks[selected.trackIndex], selected.clip) : null
    const selectedTransitionSec = selected?.clip.transitionOut?.durationSec ?? null
    const maxTransitionSec = selected && selectedNext
        ? maxTransitionDuration(selected.clip, selectedNext, sourceDurationRef.current) : 0
    const onTransitionChange = (v: number, phase: ChangePhase) => {
        if (!selected) return
        const next = setClipTransitionOut(tracks, selected.clip.id, v, sourceDurationRef.current)
        if (!next) return
        if (phase === "commit") { commit(next, "commit"); setWorkingTracks(null) }
        else { setWorkingTracks(next); commit(next, "live") }
    }
    const onTransitionRemove = () =>
        selected && commit(setClipTransitionOut(tracks, selected.clip.id, null, sourceDurationRef.current), "commit")
    /** The junction diamond's rule. */
    const canAddDissolve = (clipId: string): boolean =>
        !!setClipTransitionOut(tracks, clipId, DEFAULT_TRANSITION_SEC, sourceDurationRef.current)
    const addTransition = (outgoingId: string) => {
        const next = setClipTransitionOut(tracksRef.current, outgoingId, DEFAULT_TRANSITION_SEC, sourceDurationRef.current)
        // Full-source clips have no tail handle, so the add refuses: say so.
        if (!next) { showToast("Dissolve needs unused media at the end of the left clip. Trim its right edge in first."); return }
        commit(next, "commit")
    }
    /** Kind-preserving: a custom graph keeps its graphRef. */
    const resizeTransition = (outgoingId: string, v: number, phase: ChangePhase) => {
        const next = setClipTransitionOut(tracksRef.current, outgoingId, Math.max(0.1, v), sourceDurationRef.current)
        if (!next) return
        if (phase === "commit") { commit(next, "commit"); setWorkingTracks(null) }
        else { setWorkingTracks(next); commit(next, "live") }
    }
    const openWedgeMenu = (outgoingId: string, x: number, y: number) => {
        if (!ctxMenu) return
        const current = findClip(tracksRef.current, outgoingId)?.clip.transitionOut
        const set = (t: number | TransitionOut | null) => commit(setClipTransitionOut(tracksRef.current, outgoingId, t, sourceDurationRef.current), "commit")
        // Duration presets are KIND-PRESERVING: a bare number re-times what
        // is installed. Changing the type is the section below.
        const items: MenuItemOrSeparator[] = [
            { label: "Duration 0.25s", onSelect: () => set(0.25) },
            { label: "Duration 0.5s", onSelect: () => set(0.5) },
            { label: "Duration 1s", onSelect: () => set(1) },
            { separator: true as const },
            {
                label: "Dissolve",
                checked: current?.type !== "custom",
                onSelect: () => set({ type: "dissolve", durationSec: current?.durationSec ?? DEFAULT_TRANSITION_SEC }),
            },
        ]
        // Board subgraphs with two image inputs + a progress number input.
        for (const g of listTransitionGraphs?.() ?? []) {
            items.push({
                label: g.label,
                checked: current?.type === "custom" && current.graphRef === g.ref,
                onSelect: () => set({ type: "custom", durationSec: current?.durationSec ?? DEFAULT_TRANSITION_SEC, graphRef: g.ref }),
            })
        }
        items.push({ separator: true as const })
        items.push({ label: "Remove Transition", onSelect: () => set(null) })
        ctxMenu.openContextMenu(items, { x, y })
    }
    const selectedTransitionGraphRef = selected?.clip.transitionOut?.type === "custom" ? selected.clip.transitionOut.graphRef : null
    return { selectedTransitionSec, selectedTransitionGraphRef, maxTransitionSec, onTransitionChange, onTransitionRemove, canAddDissolve, addTransition, openWedgeMenu, resizeTransition }
}

/** THE RULE: with volume points, the Volume slider writes AT THE PLAYHEAD
 *  (creating or updating the point there); without, it writes the whole
 *  clip. Interim drags ride workingTracks. */
export function useVolumeEnvelope(d: {
    selected: { trackIndex: number; clip: TimelineClip } | null
    tracks: TimelineTrack[]
    tracksRef: MutableRefObject<TimelineTrack[]>
    playheadRef: MutableRefObject<number>
    commit: (next: TimelineTrack[] | null, phase: ChangePhase) => boolean
    setWorkingTracks: (t: TimelineTrack[] | null) => void
}) {
    const { selected, tracks, tracksRef, playheadRef, commit, setWorkingTracks } = d
    const playheadRel = (clip: TimelineClip) =>
        Math.max(0, Math.min(clip.duration, playheadRef.current - clip.timelineStart))
    const stage = (next: TimelineTrack[] | null, phase: ChangePhase) => {
        if (!next) return
        if (phase === "commit") { commit(next, "commit"); setWorkingTracks(null) }
        else { setWorkingTracks(next); commit(next, "live") }
    }
    const onAddVolumePoint = () => {
        if (!selected) return
        const t = playheadRel(selected.clip)
        commit(setVolumePointAt(tracks, selected.clip.id, t, volumeAtTime(selected.clip, t)), "commit")
    }
    const onClearVolumeRamps = () => {
        if (selected) commit(clearVolumeRamps(tracks, selected.clip.id), "commit")
    }
    const onVolumeChangeAtPlayhead = (v: number, phase: ChangePhase) => {
        if (!selected) return
        stage(setVolumePointAt(tracks, selected.clip.id, playheadRel(selected.clip), v), phase)
    }
    /** Index-stable mid-gesture. */
    const onMoveVolumePoint = (clipId: string, index: number, t: number, v: number, phase: ChangePhase) =>
        stage(moveVolumePoint(tracksRef.current, clipId, index, t, v), phase)
    const onRemoveVolumePoint = (clipId: string, index: number) =>
        commit(removeVolumePoint(tracksRef.current, clipId, index), "commit")
    return { onAddVolumePoint, onClearVolumeRamps, onVolumeChangeAtPlayhead, onMoveVolumePoint, onRemoveVolumePoint }
}

/** Only the handles are interactive, so clip move/trim gestures are
 *  untouched; right-click deletes. Adding points lives in the Inspector. */
export function VolumeEnvelope({ clip, w, h, getScale, onMove, onRemove }: {
    clip: TimelineClip
    w: number
    h: number
    /** Point drags convert SCREEN deltas to layout px with this. */
    getScale: () => number
    onMove: (clipId: string, index: number, t: number, v: number, phase: ChangePhase) => void
    onRemove: (clipId: string, index: number) => void
}) {
    const colors = useColors()
    const dragRef = React.useRef<{ index: number; t0: number; v0: number; x0: number; y0: number; last?: { t: number; v: number } } | null>(null)
    const pts = clip.volumeRamps ?? []
    if (pts.length === 0 || clip.duration <= 0 || w <= 4 || h <= 8) return null
    const X = (t: number) => (t / clip.duration) * w
    const Y = (v: number) => 2 + (1 - v / 2) * (h - 4)          // gain 0..2 top-padded
    // (e.x - x0) / boardScale against the pill's LAYOUT size.
    const dragTV = (e: PointerEvent) => {
        const d = dragRef.current!
        const scale = Math.max(0.01, getScale())
        const t = Math.max(0, Math.min(clip.duration, d.t0 + (((e.x - d.x0) / scale) / w) * clip.duration))
        const v = Math.max(0, Math.min(2, d.v0 - (((e.y - d.y0) / scale) / (h - 4)) * 2))
        return { t, v }
    }
    // HOLD segments run to both pill edges.
    const path = [`M 0 ${Y(pts[0].v)}`,
        ...pts.map(p => `L ${X(p.t)} ${Y(p.v)}`),
        `L ${w} ${Y(pts[pts.length - 1].v)}`].join(" ")
    return (
        <View style={{ position: "absolute", left: 0, top: 0, width: w, height: h, pointerEvents: "box-none" }}>
            <Path d={path}
                style={{ stroke: colors.success, strokeWidth: 1.5, width: w, height: h, pointerEvents: "none" }} />
            {pts.map((p, i) => (
                <Pressable
                    key={`vp-${i}`}
                    testID={`timeline-volpoint-${clip.id}-${i}`}
                    onPointerDown={(e: PointerEvent) => {
                        e.stopPropagation()
                        if (e.button === 2) { onRemove(clip.id, i); return }
                        dragRef.current = { index: i, t0: p.t, v0: p.v, x0: e.x, y0: e.y }
                        ;(e.currentTarget as { setPointerCapture?: () => void } | undefined)?.setPointerCapture?.()
                    }}
                    onPointerMove={(e: PointerEvent) => {
                        if (!dragRef.current) return
                        const { t, v } = dragTV(e)
                        dragRef.current.last = { t, v }
                        onMove(clip.id, dragRef.current.index, t, v, "live")
                    }}
                    onPointerUp={(e: PointerEvent) => {
                        if (!dragRef.current) return
                        const idx = dragRef.current.index
                        const { t, v } = dragTV(e)
                        dragRef.current = null
                        onMove(clip.id, idx, t, v, "commit")
                    }}
                    onLostPointerCapture={() => {
                        // Capture lost mid-drag: commit the last position.
                        const d = dragRef.current
                        dragRef.current = null
                        if (d?.last) onMove(clip.id, d.index, d.last.t, d.last.v, "commit")
                    }}
                    style={{
                        position: "absolute", left: X(p.t) - 5, top: Y(p.v) - 5, width: 10, height: 10,
                        alignItems: "center", justifyContent: "center",
                    }}
                >
                    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.success, borderWidth: 1, borderColor: colors.background }} />
                </Pressable>
            ))}
        </View>
    )
}

/** applyFitAction is the gizmo-menu verb: the mode AND a cleared spatial
 *  transform in one commit (opacity is not spatial and survives). */
export function useClipTransformHandlers(d: {
    selected: { trackIndex: number; clip: TimelineClip } | null
    tracks: TimelineTrack[]
    commit: (next: TimelineTrack[] | null, phase: ChangePhase) => boolean
    setWorkingTracks: (t: TimelineTrack[] | null) => void
}) {
    const { selected, tracks, commit, setWorkingTracks } = d
    const stage = (next: TimelineTrack[] | null, phase: ChangePhase) => stageTracks(next, phase, commit, setWorkingTracks)
    const onFitChange = (fit: ClipFitMode) => {
        if (selected) commit(setClipFit(tracks, selected.clip.id, fit), "commit")
    }
    const applyFitAction = (mode: ClipFitMode) => {
        if (!selected) return
        const withFit = setClipFit(tracks, selected.clip.id, mode)
        if (!withFit) return
        commit(setClipTransform(withFit, selected.clip.id, { x: 0, y: 0, scale: 1, rotation: 0 }), "commit")
    }
    const onTransformChange = (field: keyof ClipTransform, v: number, phase: ChangePhase) => {
        if (selected) stage(setClipTransform(tracks, selected.clip.id, { [field]: v }), phase)
    }
    const onResetTransform = () => {
        if (!selected) return
        // The ops prune identity values, leaving no transform key.
        const cleared = setClipFit(tracks, selected.clip.id, "fit")
        if (!cleared) return
        commit(setClipTransform(cleared, selected.clip.id, { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }), "commit")
    }
    const onFadeChange = (which: "in" | "out", v: number, phase: ChangePhase) => {
        if (!selected) return
        stage(which === "in"
            ? setClipFades(tracks, selected.clip.id, v, undefined)
            : setClipFades(tracks, selected.clip.id, undefined, v), phase)
    }
    return { onFitChange, applyFitAction, onTransformChange, onResetTransform, onFadeChange }
}

/** Volume's rule: with keys, the Transform sliders AND the Monitor gizmo
 *  write a key at the playhead (snapshot + changed fields); without, the
 *  whole clip. */
export function useTransformKeys(d: {
    selected: { trackIndex: number; clip: TimelineClip } | null
    tracks: TimelineTrack[]
    tracksRef: MutableRefObject<TimelineTrack[]>
    playheadRef: MutableRefObject<number>
    commit: (next: TimelineTrack[] | null, phase: ChangePhase) => boolean
    setWorkingTracks: (t: TimelineTrack[] | null) => void
}) {
    const { selected, tracks, tracksRef, playheadRef, commit, setWorkingTracks } = d
    const playheadRel = (clip: TimelineClip) =>
        Math.max(0, Math.min(clip.duration, playheadRef.current - clip.timelineStart))
    const onAddTransformKey = () => {
        if (selected) commit(setTransformKeyAt(tracks, selected.clip.id, playheadRel(selected.clip)), "commit")
    }
    const onClearTransformKeys = () => {
        if (selected) commit(clearTransformKeys(tracks, selected.clip.id), "commit")
    }
    const writeKeyAtPlayhead = (partial: Partial<ClipTransform>, phase: ChangePhase) => {
        if (!selected) return
        const next = setTransformKeyAt(tracks, selected.clip.id, playheadRel(selected.clip), partial)
        if (!next) return
        if (phase === "commit") { commit(next, "commit"); setWorkingTracks(null) }
        else { setWorkingTracks(next); commit(next, "live") }
    }
    const onRemoveTransformKey = (clipId: string, index: number) =>
        commit(removeTransformKey(tracksRef.current, clipId, index), "commit")
    return { onAddTransformKey, onClearTransformKeys, writeKeyAtPlayhead, onRemoveTransformKey }
}

/** Right-click deletes; passive otherwise. */
export function TransformKeyTicks({ clip, w, h, onRemove }: {
    clip: TimelineClip
    w: number
    h: number
    onRemove: (clipId: string, index: number) => void
}) {
    const colors = useColors()
    const keys = clip.transformKeys ?? []
    if (keys.length === 0 || clip.duration <= 0 || w <= 4) return null
    return (
        <View style={{ position: "absolute", left: 0, top: 0, width: w, height: h, pointerEvents: "box-none" }}>
            {keys.map((k, i) => (
                <Pressable
                    key={`tk-${i}`}
                    testID={`timeline-tkey-${clip.id}-${i}`}
                    onPointerDown={(e: PointerEvent) => {
                        e.stopPropagation()
                        if (e.button === 2) onRemove(clip.id, i)
                    }}
                    style={{
                        position: "absolute", left: (k.t / clip.duration) * w - 5, top: h - 11,
                        width: 10, height: 10, alignItems: "center", justifyContent: "center",
                    }}
                >
                    <View style={{
                        width: 6, height: 6, borderRadius: 1, backgroundColor: colors.accent,
                        borderWidth: 1, borderColor: colors.background,
                        transform: [{ rotate: "45deg" }],
                    }} />
                </Pressable>
            ))}
        </View>
    )
}

/** Menu item INDEXES are pinned by video-timeline-ui tests: append new
 *  items at the END of a menu, never insert. */
export function useTimelineMenus(d: {
    ctxMenu: { openContextMenu: (items: MenuItemOrSeparator[], pos: ContextMenuPosition) => void } | null
    tracks: TimelineTrack[]
    displayTracks: TimelineTrack[]
    maxTracks: number
    playheadRef: MutableRefObject<number>
    sourceHasAudio: (guid: string) => boolean
    /** A source's own length, so Extend to End can tell when it must loop. */
    sourceDurationSec: (guid: string) => number | undefined
    commit: (next: TimelineTrack[] | null, phase: ChangePhase) => boolean
    setSelectedClipId: (id: string | null) => void
    showToast: (msg: string) => void
    frameSelectedClip: () => void
    canAddDissolve: (clipId: string) => boolean
    addTransition: (clipId: string) => void
    snapEnabled: boolean
    toggleSnap: () => void
    fit: () => void
    addTrackAction: () => void
    removeTopTrack: () => void
    canRemoveTopTrack: boolean
    showLabels: boolean
    setShowLabels: (v: boolean) => void
    /** Absent in harnesses that don't wire it. */
    makeSignalGraphUnique?: (clipId: string) => void
    /** Wired signal ports plus the clips' subgraph outputs: only live drivers,
     *  so the bind section is absent when there are none. */
    channels?: SignalChannelOption[]
}) {
    const { ctxMenu, tracks, displayTracks, maxTracks, playheadRef, sourceHasAudio, sourceDurationSec, commit,
            setSelectedClipId, showToast, frameSelectedClip, canAddDissolve, addTransition,
            snapEnabled, toggleSnap, fit, addTrackAction, removeTopTrack, canRemoveTopTrack,
            showLabels, setShowLabels, channels } = d
    const openClipMenu = (clipId: string, x: number, y: number) => {
        if (!ctxMenu) return
        setSelectedClipId(clipId)
        const found = findClip(tracks, clipId)
        if (!found) return
        // Only when the source is KNOWN to have audio (hasAudio === true).
        const isVideoWithAudio = normalizeKind(found.clip.kind) !== "audio" && sourceHasAudio(found.clip.sourceGuid)
        const rightId = tracks[found.trackIndex].clips[found.clipIndex + 1]?.id
        const canSplit = !!splitClipAt(tracks, clipId, playheadRef.current)
        const canMerge = !!(rightId && mergeClips(tracks, clipId, rightId))
        const extended = extendClipToEnd(tracks, clipId, sourceDurationSec)
        ctxMenu.openContextMenu([
            { label: "Focus", onSelect: frameSelectedClip },
            { separator: true as const },
            { label: "Split at Playhead", disabled: !canSplit, onSelect: () => { if (commit(splitClipAt(tracks, clipId, playheadRef.current), "commit")) setSelectedClipId(null) } },
            { label: "Merge with Next", disabled: !canMerge, onSelect: () => { if (rightId) commit(mergeClips(tracks, clipId, rightId), "commit") } },
            { label: "Extend to End", disabled: !extended, onSelect: () => { commit(extended, "commit") } },
            { label: "Add Dissolve to Next", disabled: !canAddDissolve(clipId), onSelect: () => addTransition(clipId) },
            ...(isVideoWithAudio ? [{ label: "Detach Audio", onSelect: () => { const next = detachAudio(tracks, clipId, maxTracks); if (next === tracks) showToast("Track limit reached"); else commit(next, "commit") } }] : []),
            { separator: true as const },
            { label: "Delete Clip", onSelect: () => { if (commit(deleteClip(tracks, clipId), "commit")) setSelectedClipId(null) } },
            { label: "Ripple Delete", onSelect: () => { if (commit(rippleDeleteClip(tracks, found.trackIndex, clipId), "commit")) setSelectedClipId(null) } },
            { separator: true as const },
            { label: "Show Labels", checked: showLabels, onSelect: () => setShowLabels(!showLabels) },
            // LAST: the indexes above are pinned. Absent when no channel exists.
            ...signalBindItems(found.clip, clipId),
            ...signalGraphItems(found.clip, clipId),
        ], { x, y })
    }

    /** Flat, not a submenu (the menu has none), so rows = channels x five and
     *  grow with the board. A submenu or two-step picker is the fix when it
     *  bites. */
    const signalBindItems = (clip: TimelineClip, clipId: string): MenuItemOrSeparator[] => {
        const names = (channels ?? []).map(c => c.name)
        const bound = clip.signalBindings ?? []
        if (names.length === 0 && bound.length === 0) return []
        const items: MenuItemOrSeparator[] = [{ separator: true as const }]
        for (const name of names) {
            for (const param of SIGNAL_BINDABLE_PARAMS) {
                const isBound = bound.some(b => b.param === param && b.channel === name)
                items.push({
                    label: `${name} -> ${SIGNAL_PARAM_MENU_LABELS[param]}`,
                    checked: isBound,
                    onSelect: () => {
                        const next = isBound
                            ? clearClipSignalBinding(tracks, clipId, param)
                            : setClipSignalBinding(tracks, clipId, param, name)
                        if (next) commit(next, "commit")
                    },
                })
            }
        }
        if (bound.length > 0) {
            items.push({
                label: "Clear Signal Bindings",
                onSelect: () => {
                    const next = clearClipSignalBinding(tracks, clipId)
                    if (next) commit(next, "commit")
                },
            })
        }
        return items
    }
    /** The inverse of the Alt-drop that applied the subgraph. Absent when the
     *  clip has none. */
    const signalGraphItems = (clip: TimelineClip, clipId: string): MenuItemOrSeparator[] => {
        if (!clip.signalGraph) return []
        return [
            { separator: true as const },
            // A clip subgraph is a shared REFERENCE (editing changes every
            // clip using it); this is the escape hatch, e.g. before renaming
            // the channel so the rename lands on one clip.
            ...(d.makeSignalGraphUnique ? [{
                label: "Make Unique",
                onSelect: () => d.makeSignalGraphUnique!(clipId),
            }] : []),
            {
                label: "Remove Signal Subgraph",
                onSelect: () => {
                    const shaped = tracks as unknown as ReadonlyArray<{ clips: ReadonlyArray<Record<string, unknown>> }>
                    const next = clearClipSignalGraph(shaped, clipId)
                    if (next) commit(next as unknown as typeof tracks, "commit")
                },
            },
        ]
    }

    const openLaneMenu = (x: number, y: number) => {
        if (!ctxMenu) return
        ctxMenu.openContextMenu([
            { label: "Add Track", disabled: tracks.length >= maxTracks, onSelect: addTrackAction },
            { label: "Remove Top Track", disabled: !canRemoveTopTrack, onSelect: removeTopTrack },
            { separator: true as const },
            { label: snapEnabled ? "Snap: On" : "Snap: Off", checked: snapEnabled, onSelect: toggleSnap },
            { label: "Fit", onSelect: fit },
        ], { x, y })
    }
    // laneTopForTrack puts the highest INDEX on top, so "Above" = ti + 1.
    const openGutterLaneMenu = (ti: number, x: number, y: number) => {
        if (!ctxMenu) return
        const t = displayTracks[ti]
        if (!t) return
        const atCap = tracks.length >= maxTracks
        ctxMenu.openContextMenu([
            { label: "Add Track Above", disabled: atCap, onSelect: () => commit(insertTrackAt(tracks, ti + 1), "commit") },
            { label: "Add Track Below", disabled: atCap, onSelect: () => commit(insertTrackAt(tracks, ti), "commit") },
            { label: "Remove Track", disabled: tracks.length <= 1, onSelect: () => { commit(removeTrackAt(tracks, ti), "commit"); setSelectedClipId(null) } },
            { separator: true as const },
            { label: "Enabled", checked: t.enabled !== false, onSelect: () => { const next = setTrackEnabled(tracks, ti, t.enabled === false); if (next) commit(next, "commit") } },
        ], { x, y })
    }
    /** Through the clip menu's context-menu portal: the Inspector is
     *  world-space chrome, and an inline menu there is mispositioned under
     *  zoom. */
    const openDrivenByMenu = (clipId: string, param: SignalBindableParam, x: number, y: number) => {
        if (!ctxMenu) return
        const clip = findClip(tracks, clipId)?.clip
        if (!clip) return
        const current = clip.signalBindings?.find(b => b.param === param)?.channel
        const items: MenuItemOrSeparator[] = [{
            label: "None",
            checked: !current,
            onSelect: () => {
                const next = clearClipSignalBinding(tracks, clipId, param)
                if (next) commit(next, "commit")
            },
        }]
        for (const ch of channels ?? []) {
            items.push({
                // A merged channel would otherwise look like a single one,
                // and a merge is either the point or an accident.
                label: ch.sources > 1 ? `${ch.name} (${ch.sources} sources)` : ch.name,
                checked: current === ch.name,
                onSelect: () => {
                    const next = setClipSignalBinding(tracks, clipId, param, ch.name)
                    if (next) commit(next, "commit")
                },
            })
        }
        // A bound channel that no longer exists still shows, so the binding
        // stays visible and clearable.
        if (current && !(channels ?? []).some(c => c.name === current)) {
            items.push({ label: `${current} (missing)`, checked: true, onSelect: () => {} })
        }
        ctxMenu.openContextMenu(items, { x, y })
    }
    return { openClipMenu, openLaneMenu, openGutterLaneMenu, openDrivenByMenu }
}

export function useSignalBindDrop(d: {
    signalBindRequest: { worldX: number; worldY: number; port: string; wire?: () => void; nonce: number } | null | undefined
    nodeX: number
    nodeY: number
    gutter: number
    rulerHeight: number
    laneHeight: number
    tracksRef: MutableRefObject<TimelineTrack[]>
    offsetSecRef: MutableRefObject<number>
    pxPerSecRef: MutableRefObject<number>
    commitRef: MutableRefObject<((next: TimelineTrack[] | null, phase: ChangePhase) => boolean) | null>
    showToast: (msg: string) => void
    setSelectedClipId: (id: string | null) => void
}) {
    const { signalBindRequest, nodeX, nodeY, gutter, rulerHeight, laneHeight,
            tracksRef, offsetSecRef, pxPerSecRef, commitRef, showToast, setSelectedClipId } = d
    const lastNonceRef = useRef(0)
    useEffect(() => {
        if (!signalBindRequest || signalBindRequest.nonce === lastNonceRef.current) return
        lastNonceRef.current = signalBindRequest.nonce
        const tks = tracksRef.current
        const localX = signalBindRequest.worldX - nodeX - gutter
        const localY = signalBindRequest.worldY - nodeY - rulerHeight
        const layout = computeTimelineLaneLayout(tks, laneHeight)
        const ts = offsetSecRef.current + localX / pxPerSecRef.current
        const track = localY >= 0 && localY <= layout.lanesHeight ? tks[layout.trackAtY(localY)] : undefined
        const clip = track?.clips.find(c => ts >= c.timelineStart && ts <= c.timelineStart + c.duration)
        // The wire the drop makes and the binding it drives are one undo step.
        runAsOneStep(() => {
            signalBindRequest.wire?.()
            if (!clip) {
                showToast("Signal connected. Drop it on a clip to drive its opacity.")
                return
            }
            // Stores the SHORT port id (the executor keys channels by
            // "in-signal-N"); the request carries the live instance id.
            const i = signalBindRequest.port.indexOf("in-signal-")
            const shortPort = i >= 0 ? signalBindRequest.port.slice(i) : signalBindRequest.port
            const next = setClipSignalBinding(tks, clip.id, "opacity", shortPort)
            if (commitRef.current?.(next, "commit")) setSelectedClipId(clip.id)
            else if (!next) showToast("That clip's opacity already follows this signal.")
        })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [signalBindRequest, nodeX, nodeY])
}

/** A Render that refuses (nothing wired, no encoder) alerts on its own and
 *  never starts; the drop then lets go instead of landing on a later one. */
const RENDER_START_GRACE_MS = 3000

interface PendingRenderDrop {
    sourceNodeId: string
    localX: number
    localY: number
    durationSec: number
    progressFloor: number
    started: boolean
    /** A filtered video's drop (#1060): no Render to wait on, only the video
     *  its node publishes; none by the grace says so with this label. */
    fedLabel?: string
    /** Wires the source in as the clip lands (TimelineDropRequest.wireClip). */
    wireClip?: () => boolean
}

/** Lane under worldY (below the last = a new lane), time under worldX,
 *  snapped; appended at the track end if it would overlap. A still lands at
 *  speed 0. A drop that pressed Render waits for the source's guid; a Render
 *  that fails, is cancelled or never starts ends the wait. A filtered video
 *  waits the same way for the guid its node's video names, which is there
 *  already when it plays elsewhere. Once per nonce. */
export function useTimelineClipDrop(d: {
    dropRequest: TimelineDropRequest | null | undefined
    nodeX: number
    nodeY: number
    gutter: number
    rulerHeight: number
    laneHeight: number
    maxTracks: number
    playbackStore: PlaybackStore | undefined
    tracksRef: MutableRefObject<TimelineTrack[]>
    offsetSecRef: MutableRefObject<number>
    pxPerSecRef: MutableRefObject<number>
    snapRef: MutableRefObject<boolean>
    playheadRef: MutableRefObject<number>
    commit: (next: TimelineTrack[] | null, phase: ChangePhase) => boolean
    showToast: (msg: string) => void
}) {
    const { dropRequest, nodeX, nodeY, gutter, rulerHeight, laneHeight, maxTracks, playbackStore,
            tracksRef, offsetSecRef, pxPerSecRef, snapRef, playheadRef, commit, showToast } = d
    const place = (localX: number, localY: number, clipFields: { sourceGuid: string; duration: number; speed: number; kind?: "audio" }, wireClip?: () => boolean) => {
        const tks = tracksRef.current
        // The POINTED lane whatever the source kind; below the last lane
        // appends a track.
        const layout = computeTimelineLaneLayout(tks, laneHeight)
        let targetTracks = tks
        let trackIndex = layout.trackAtY(localY)
        if (localY > layout.lanesHeight && tks.length < maxTracks) {
            targetTracks = addTrack(tks)
            trackIndex = targetTracks.length - 1  // the new top lane
        }
        let timeSec = Math.max(0, offsetSecRef.current + localX / pxPerSecRef.current)
        if (snapRef.current) {
            timeSec = snapTime(timeSec, collectSnapCandidates(targetTracks, { extra: [playheadRef.current] }), 8 / pxPerSecRef.current)
        }
        // Lanes have no kind; the clip takes the source's. A video source drops
        // as ONE clip with its audio audible ("Detach Audio" splits it).
        const clip = { id: generateClipId(), timelineStart: timeSec, sourceIn: 0, ...clipFields, duration: Math.max(0.1, clipFields.duration) }
        let next = placeClip(targetTracks, trackIndex, clip)
        // The pointed lane is taken there. Never land somewhere else without a
        // word (#991: a mix dropped on a full lane started at 0:10): a new lane
        // just above keeps the pointed time; with no room for one, the lane's
        // end, and the toast says so.
        const at = formatTick(timeSec, 1)
        if (!next && targetTracks.length < maxTracks) {
            next = placeClip(insertTrackAt(targetTracks, trackIndex + 1), trackIndex + 1, clip)
            if (next) showToast(`Lane ${trackIndex + 1} is taken at ${at}. Added a lane above it.`)
        }
        if (!next) {
            const end = targetTracks[trackIndex]?.clips.reduce((m, c) => Math.max(m, c.timelineStart + c.duration), 0) ?? 0
            next = placeClip(targetTracks, trackIndex, { ...clip, timelineStart: end })
            if (next) showToast(`Lane ${trackIndex + 1} is taken at ${at} and no lane can be added. Placed at ${formatTick(end, 1)}.`)
        }
        if (!next) return
        // The drop's wire and its clip are one undo step.
        runAsOneStep(() => {
            if (wireClip && !wireClip()) {
                showToast("Every input of this Timeline is taken, so no clip was placed.")
                return
            }
            commit(next, "commit")
        })
    }

    const pendingRef = useRef<PendingRenderDrop[]>([])
    const [pendingCount, setPendingCount] = useState(0)
    const dropPending = (sourceNodeId: string) => {
        pendingRef.current = pendingRef.current.filter(p => p.sourceNodeId !== sourceNodeId)
        setPendingCount(pendingRef.current.length)
    }

    const lastNonceRef = useRef(0)
    useEffect(() => {
        if (!dropRequest || dropRequest.nonce === lastNonceRef.current) return
        lastNonceRef.current = dropRequest.nonce
        // Fixed now, so a node move during a Render doesn't move the landing.
        const localX = dropRequest.worldX - nodeX - gutter
        const localY = dropRequest.worldY - nodeY - rulerHeight
        const fed = dropRequest.fedOutputOf
        const awaiting = dropRequest.awaitRenderOf ?? fed
        if (awaiting) {
            const floor = (magerie.progress?.getSnapshot() ?? []).reduce((m, e) => Math.max(m, e.id), 0)
            pendingRef.current = [
                ...pendingRef.current.filter(p => p.sourceNodeId !== awaiting.nodeId),
                {
                    sourceNodeId: awaiting.nodeId, localX, localY, durationSec: dropRequest.durationSec, progressFloor: floor, started: false,
                    ...(fed ? { fedLabel: fed.label } : {}),
                    ...(dropRequest.wireClip ? { wireClip: dropRequest.wireClip } : {}),
                },
            ]
            setPendingCount(pendingRef.current.length)
            if (!fed) showToast(`Rendering ${awaiting.label}. The clip lands when it's done.`)
            return
        }
        place(localX, localY, {
            sourceGuid: dropRequest.guid, duration: dropRequest.durationSec,
            speed: dropRequest.still ? 0 : 1,
            ...(dropRequest.kind === "audio" ? { kind: "audio" as const } : {}),
        }, dropRequest.wireClip)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [dropRequest, nodeX, nodeY])

    // Read the playback store directly: this node's props need not change
    // when an upstream node renders. A failed or cancelled Render ends the
    // wait with a toast; one that never starts ends it quietly (its own
    // alert said why).
    useEffect(() => {
        if (pendingCount === 0) return
        const landed = () => {
            for (const p of [...pendingRef.current]) {
                const [src] = resolveUpstreamVideoSources("pending",
                    [{ fromNodeId: p.sourceNodeId, toNodeId: "pending", toPortId: "in-video" }],
                    id => playbackStore?.getSnapshot().nodeVideoOutputs.get(id), () => undefined)
                if (!src?.guid) continue
                dropPending(p.sourceNodeId)
                place(p.localX, p.localY, { sourceGuid: src.guid, duration: src.durationSec || p.durationSec, speed: 1 }, p.wireClip)
            }
        }
        const unsubscribeStore = playbackStore?.subscribe(landed)
        // A Render that landed before this effect ran is never heard of again.
        landed()
        if (!magerie.progress) return unsubscribeStore
        const onEntries = (entries: ReadonlyArray<{ id: number; status: string }>) => {
            for (const p of [...pendingRef.current]) {
                // Another node's Render says nothing about a filtered video.
                if (p.fedLabel !== undefined) continue
                const mine = entries.filter(e => e.id > p.progressFloor)
                if (mine.some(e => e.status === "active")) { p.started = true; continue }
                if (mine.some(e => e.status === "failed" || e.status === "cancelled")) {
                    dropPending(p.sourceNodeId)
                    showToast("The render did not finish, so no clip was placed.")
                }
            }
        }
        const sub = magerie.progress.subscribe(onEntries)
        onEntries(magerie.progress.getSnapshot())
        const grace = setTimeout(() => {
            for (const p of [...pendingRef.current]) {
                if (p.started) continue
                dropPending(p.sourceNodeId)
                if (p.fedLabel !== undefined) showToast(`${p.fedLabel} has no video yet, so no clip was placed.`)
            }
        }, RENDER_START_GRACE_MS)
        return () => { unsubscribeStore?.(); sub.unsubscribe(); clearTimeout(grace) }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pendingCount])
}

/** From the upstream node's live preview texture, so it follows an edit
 *  without waiting for the encode. Off-range cells are culled. */
export function StillClipCells({ playbackStore, nodeId, clipId, width, height, visibleLeft, visibleRight }: {
    playbackStore: PlaybackStore | undefined
    nodeId: string
    clipId: string
    width: number
    height: number
    visibleLeft: number
    visibleRight: number
}) {
    const textureId = useNodeOutputTexture(playbackStore, nodeId)
    const size = textureId ? magerie.gpu?.getTextureSize(textureId) : undefined
    if (!textureId || !size || size.width <= 0 || size.height <= 0) return null
    const cellW = Math.max(8, height * (size.width / size.height))
    const first = Math.max(0, Math.floor(visibleLeft / cellW))
    const last = Math.min(Math.ceil(width / cellW), Math.ceil(visibleRight / cellW))
    const cells: number[] = []
    for (let i = first; i < last; i++) cells.push(i)
    return (
        <View testID={`timeline-clip-still-${clipId}`} style={{ position: "absolute", left: 0, top: 0, width, height, pointerEvents: "none" }}>
            {cells.map(i => (
                <Image key={i} textureId={textureId} resizeMode="cover"
                    style={{ position: "absolute", left: i * cellW, top: 0, width: cellW, height }} />
            ))}
        </View>
    )
}

/** The filters whose frames the engine reports late: each degraded token is a
 *  clip's step refs, newline-joined, and its last region step's exit node
 *  is the filter that would Render (#1060). Polls every 500 ms while
 *  `active`; state changes only on membership change. */
export function useLiveDegradedExits(active: boolean): ReadonlySet<string> {
    const [exits, setExits] = useState<ReadonlySet<string>>(EMPTY_SET)
    useEffect(() => {
        if (!active || !magerie.video?.getLiveDegradedRefs) {
            setExits(prev => (prev.size === 0 ? prev : EMPTY_SET))
            return
        }
        const tick = () => {
            const next = new Set<string>()
            for (const token of magerie.video.getLiveDegradedRefs()) {
                const refs = token.split("\n")
                const last = decodeRegionRef(refs[refs.length - 1])
                if (last) next.add(last.out[0])
            }
            setExits(prev => {
                if (prev.size === next.size && [...next].every(id => prev.has(id))) return prev
                return next
            })
        }
        tick()
        const h = setInterval(tick, 500)
        return () => clearInterval(h)
    }, [active])
    return exits
}
const EMPTY_SET: ReadonlySet<string> = new Set()

/** Three characters fit on a clip pill. */
const SIGNAL_PARAM_LABELS: Record<SignalBindableParam, string> = {
    opacity: "opa", scale: "scl", x: "x", y: "y", rotation: "rot",
}

const SIGNAL_PARAM_MENU_LABELS: Record<SignalBindableParam, string> = {
    opacity: "Opacity", scale: "Scale", x: "X", y: "Y", rotation: "Rotation",
}

/** A bound field is otherwise invisible: its slider looks editable while
 *  the next execute overwrites it. Two or more bindings show a count. */
export function ClipSignalChip({ clip, hasXform }: {
    clip: TimelineClip
    hasXform: boolean
}) {
    const colors = useColors()
    const bindings = clip.signalBindings ?? []
    if (bindings.length === 0) return null
    const label = bindings.length === 1 ? SIGNAL_PARAM_LABELS[bindings[0].param] : `sig${bindings.length}`
    const right = 3 + (hasXform ? 13 : 0)
    return (
        // eslint-disable-next-line magerie/no-hand-built-pill -- 10 px clip tag on a timeline clip, below Keycap's sizes
        <View testID={`timeline-clip-signal-${clip.id}`} style={{ position: "absolute", right, top: 3, height: 10, paddingLeft: 3, paddingRight: 3, borderRadius: 3, backgroundColor: hexAlpha(getPortColor("signal"), 0.9), alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
            <Text style={{ fontSize: 8, color: colors.background, textBoxTrim: "none" }}>{label}</Text>
        </View>
    )
}

/** The channel the clip's own subgraph PUBLISHES (ClipSignalChip shows what
 *  drives it). Outlined, not filled, so the two don't read alike. */
export function ClipSignalSourceChip({ clip, channelName, hasXform, hasBindings }: {
    clip: TimelineClip
    channelName: string | undefined
    hasXform: boolean
    hasBindings: boolean
}) {
    const colors = useColors()
    if (!channelName) return null
    const right = 3 + (hasXform ? 13 : 0) + (hasBindings ? 26 : 0)
    return (
        <View testID={`timeline-clip-signal-source-${clip.id}`} style={{ position: "absolute", right, top: 3, height: 10, paddingLeft: 3, paddingRight: 3, borderRadius: 3, borderWidth: 1, borderColor: getPortColor("signal"), alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
            {/* The label carries its own testID: a chip's text is not readable
                through the wrapper View, and the NAME is the whole point of
                the chip - a test that could only see the box would pass for a
                chip showing the wrong channel. */}
            <Text testID={`timeline-clip-signal-source-label-${clip.id}`} style={{ fontSize: 8, color: colors.text, textBoxTrim: "none" }}>{channelName}</Text>
        </View>
    )
}

/** The chips stack by adding each other's widths, so order and offsets
 *  live in one place. */
export function ClipChips({ clip, hasXform, channelName }: {
    clip: TimelineClip
    hasXform: boolean
    channelName: string | undefined
}) {
    const hasBindings = (clip.signalBindings?.length ?? 0) > 0
    return (
        <>
            <ClipSignalChip clip={clip} hasXform={hasXform} />
            <ClipSignalSourceChip clip={clip} channelName={channelName}
                hasXform={hasXform} hasBindings={hasBindings} />
        </>
    )
}

/** A left-press on empty lane space deliberately does NOT stop
 *  propagation, so the node shell can drag/deselect. */
export function TimelineLaneBackgrounds({ nodeId, trackCount, laneHeight, laneTop, signalDropTrackIndex, onLaneMenu, startMmbPan, moveMmbPan, endMmbPan }: {
    nodeId: string
    trackCount: number
    laneHeight: number
    laneTop: (ti: number) => number
    signalDropTrackIndex?: number
    onLaneMenu: (x: number, y: number) => void
    startMmbPan: (e: PointerEvent) => void
    moveMmbPan: (e: PointerEvent) => void
    endMmbPan: (e?: PointerEvent) => void
}) {
    const colors = useColors()
    return (
        <>
            {Array.from({ length: trackCount }, (_, ti) => (
                <View
                    key={`lane-${ti}`}
                    testID={`timeline-lane-${nodeId}-${ti}`}
                    style={{
                        position: "absolute", top: laneTop(ti), left: 0, right: 0, height: laneHeight,
                        // Outlined so "the whole track" reads before release.
                        borderWidth: 1, borderColor: ti === signalDropTrackIndex ? getPortColor("signal") : colors.border,
                    }}
                    onPointerDown={(e: PointerEvent) => {
                        if (e.button === 1) { startMmbPan(e); return }   // middle-button pans the timeline
                        if (e.button === 2) { e.stopPropagation(); onLaneMenu(e.x, e.y); return }  // right-click: lane menu
                        // No stopPropagation: the node shell drags the node,
                        // or deselects on a click (handleClickEnd).
                    }}
                    onPointerMove={(e: PointerEvent) => { moveMmbPan(e) }}
                    onPointerUp={(e: PointerEvent) => { endMmbPan(e) }}
                    onLostPointerCapture={() => { endMmbPan() }}
                />
            ))}
        </>
    )
}

/** The wash a clip wears while a signal subgraph drag would bind it. */
export function ClipDropWash({ clipId, w, h, signalHover }: {
    clipId: string; w: number; h: number; signalHover: boolean
}) {
    if (!signalHover) return null
    return <View testID={`timeline-clip-signalwash-${clipId}`} style={{ position: "absolute", left: 0, top: 0, width: w, height: h, backgroundColor: hexAlpha(getPortColor("signal"), 0.3), pointerEvents: "none" }} />
}
