// Clip mutations go through the pure ops in video/timelineOps.ts; a local
// workingTracks copy makes drags follow the pointer, with one commit at gesture
// end. The playhead is local state, not a param.

import React, { memo, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react"
import { View, Text, Image, Pressable, Icon, Path, useContextMenuOptional } from "../../components"
import { useColors, useNodeGraph, useTypography, useSpacing } from "../../theme"
import { nodeBorderStyle } from "../nodeBorder"
import { getPortColor } from "../../graph-model"
import { TimelineInspector } from "./TimelineInspector"
import { TimelineSettingsPanel, TimelinePillBadges } from "./TimelineSettingsPanel"
import { TimelineGutter, TimelineTransitionChrome, TimelineDebugState, TimelinePlayhead, computeJunctions, useTimelineTransitions, useClipLoop, useClipTiming, useVolumeEnvelope, VolumeEnvelope, useClipTransformHandlers, useTransformKeys, TransformKeyTicks, useTimelineMenus, useSignalBindDrop, useTimelineClipDrop, StillClipCells, useLiveDegradedExits, ClipChips, ClipDropWash, TimelineLaneBackgrounds, formatTick } from "./timelineChrome"
import { screenRectOf } from "../screenRect"
import { useTimelineDropPreview, useDrivenChannelValues, useEmptyTimelineFit, frameClipView, useRulerTicks, loadTimelineViewState, saveTimelineViewState, timelineZoomFloor } from "./timelineView"
import { useNodeShell, useResize, useTimelineWheel, useTimelineMiddlePan } from "../hooks"
import { Tooltip } from "../../tooltip"
import { NodeTitlePill, PILL_BELOW_GAP, NODE_TITLE_PILL_HEIGHT } from "../Node"
import { calculateNodeMinSize } from "../nodeFactory"
import {
    placeClip, mergeClips, setClipVolume, setClipMuted, setClipAudioEnabled,
    setTrackMuted, setTrackSolo,
    addTrack, normalizeKind,
    computeCompositionDuration, collectSnapCandidates, snapTime, generateClipId,
    findClip,
    // Makes an INDEPENDENT audio clip. Legacy linkId is honoured at bake time
    // only, never written.
    detachAudio,
    moveClip, trimClipStart, trimClipEnd, expandClipToFullSource, setClipSpeed,
    nudgeClip, rippleTrimClipEnd, rollEdit,
    deleteClip, splitClipAt, rippleDeleteClip,
    insertTrackAt, removeTrackAt, setTrackEnabled,
    setClipFit, setClipTransform, setClipFades,
    loopWrapTimes,
    normalizeTimelineClips, volumeAtTime, transformAtTime,
    filmstripCells, filmstripDensityMul,
    EPS, listTransitionGraphsFromNodes, RENDER_VIDEO_BUTTON, timelineSourceTimeAt,
} from "../../video"
import type { ClipFitMode, ClipTransform } from "../../video"
import type { VideoTimelineParams, TimelineTrack, TrackKind } from "../../video"
import { TIMELINE_CHROME, videoTimelineHeight, computeTimelineLaneLayout, type TimelineDropResolver, registerTimelineFit, registerTimelinePublishedGuids } from "../videoNodeShared"
import { hexAlpha } from "../../utils"
import { shouldSuffixAudioLabel, clipRectInRaster, pointInRasterRect, type VideoSourceEntry, upstreamVideoSources, resolveUpstreamVideoSources, timelineSourceMap, type SignalChannelOption } from "../../video"
import type { NodeGraphAction } from "../types"
import { useScope } from "../../keybindings"
import { useNodeKey } from "../nodeKeys"
import { NodePanel } from "../NodePanelLayer"
import type { NodeInteractionStore } from "../interactionStore"
import { useSourcePeaks, WaveformBars } from "../videoWaveform"
import { useSourceFilmstrips } from "./videoFilmstrip"
import { createLiveValue, useLiveValue } from "./liveValue"
import type { PlaybackStore, VideoGizmoContext } from "../../pipeline"
import { useNodeVideoOutputsKey } from "../../pipeline"
import type { TimelineDropRequest, SignalBindRequest, TransitionDropRequest } from "../hooks"
import type { SharedTransform, PointerEvent } from "../../styles"
import { StaleDot } from "../NodeBadges"
import {
    NODE_WIDTH,
    NODE_HEIGHT,
    RESIZE_HANDLE_SIZE,
    type GraphNode,
    type NodeChromeHandlers,
} from "../types"
import type { ChangePhase, PressTime } from "../../utils"
import { runAsOneStep } from "../../actions"
import type { NodeBodyProps } from "../graphNodeSlotCtx"

const RULER_H = TIMELINE_CHROME.rulerHeight
const LANE_H = TIMELINE_CHROME.laneHeight
const EDGE_HOT_ZONE = 8          // SCREEN px, at each clip edge
const TRIM_HANDLE_W = 6          // LOCAL px; always inside the hot zone
// A looping clip marks each wrap with short notches at its top and bottom
// edge, only while a pass is WRAP_MARK_MIN_PX wide: full-height lines every
// 4 px made a fence across a long looped clip. Denser, the
// filmstrip repeating each pass shows the loop.
const WRAP_MARK_MIN_PX = 24
const WRAP_MARK_H = 4
const MIN_PX_PER_SEC = 4
const MAX_PX_PER_SEC = 400
const MAX_TRACKS = 6

const selectsOtherThan = (selection: ReadonlySet<string>, nodeId: string) =>
    selection.size > (selection.has(nodeId) ? 1 : 0)

export interface VideoTimelineNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    sources: VideoSourceEntry[]
    /** Lit BEFORE release so a track-level drop isn't discovered by doing it;
     *  under Shift only the eligible clips (docs/signal-design.md). */
    signalDropClipIds?: string[]
    signalDropTrackIndex?: number
    resolveNode?: (nodeId: string) => { label: string; type: string } | undefined
    /** The catch-up hint's Render goes to App through this. */
    onButtonPress?: (nodeId: string, nodeType: string, buttonKey: string) => void
    /** Undefined in production (node ids are per-doc GUIDs); tests pass one
     *  per mount. */
    viewStateScope?: number
    isTimelineDropTarget?: boolean
    /** Nonce-keyed. */
    dropRequest?: TimelineDropRequest | null
    /** Nonce-keyed; binds the clip under the point (useSignalBindDrop). */
    signalBindRequest?: SignalBindRequest | null
    // Transition graphs: the hovered junction is the outgoing clip id; the
    // drop is nonce-keyed, consumed by useTimelineTransitions.
    transitionDropJunctionId?: string
    transitionDragActive?: boolean
    transitionDropRequest?: TransitionDropRequest | null
    listTransitionGraphs?: () => Array<{ ref: string; label: string }>
    playbackStore?: PlaybackStore
    /** Scrub seeks them; a playing one drives the playhead. */
    downstreamMonitorIds?: string[]
    chrome: NodeChromeHandlers
    onParamChange?: (nodeId: string, paramId: string, value: unknown, phase?: ChangePhase) => void
    /** One state pass, one history entry. */
    onParamsChange?: (nodeId: string, entries: Array<{ paramKey: string; value: unknown }>) => void
    sharedTransform?: SharedTransform
    renameTrigger?: number
    /** Gets the live drop-geometry resolver, so the drag-preview overlay can
     *  paint a ghost while this node stays frozen mid wire-drag. */
    dropPreviewRegistryRef?: MutableRefObject<Map<string, TimelineDropResolver>>
    channels?: SignalChannelOption[]
    /** clipId -> the channel its subgraph publishes. */
    clipSignalNames?: Map<string, string>
    /** What the executor published, so a driven field shows its live value,
     *  not the static one. */
    getNodeInstanceState?: <T = unknown>(nodeId: string, key: string) => T | undefined
    emitAction?: (action: NodeGraphAction) => void
    /** A clip selection ends when the board selection moves on. */
    interactionStore?: NodeInteractionStore
}

export const VideoTimelineNode = memo(function VideoTimelineNode({
    node,
    getScale,
    isSelected,
    isDragging: isDraggingProp,
    isHidden,
    sources, signalDropClipIds, signalDropTrackIndex, resolveNode, onButtonPress, viewStateScope,
    isTimelineDropTarget,
    dropRequest,
    signalBindRequest,
    transitionDropJunctionId, transitionDragActive, transitionDropRequest, listTransitionGraphs,
    playbackStore,
    downstreamMonitorIds,
    chrome,
    onParamChange,
    onParamsChange,
    sharedTransform,
    renameTrigger,
    dropPreviewRegistryRef,
    channels,
    clipSignalNames,
    getNodeInstanceState,
    emitAction,
    interactionStore,
}: VideoTimelineNodeProps) {
    const {
        onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd,
        onHover, onHoverEnd, onRename,
    } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    const sp = useSpacing()
    const ctxMenu = useContextMenuOptional()
    const params = (node.params ?? {}) as unknown as VideoTimelineParams
    const tracks = params.tracks ?? []
    const nodeWidth = node.width ?? NODE_WIDTH

    const sourceByGuid = useMemo(() => timelineSourceMap(sources, tracks), [sources, tracks])
    const compDuration = computeCompositionDuration(tracks)

    // View state is never a param; the timelineChrome store keeps it across
    // remounts.
    const contentWidthFor = (w: number) => Math.max(40, w - 8)
    const [pxPerSec, setPxPerSec] = useState<number>(() =>
        loadTimelineViewState(viewStateScope, node.id)?.pxPerSec
        ?? Math.max(timelineZoomFloor(MIN_PX_PER_SEC, contentWidthFor(nodeWidth), compDuration),
            Math.min(MAX_PX_PER_SEC, contentWidthFor(nodeWidth) / Math.max(compDuration, 1))))
    const [offsetSec, setOffsetSec] = useState(() => loadTimelineViewState(viewStateScope, node.id)?.offsetSec ?? 0)
    useEffect(() => { saveTimelineViewState(viewStateScope, node.id, pxPerSec, offsetSec) }, [viewStateScope, node.id, pxPerSec, offsetSec])
    // A playing Monitor moves the playhead every status poll: only the line
    // and the debug readout follow it, and this body only while it shows
    // values at the playhead (#1056).
    const playhead = useMemo(() => createLiveValue(0), [])
    const [inspectorOpen, setInspectorOpen] = useState(false)
    // Exclusive with the inspector: same below-pill slot.
    const [settingsOpen, setSettingsOpen] = useState(false)
    const [selectedClipId, setSelectedClipId] = useState<string | null>(null)
    const selectedClipIdRef = useRef<string | null>(null); selectedClipIdRef.current = selectedClipId
    // The open Inspector reads the selected clip at the playhead (driven
    // values, a volume envelope, transform keys), and a keyed clip's gizmo on
    // the Monitor moves with it. A clip merely selected (a click on the
    // Monitor picks one) shows nothing that moves.
    const selectedKeyed = selectedClipId !== null && (findClip(tracks, selectedClipId)?.clip.transformKeys?.length ?? 0) > 0
    const playheadSec = useLiveValue(playhead, selectedClipId !== null && (inspectorOpen || selectedKeyed))
    const commitRef = useRef<(next: TimelineTrack[] | null, phase: ChangePhase) => boolean>(() => false)

    // The key handlers below are enabled only with a clip selected, so the
    // keys otherwise fall through to the board. Deleting prunes a now-unused
    // source's managed wire (pruneTimelineWires via commit).
    const deleteSelectedClip = useCallback(() => {
        const id = selectedClipIdRef.current
        if (!id) return
        const next = deleteClip(tracksRef.current, id)
        if (next && commitRef.current(next, "commit")) setSelectedClipId(null)
    }, [])
    // A selected Timeline or clip is the node:videoTimeline scope: its keys
    // (declared on the definition) rank above the board's. Play needs the
    // Timeline; the clip keys need a clip.
    useScope("node:videoTimeline", isSelected || selectedClipId !== null)
    useNodeKey("videoTimeline", "videoTimeline.deleteClip", deleteSelectedClip, { enabled: selectedClipId !== null })
    // F frames the selected clip; with none, the board's Frame Selection runs
    // the whole-timeline Fit via the registry. Rides a ref so it reads the live
    // contentWidth. While the board selects another node (a Monitor this
    // Timeline feeds keeps the clip), F is the board's: it frames that node.
    // Tracked only while a clip is selected, so other clicks never re-render.
    const frameClipRef = useRef<() => void>(() => {})
    const frameSelectedClip = useCallback(() => frameClipRef.current(), [])
    const [boardSelectsOther, setBoardSelectsOther] = useState(false)
    useEffect(() => {
        if (selectedClipId !== null && interactionStore) {
            setBoardSelectsOther(selectsOtherThan(interactionStore.getSelection(), node.id))
        }
    }, [selectedClipId, interactionStore, node.id])
    useNodeKey("videoTimeline", "videoTimeline.frameClip", frameSelectedClip, { enabled: selectedClipId !== null && !boardSelectsOther })
    // Shift+Alt+F untrims to the full source, then frames; later same-lane
    // clips push right by the overlap. Shadows Image Real Size only while a
    // clip is selected.
    const expandClipRef = useRef<() => void>(() => {})
    const expandSelectedClip = useCallback(() => expandClipRef.current(), [])
    useNodeKey("videoTimeline", "videoTimeline.expandClip", expandSelectedClip, { enabled: selectedClipId !== null })
    // One composition frame per press, a second with Shift. nudgeClip clamps
    // into the neighbour gap so the clip lands flush instead of no-oping.
    const nudgeRef = useRef<(deltaSec: number) => void>(() => {})
    nudgeRef.current = (deltaSec) => {
        const id = selectedClipIdRef.current
        if (!id) return
        const next = nudgeClip(tracksRef.current, id, deltaSec)
        if (next && next !== tracksRef.current) commitRef.current(next, "commit")
    }
    const fpsRef = useRef(30); fpsRef.current = params.fps > 0 ? params.fps : 30
    const nudgeLeftFine = useCallback(() => nudgeRef.current(-1 / fpsRef.current), [])
    const nudgeRightFine = useCallback(() => nudgeRef.current(1 / fpsRef.current), [])
    const nudgeLeftCoarse = useCallback(() => nudgeRef.current(-1), [])
    const nudgeRightCoarse = useCallback(() => nudgeRef.current(1), [])
    useNodeKey("videoTimeline", "videoTimeline.nudgeLeft", nudgeLeftFine, { enabled: selectedClipId !== null })
    useNodeKey("videoTimeline", "videoTimeline.nudgeRight", nudgeRightFine, { enabled: selectedClipId !== null })
    useNodeKey("videoTimeline", "videoTimeline.nudgeLeftSecond", nudgeLeftCoarse, { enabled: selectedClipId !== null })
    useNodeKey("videoTimeline", "videoTimeline.nudgeRightSecond", nudgeRightCoarse, { enabled: selectedClipId !== null })
    // The clip selection (and with it the keys above) ends when the board
    // selects anything but this Timeline or a Monitor it feeds, deselects all,
    // or on Escape. Every Escape that cancels what the user is doing (a field,
    // an overlay, a gizmo or board drag) sits in a scope above this one, so it
    // only takes an otherwise unused press.
    const dropClipSelection = useCallback(() => setSelectedClipId(null), [])
    useNodeKey("videoTimeline", "videoTimeline.deselectClip", dropClipSelection, { enabled: selectedClipId !== null })
    const monitorIdsKey = (downstreamMonitorIds ?? []).join(",")
    useEffect(() => {
        if (!interactionStore) return
        const keep = new Set([node.id, ...(monitorIdsKey ? monitorIdsKey.split(",") : [])])
        const onSelection = () => {
            if (selectedClipIdRef.current === null) return
            const selection = interactionStore.getSelection()
            for (const id of selection) {
                if (!keep.has(id)) { setSelectedClipId(null); return }
            }
            setBoardSelectsOther(selectsOtherThan(selection, node.id))
        }
        const unsubSelection = interactionStore.subscribeSelection(onSelection)
        const unsubCleared = interactionStore.subscribeSelectionCleared(() => {
            if (selectedClipIdRef.current !== null) setSelectedClipId(null)
        })
        return () => { unsubSelection(); unsubCleared() }
    }, [interactionStore, node.id, monitorIdsKey])
    const [snapEnabled, setSnapEnabled] = useState(true)
    // Set at gesture start/end only; the per-move value rides workingTracks.
    // "ripple-end" = Cmd+drag on the right edge; "roll" = Alt+drag on a shared
    // edge (clipId is the RIGHT clip: the boundary is its timelineStart).
    const [hoveredClipId, setHoveredClipId] = useState<string | null>(null)
    const [trimDragUI, setTrimDragUI] = useState<{ clipId: string; mode: "trim-start" | "trim-end" | "ripple-end" | "roll" } | null>(null)
    const [toast, setToast] = useState<string | null>(null)
    const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const showToast = useCallback((msg: string) => {
        setToast(msg)
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
        toastTimerRef.current = setTimeout(function hideTimelineToast() { setToast(null) }, 2000)
    }, [])
    // The toast's timer goes with the node (#897).
    useEffect(() => () => {
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    }, [])
    // Interim onParamChange never reaches node.params, so drags render from
    // this until the final commit.
    const [workingTracks, setWorkingTracks] = useState<TimelineTrack[] | null>(null)
    const displayTracks = workingTracks ?? tracks

    const { values: drivenValues, decodePending, publishedChannelOf } = useDrivenChannelValues(
        getNodeInstanceState, node.id, playheadSec, node.params)

    const pxPerSecRef = useRef(pxPerSec); pxPerSecRef.current = pxPerSec
    const offsetSecRef = useRef(offsetSec); offsetSecRef.current = offsetSec
    const tracksRef = useRef(tracks); tracksRef.current = tracks
    const snapRef = useRef(snapEnabled); snapRef.current = snapEnabled
    const playheadRef: MutableRefObject<number> = playhead
    // Body renders, for the debug state: a playing Monitor's poll must not
    // add any while no clip is selected (#1056).
    const bodyRendersRef = useRef(0)
    bodyRendersRef.current++
    const monitorIdsRef = useRef<string[]>([]); monitorIdsRef.current = downstreamMonitorIds ?? []
    // Enter or a Space tap plays the edit: every Monitor this Timeline feeds
    // pauses if one plays, else they all play.
    const togglePlayMonitors = useCallback(() => {
        if (!playbackStore) return
        const transports = monitorIdsRef.current.flatMap((id) => playbackStore.getVideoTransport(id) ?? [])
        const anyPlaying = transports.some((t) => t.getStatus()?.playing === true)
        for (const t of transports) {
            if (anyPlaying) t.pause()
            else t.play()
        }
    }, [playbackStore])
    useNodeKey("videoTimeline", "videoTimeline.play", togglePlayMonitors, {
        enabled: (isSelected || selectedClipId !== null) && !!playbackStore && monitorIdsKey !== "",
    })
    const compDurationRef = useRef(compDuration); compDurationRef.current = compDuration

    // Width resizes; height is a function of the tracks.
    const laneHeight = LANE_H
    const GUTTER = TIMELINE_CHROME.gutterWidth
    // The one lane<->track geometry, read by pointer, layout and drop math.
    const layout = useMemo(() => computeTimelineLaneLayout(displayTracks, laneHeight), [displayTracks, laneHeight])
    const lanesAreaHeight = layout.lanesHeight
    const computedHeight = videoTimelineHeight(tracks)

    // Fetched once per source path.
    const audioSourcePaths = useMemo(() => {
        const set = new Set<string>()
        for (const t of displayTracks) for (const c of t.clips) {
            if (normalizeKind(c.kind) === "audio") {
                const p = sourceByGuid.get(c.sourceGuid)?.path
                if (p) set.add(p)
            }
        }
        return [...set]
    }, [displayTracks, sourceByGuid])
    const peaksBySource = useSourcePeaks(audioSourcePaths)

    // One strip per source path: thumbnails belong to the source, so trims,
    // speed edits and splits only remap the slice. desiredMul is the zoom
    // density step; the hook debounces the fetches.
    const videoSourceEntries = useMemo(() => {
        const byPath = new Map<string, { durationSec: number; desiredMul: 1 | 2 | 4 }>()
        for (const t of displayTracks) for (const c of t.clips) {
            if (normalizeKind(c.kind) !== "audio") {
                const s = sourceByGuid.get(c.sourceGuid)
                // width 0: an audio-only source.
                if (s && s.path && s.durationSec > 0 && s.width > 0 && s.height > 0) {
                    const cellW = Math.max(16, (LANE_H - 6) * (s.width / s.height))
                    byPath.set(s.path, {
                        durationSec: s.durationSec,
                        desiredMul: filmstripDensityMul(pxPerSec, s.durationSec, cellW),
                    })
                }
            }
        }
        return [...byPath].map(([path, v]) => ({ path, ...v }))
    }, [displayTracks, sourceByGuid, pxPerSec])
    const filmstripsBySource = useSourceFilmstrips(videoSourceEntries)

    const minSize = useMemo(
        () => calculateNodeMinSize(node.type, node.params as Record<string, unknown> | undefined),
        [node.type, node.params],
    )
    // Only empty-lane and node-body clicks bubble here (clips, ruler and
    // gutter stop propagation): deselect the clip, then select the node.
    const handleClickEnd = (nodeId: string, at?: PressTime) => {
        setSelectedClipId(null)
        onClickEnd?.(nodeId, at)
    }
    const { dragHandlers, bodyHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id, isSelected, onSelect, onMove, onDragStart, onDragEnd,
        onClickEnd: handleClickEnd, onContextMenu, isDragging: isDraggingProp,
    })
    // The callbacks always forward computedHeight: a vertical drag never
    // changes the stored height.
    const { isResizing, currentWidth: resizeWidth, handlers: resizeHandlers } = useResize({
        initialX: node.x, initialY: node.y, initialWidth: nodeWidth, initialHeight: computedHeight, getScale,
        minWidth: minSize.width, minHeight: computedHeight,
        onResize: (_x, _y, width) => onResize?.(node.id, width, computedHeight),
        onResizeEnd: (_x, _y, width) => onResizeEnd?.(node.id, width, computedHeight),
    })
    const effectiveWidth = isResizing ? resizeWidth : nodeWidth
    // A track add/remove commits the height with the tracks; a stale saved one
    // is corrected on load (heightFromParams).
    const effectiveHeight = computedHeight

    // Ruler and lanes are inset by GUTTER, so timeToX is container-relative;
    // only the node-relative alt-drop and the body-frame playhead add GUTTER.
    const contentWidth = Math.max(40, contentWidthFor(effectiveWidth) - GUTTER)
    const timeToX = (t: number) => (t - offsetSec) * pxPerSec
    const secPerContent = contentWidth / pxPerSec
    const minPxPerSec = timelineZoomFloor(MIN_PX_PER_SEC, contentWidth, compDuration)

    useTimelineDropPreview({
        registryRef: dropPreviewRegistryRef, nodeId: node.id, nodeX: node.x, nodeY: node.y,
        width: effectiveWidth, height: effectiveHeight,
        gutter: GUTTER, rulerHeight: RULER_H, laneHeight: LANE_H,
        tracksRef, offsetSecRef, pxPerSecRef, snapRef, playheadRef,
    })

    // The one funnel for clip mutations: normalizeTransitions prunes a
    // dissolve whose neighbour moved or vanished and re-clamps durations.
    // Same-reference no-ops keep untouched commits byte-identical.
    const sourceDurationRef = useRef<(guid: string) => number | undefined>(() => undefined)
    sourceDurationRef.current = (guid) => sourceByGuid.get(guid)?.durationSec
    // One clip edit is one undo step: the wire prune a commit sets off (a
    // source left with no clip) runs inside it.
    const commit = useCallback((next: TimelineTrack[] | null, phase: ChangePhase): boolean => {
        if (!next) return false
        runAsOneStep(() => onParamChange?.(node.id, "tracks", normalizeTimelineClips(next, sourceDurationRef.current), phase))
        return true
    }, [onParamChange, node.id])
    commitRef.current = commit

    useSignalBindDrop({ signalBindRequest, nodeX: node.x, nodeY: node.y, gutter: GUTTER, rulerHeight: RULER_H, laneHeight: LANE_H, tracksRef, offsetSecRef, pxPerSecRef, commitRef, showToast, setSelectedClipId })

    useTimelineClipDrop({ dropRequest, nodeX: node.x, nodeY: node.y, gutter: GUTTER, rulerHeight: RULER_H, laneHeight: LANE_H, maxTracks: MAX_TRACKS, playbackStore, tracksRef, offsetSecRef, pxPerSecRef, snapRef, playheadRef, commit, showToast })

    const playheadDragRef = useRef<{ rect: { x: number }; scale: number } | null>(null)
    const timeFromScreenX = (screenX: number, rectX: number, scale: number) =>
        offsetSecRef.current + ((screenX - rectX) / scale) / pxPerSecRef.current

    // Native seeks are latest-wins, so per-move calls are cheap.
    const seekDownstreamMonitors = (t: number) => {
        if (!playbackStore) return
        for (const id of monitorIdsRef.current) playbackStore.getVideoTransport(id)?.seek(t)
    }
    const pauseDownstreamMonitors = () => {
        if (!playbackStore) return
        for (const id of monitorIdsRef.current) {
            const h = playbackStore.getVideoTransport(id)
            if (h?.getStatus()?.playing) h.pause()
        }
    }
    // A playing downstream monitor drives the playhead. A transport listener,
    // not a store subscription.
    useEffect(() => {
        if (!playbackStore) return
        return playbackStore.subscribeVideoTransport(() => {
            if (playheadDragRef.current) return
            for (const id of monitorIdsRef.current) {
                const st = playbackStore.getVideoTransport(id)?.getStatus()
                if (st && st.playing) {
                    playhead.set(Math.max(0, Math.min(compDurationRef.current, st.time)))
                    return
                }
            }
        })
    }, [playbackStore, playhead])

    // A filter that plays into this timeline previews the frame under its
    // playhead (#1060, video/fedPosition.ts).
    useEffect(() => {
        if (!playbackStore) return
        const unregister = playbackStore.registerVideoPlayhead(node.id, {
            playing: () => monitorIdsRef.current.some(id => playbackStore.getVideoTransport(id)?.getStatus()?.playing === true),
            sourceTime: (guid) => timelineSourceTimeAt(tracksRef.current, playhead.current, guid),
        })
        const unsubscribe = playhead.subscribe(() => playbackStore.publishVideoPlayheads())
        playbackStore.publishVideoPlayheads()
        return () => { unsubscribe(); unregister() }
    }, [playbackStore, node.id, playhead])

    // Middle-drag pans the timeline, not the board (stopPropagation). The
    // board takes every other middle press first (middlePanOwners.ts).
    const { startMmbPan, moveMmbPan, endMmbPan } = useTimelineMiddlePan({
        rulerTestId: `timeline-ruler-${node.id}`, lanesTestId: `timeline-lanes-${node.id}`,
        getScale, pxPerSecRef, offsetSecRef, setOffsetSec,
    })

    const onRulerDown = (e: PointerEvent) => {
        if (e.button === 1) { startMmbPan(e); return }
        e.stopPropagation()
        ;(e.currentTarget as { setPointerCapture?: () => void } | undefined)?.setPointerCapture?.()
        const rect = screenRectOf(`timeline-lanes-${node.id}`)
        const scale = getScale()
        playheadDragRef.current = { rect, scale }
        const t = Math.max(0, timeFromScreenX(e.x, rect.x, scale))
        playhead.set(t)
        pauseDownstreamMonitors()
        seekDownstreamMonitors(t)
    }
    const onRulerMove = (e: PointerEvent) => {
        if (moveMmbPan(e)) return
        const d = playheadDragRef.current
        if (!d) return
        e.stopPropagation()
        const t = Math.max(0, timeFromScreenX(e.x, d.rect.x, d.scale))
        playhead.set(t)
        seekDownstreamMonitors(t)
    }
    const onRulerUp = (e: PointerEvent) => {
        if (endMmbPan(e)) return
        if (!playheadDragRef.current) return
        e.stopPropagation()
        playheadDragRef.current = null  // stays paused
    }
    // Capture lost (alt-tab, a modal) means no pointer-up.
    const onRulerLostCapture = () => { endMmbPan(); playheadDragRef.current = null }

    const clipDragRef = useRef<{
        mode: "move" | "trim-start" | "trim-end" | "ripple-end" | "roll"
        clipId: string
        rect: { x: number; y: number; height: number }
        scale: number
        grabOffsetSec: number
        startTracks: TimelineTrack[]
        lastTracks: TimelineTrack[]
        moved: boolean
        rollPair?: { left: string; right: string }
    } | null>(null)

    const snapCandidates = useCallback((tks: TimelineTrack[], excludeClipIds: readonly string[]) =>
        collectSnapCandidates(tks, { extra: [playheadRef.current], excludeClipIds }), [])

    const onClipDown = (e: PointerEvent, clipId: string) => {
        e.stopPropagation()
        if (e.button === 1) { startMmbPan(e); return }
        if (e.button === 2) { openClipMenu(clipId, e.x, e.y); return }
        setSelectedClipId(clipId)
        const found = findClip(tracksRef.current, clipId)
        if (!found) return
        ;(e.currentTarget as { setPointerCapture?: () => void } | undefined)?.setPointerCapture?.()
        const rect = screenRectOf(`timeline-lanes-${node.id}`)
        const scale = getScale()
        const pointerTime = timeFromScreenX(e.x, rect.x, scale)
        // The trim zone is SCREEN px (divided by board scale, or it vanishes
        // zoomed out), capped to a third of the clip so narrow clips can still
        // move, and never narrower than the drawn handle (zoomed in, 8 screen
        // px is under the handle's 6 local px).
        const clipStartX = (found.clip.timelineStart - offsetSecRef.current) * pxPerSecRef.current
        const clipEndX = clipStartX + found.clip.duration * pxPerSecRef.current
        const grabX = (e.x - rect.x) / scale
        const hotZone = Math.min(Math.max(EDGE_HOT_ZONE / scale, TRIM_HANDLE_W), (clipEndX - clipStartX) / 3)
        let mode: NonNullable<typeof clipDragRef.current>["mode"] =
            grabX - clipStartX <= hotZone ? "trim-start"
            : clipEndX - grabX <= hotZone ? "trim-end"
            : "move"
        // Alt without an abutting partner stays a plain trim.
        let rollPair: { left: string; right: string } | undefined
        if (e.altKey && (mode === "trim-start" || mode === "trim-end")) {
            const lane = tracksRef.current[found.trackIndex].clips
            if (mode === "trim-start" && found.clipIndex > 0) {
                const prev = lane[found.clipIndex - 1]
                if (Math.abs(prev.timelineStart + prev.duration - found.clip.timelineStart) <= EPS) {
                    rollPair = { left: prev.id, right: clipId }
                }
            } else if (mode === "trim-end" && found.clipIndex < lane.length - 1) {
                const nxt = lane[found.clipIndex + 1]
                if (Math.abs(found.clip.timelineStart + found.clip.duration - nxt.timelineStart) <= EPS) {
                    rollPair = { left: clipId, right: nxt.id }
                }
            }
            if (rollPair) mode = "roll"
        } else if (mode === "trim-end" && (e.metaKey || e.ctrlKey)) {
            mode = "ripple-end"
        }
        if (mode !== "move") {
            setTrimDragUI({ clipId: mode === "roll" ? rollPair!.right : clipId, mode })
        }
        clipDragRef.current = {
            mode, clipId, rect, scale,
            grabOffsetSec: pointerTime - found.clip.timelineStart,
            startTracks: tracksRef.current, lastTracks: tracksRef.current, moved: false,
            rollPair,
        }
    }

    const onClipMove = (e: PointerEvent) => {
        if (moveMmbPan(e)) return
        const d = clipDragRef.current
        if (!d) return
        e.stopPropagation()
        const found = findClip(d.startTracks, d.clipId)
        if (!found) return
        const src = sourceByGuid.get(found.clip.sourceGuid)
        const maxSource = src?.durationSec
        const pointerTime = timeFromScreenX(e.x, d.rect.x, d.scale)
        const own = d.rollPair ? [d.rollPair.left, d.rollPair.right] : [d.clipId]
        const snap = (t: number) => snapRef.current ? snapTime(t, snapCandidates(d.startTracks, own), 8 / pxPerSecRef.current) : t

        let next: TimelineTrack[] | null = null
        if (d.mode === "move") {
            const newStart = Math.max(0, snap(pointerTime - d.grabOffsetSec))
            const localY = (e.y - d.rect.y) / d.scale
            // Any lane, regardless of kind.
            const targetTrack = computeTimelineLaneLayout(d.startTracks, laneHeight).trackAtY(localY)
            next = moveClip(d.startTracks, d.clipId, newStart, targetTrack)
        } else if (d.mode === "trim-start") {
            next = trimClipStart(d.startTracks, d.clipId, snap(pointerTime), maxSource)
        } else if (d.mode === "ripple-end") {
            next = rippleTrimClipEnd(d.startTracks, d.clipId, snap(pointerTime), maxSource)
        } else if (d.mode === "roll" && d.rollPair) {
            const left = findClip(d.startTracks, d.rollPair.left)
            const leftSrcDur = left ? sourceByGuid.get(left.clip.sourceGuid)?.durationSec : undefined
            next = rollEdit(d.startTracks, d.rollPair.left, d.rollPair.right, snap(pointerTime), leftSrcDur)
        } else {
            next = trimClipEnd(d.startTracks, d.clipId, snap(pointerTime), maxSource)
        }
        if (next) {
            d.lastTracks = next
            d.moved = true
            setWorkingTracks(next)
        }
    }

    const endClipDrag = () => {
        const d = clipDragRef.current
        if (!d) return
        clipDragRef.current = null
        setTrimDragUI(null)
        if (d.moved) commit(d.lastTracks, "commit")
        setWorkingTracks(null)
    }
    const onClipUp = (e: PointerEvent) => { if (!endMmbPan(e) && clipDragRef.current) { e.stopPropagation(); endClipDrag() } }
    const onClipLostCapture = () => { endMmbPan(); endClipDrag() }   // commits what the drag reached

    const addTrackAction = () => {
        if (tracks.length >= MAX_TRACKS) return
        onParamChange?.(node.id, "tracks", addTrack(tracks), "commit")
    }
    // The executor bakes union-solo and per-lane silencing.
    const toggleLaneMute = (ti: number) => { commit(setTrackMuted(tracks, ti, !tracks[ti]?.muted), "commit") }
    const toggleLaneSolo = (ti: number) => { commit(setTrackSolo(tracks, ti, !tracks[ti]?.solo), "commit") }
    const topTrackEmpty = (tracks[tracks.length - 1]?.clips.length ?? 0) === 0
    const canRemoveTopTrack = tracks.length > 1 && topTrackEmpty
    const removeTopTrack = () => {
        if (canRemoveTopTrack) onParamChange?.(node.id, "tracks", tracks.slice(0, -1), "commit")
    }
    const fit = () => {
        setPxPerSec(Math.max(minPxPerSec, Math.min(MAX_PX_PER_SEC, contentWidth / Math.max(compDuration, 1))))
        setOffsetSec(0)
    }
    // F on a selected timeline also runs Fit: useGraphFraming calls it via the
    // registry after framing.
    const fitRef = useRef(fit); fitRef.current = fit
    useEffect(() => registerTimelineFit(node.id, () => fitRef.current()), [node.id])
    // The managed-wire prune runs where no store reaches: what each wired
    // node's video names, a filtered video's own guid among them (#1060).
    useEffect(() => registerTimelinePublishedGuids(node.id, (fromNodeId) =>
        resolveUpstreamVideoSources(node.id, [{ fromNodeId, toNodeId: node.id, toPortId: "in-video" }],
            id => playbackStore?.getSnapshot().nodeVideoOutputs.get(id), () => undefined).map(s => s.guid)),
    [node.id, playbackStore])

    useEmptyTimelineFit({
        compDuration, pxPerSec, offsetSec,
        scope: viewStateScope, nodeId: node.id,
        fit: () => fitRef.current(),
        setView: (p, o) => { setPxPerSec(p); setOffsetSec(o) },
    })
    const frameClipGeometry = (clip: { timelineStart: number; duration: number }) =>
        frameClipView(clip, contentWidth, minPxPerSec, MAX_PX_PER_SEC, setPxPerSec, setOffsetSec)
    frameClipRef.current = () => {
        const id = selectedClipIdRef.current
        if (!id) return
        const found = findClip(tracksRef.current, id)
        if (found) frameClipGeometry(found.clip)
    }
    // Frames the expanded geometry directly: tracksRef only updates after the
    // commit round-trips through params.
    expandClipRef.current = () => {
        const id = selectedClipIdRef.current
        if (!id) return
        const found = findClip(tracksRef.current, id)
        if (!found) return
        const srcDur = sourceByGuid.get(found.clip.sourceGuid)?.durationSec
        if (!srcDur || srcDur <= 0) { frameClipGeometry(found.clip); return }
        const next = expandClipToFullSource(tracksRef.current, id, srcDur)
        if (next && next !== tracksRef.current) commit(next, "commit")
        const expanded = next ? findClip(next, id) : found
        if (expanded) frameClipGeometry(expanded.clip)
    }

    // Windows: vertical wheel is DECLINED so it zooms via onMagnify; horizontal
    // pans.
    const { onBodyMagnify, onBodyScroll } = useTimelineWheel({
        lanesTestId: `timeline-lanes-${node.id}`, getScale, pxPerSecRef, offsetSecRef, setPxPerSec, setOffsetSec,
        minPxPerSec, maxPxPerSec: MAX_PX_PER_SEC,
    })

    const { tickStep, ticks } = useRulerTicks(pxPerSec, offsetSec, secPerContent)

    // From displayTracks: interim edits never reach params, so a slider bound
    // to params would snap back on release.
    const selected = selectedClipId ? findClip(displayTracks, selectedClipId) : null
    const selectedMaxSource = selected ? sourceByGuid.get(selected.clip.sourceGuid)?.durationSec : undefined
    // workingTracks drives the slider, interim onParamChange the pipeline.
    const onSpeedChange = (v: number, phase: ChangePhase) => {
        if (!selected) return
        const next = setClipSpeed(tracks, selected.clip.id, v, selectedMaxSource)
        if (!next) return
        if (phase === "commit") { commit(next, "commit"); setWorkingTracks(null) }
        else { setWorkingTracks(next); commit(next, "live") }
    }
    // Detach Audio needs a source KNOWN to have audio.
    const selectedIsVideo = !!selected && normalizeKind(selected.clip.kind) !== "audio"
    const selectedAudioEnabled = selected?.clip.audioEnabled !== false
    const selectedSourceHasAudio = !!selected && sourceByGuid.get(selected.clip.sourceGuid)?.hasAudio === true
    const selectedCanDetach = selectedIsVideo && selectedSourceHasAudio
    const onDetachAudio = () => {
        if (!selected) return
        const next = detachAudio(tracks, selected.clip.id, MAX_TRACKS)
        if (next === tracks) { showToast("Track limit reached"); return }
        commit(next, "commit")
    }
    const onToggleAudioEnabled = () => {
        if (selected) commit(setClipAudioEnabled(tracks, selected.clip.id, !selectedAudioEnabled), "commit")
    }
    // A looping source wraps, so the right-edge trim extends to any length.
    const { selectedLoop, canLoop, onToggleLoop } = useClipLoop({ selected, tracks, sourceDurationRef, commit })
    const { onStartChange, onDurationChange } = useClipTiming({ selected, tracks, sourceDurationRef, commit, setWorkingTracks })
    // Absent hasAudio counts as audible.
    const selectedHasAudio = !!selected
        && (normalizeKind(selected.clip.kind) === "audio"
            || sourceByGuid.get(selected.clip.sourceGuid)?.hasAudio !== false)
    // With envelope points the slider reads and writes at the playhead.
    const selectedRampCount = selected?.clip.volumeRamps?.length ?? 0
    const selectedVolume = selected
        ? (selectedRampCount > 0
            ? volumeAtTime(selected.clip, Math.max(0, Math.min(selected.clip.duration, playheadSec - selected.clip.timelineStart)))
            : selected.clip.volume ?? 1)
        : 1
    const { onAddVolumePoint, onClearVolumeRamps, onVolumeChangeAtPlayhead, onMoveVolumePoint, onRemoveVolumePoint } =
        useVolumeEnvelope({ selected, tracks, tracksRef, playheadRef, commit, setWorkingTracks })
    const onVolumeChange = (v: number, phase: ChangePhase) => {
        if (!selected) return
        // The keyframe rule: with points, write at the playhead.
        if (selectedRampCount > 0) { onVolumeChangeAtPlayhead(v, phase); return }
        const next = setClipVolume(tracks, selected.clip.id, v)
        if (!next) return
        if (phase === "commit") { commit(next, "commit"); setWorkingTracks(null) }
        else { setWorkingTracks(next); commit(next, "live") }
    }
    const toggleMute = () => {
        if (selected) commit(setClipMuted(tracks, selected.clip.id, !selected.clip.muted), "commit")
    }
    // Transform and fit are video-only; fades apply to any clip.
    const selectedFit: ClipFitMode = selected?.clip.fit ?? "fit"
    // Keyed clips read and write at the playhead.
    const selectedKeyCount = selected?.clip.transformKeys?.length ?? 0
    const selectedTransform: ClipTransform = selected
        ? (selectedKeyCount > 0
            ? transformAtTime(selected.clip, Math.max(0, Math.min(selected.clip.duration, playheadSec - selected.clip.timelineStart)))
            : selected.clip.transform ?? {})
        : {}
    const selectedHasTransform = !!selected && (selectedFit !== "fit" || Object.keys(selectedTransform).length > 0)
    const { onAddTransformKey, onClearTransformKeys, writeKeyAtPlayhead, onRemoveTransformKey } =
        useTransformKeys({ selected, tracks, tracksRef, playheadRef, commit, setWorkingTracks })
    // A clip whose filtered frames come in late names the filter that feeds
    // it, whose Render bakes them (#1060).
    const degradedExits = useLiveDegradedExits(inspectorOpen && selected !== null)
    const selectedExitId = selected ? sourceByGuid.get(selected.clip.sourceGuid)?.nodeId : undefined
    const renderHintNode = selectedExitId !== undefined && degradedExits.has(selectedExitId) ? resolveNode?.(selectedExitId) : undefined
    const onRenderHint = () => {
        if (selectedExitId !== undefined && renderHintNode) onButtonPress?.(selectedExitId, renderHintNode.type, RENDER_VIDEO_BUTTON)
    }
    const selectedFadeIn = selected?.clip.fadeInSec ?? 0
    const selectedFadeOut = selected?.clip.fadeOutSec ?? 0
    const selectedDuration = selected?.clip.duration ?? 0
    const { onFitChange, applyFitAction, onTransformChange: onTransformChangeFlat, onResetTransform, onFadeChange } =
        useClipTransformHandlers({ selected, tracks, commit, setWorkingTracks })
    const onTransformChange = (field: keyof ClipTransform, v: number, phase: ChangePhase) => {
        if (selectedKeyCount > 0) writeKeyAtPlayhead({ [field]: v }, phase)
        else onTransformChangeFlat(field, v, phase)
    }
    // In + out <= duration with fade-in priority, as setClipFades: each
    // slider's max is the room the other leaves.
    const maxFadeIn = selectedDuration
    const maxFadeOut = Math.max(0, selectedDuration - selectedFadeIn)
    const { selectedTransitionSec, selectedTransitionGraphRef, maxTransitionSec, onTransitionChange, onTransitionRemove, canAddDissolve, addTransition, openWedgeMenu, resizeTransition } =
        useTimelineTransitions({ selected, displayTracks, tracks, tracksRef, sourceDurationRef, commit, setWorkingTracks, showToast, ctxMenu, listTransitionGraphs, transitionDropRequest })
    const showLabels = params.showClipLabels === true
    const { openClipMenu, openLaneMenu, openGutterLaneMenu, openDrivenByMenu } = useTimelineMenus({
        ctxMenu, tracks, displayTracks, maxTracks: MAX_TRACKS, playheadRef, channels,
        sourceHasAudio: (g) => sourceByGuid.get(g)?.hasAudio === true,
        sourceDurationSec: (g) => sourceByGuid.get(g)?.durationSec,
        commit, setSelectedClipId, showToast, frameSelectedClip, canAddDissolve, addTransition,
        snapEnabled, toggleSnap: () => setSnapEnabled(s => !s), fit, addTrackAction, removeTopTrack, canRemoveTopTrack,
        showLabels, setShowLabels: (v) => onParamChange?.(node.id, "showClipLabels", v, "commit"),
        makeSignalGraphUnique: emitAction
            ? (clipId: string) => emitAction({ type: "makeClipSignalGraphUnique", nodeId: node.id, clipId })
            : undefined,
    })
    // Publishes the selected video clip's transform to each downstream monitor
    // for its handles. Keyed by gizmoSig, with the callback on a ref, so it
    // re-publishes only when selection, transform or range change.
    const gizmoTransformRef = useRef<(partial: Partial<ClipTransform>, phase: ChangePhase) => void>(() => {})
    gizmoTransformRef.current = (partial, phase) => {
        if (!selected) return
        if (selectedKeyCount > 0) { writeKeyAtPlayhead(partial, phase); return }
        const next = setClipTransform(tracks, selected.clip.id, partial)
        if (!next) return
        if (phase === "commit") { commit(next, "commit"); setWorkingTracks(null) }
        else { setWorkingTracks(next); commit(next, "live") }
    }
    const gizmoFitRef = useRef<(fit: ClipFitMode) => void>(() => {}); gizmoFitRef.current = applyFitAction
    const gizmoResetRef = useRef<() => void>(() => {}); gizmoResetRef.current = onResetTransform
    const gizmoActive = !!selected && selectedIsVideo
    const gizmoSig = gizmoActive
        ? `${selected!.clip.id}|${selectedFit}|${JSON.stringify(selectedTransform)}|${selected!.clip.timelineStart}|${selected!.clip.duration}|${selectedKeyCount > 0 ? playheadSec.toFixed(3) : ""}`
        : ""
    const monitorIdsStr = (downstreamMonitorIds ?? []).join(",")
    // Overwrite in the effect BODY, with no clearing cleanup: cleanup runs
    // before every re-run, and a null-then-ctx flicker per interim commit would
    // remount the monitor overlay mid-drag and drop its pointer capture.
    useEffect(() => {
        if (!playbackStore) return
        const monitorIds = downstreamMonitorIds ?? []
        if (!gizmoActive || !selected || monitorIds.length === 0) {
            for (const id of monitorIds) playbackStore.publishVideoGizmoContext(id, null)
            return
        }
        const src = sourceByGuid.get(selected.clip.sourceGuid)
        const ctx: VideoGizmoContext = {
            timelineNodeId: node.id,
            selectedClipId: selected.clip.id,
            clipRange: { start: selected.clip.timelineStart, end: selected.clip.timelineStart + selected.clip.duration },
            fit: selectedFit,
            transform: selectedTransform,
            sourceSize: { width: src?.width || params.width || 1, height: src?.height || params.height || 1 },
            raster: { width: params.width || 1, height: params.height || 1 },
            onTransformChange: (p, phase) => gizmoTransformRef.current(p, phase),
            onFitChange: (f) => gizmoFitRef.current(f),
            onResetTransform: () => gizmoResetRef.current(),
            topmostClipIdAt: (fx, fy, t) => topmostClipIdAtRef.current(fx, fy, t),
        }
        for (const id of monitorIds) playbackStore.publishVideoGizmoContext(id, ctx)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [playbackStore, node.id, gizmoSig, monitorIdsStr])
    // Cleared only on unmount or a monitor-set change.
    useEffect(() => {
        return () => {
            if (!playbackStore) return
            for (const id of (downstreamMonitorIds ?? [])) playbackStore.publishVideoGizmoContext(id, null)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [playbackStore, monitorIdsStr])
    // A monitor forwards a click as a raster FRACTION plus its displayed time:
    // select the topmost enabled video clip there; a miss deselects. On a
    // stable ref so registration doesn't churn.
    const pickRef = useRef<(fx: number, fy: number, timeSec: number) => boolean>(() => false)
    // Shared by the pick and the gizmo's overlap check.
    const topmostClipIdAt = (fx: number, fy: number, timeSec: number): string | null => {
        const rw = params.width || 1, rh = params.height || 1
        const px = fx * rw, py = fy * rh
        for (let ti = tracks.length - 1; ti >= 0; ti--) {   // highest index is topmost
            const track = tracks[ti]
            if (track.enabled === false) continue
            for (const clip of track.clips) {
                if (normalizeKind(clip.kind) !== "video") continue
                const start = clip.timelineStart, end = start + clip.duration
                if (timeSec < start - EPS || timeSec >= end - EPS) continue
                const src = sourceByGuid.get(clip.sourceGuid)
                const sourceSize = { width: src?.width || rw, height: src?.height || rh }
                const rect = clipRectInRaster(clip.fit ?? "fit", clip.transform ?? {}, sourceSize, { width: rw, height: rh })
                if (pointInRasterRect(px, py, rect)) return clip.id
            }
        }
        return null
    }
    const topmostClipIdAtRef = useRef(topmostClipIdAt); topmostClipIdAtRef.current = topmostClipIdAt
    pickRef.current = (fx, fy, timeSec) => {
        const id = topmostClipIdAt(fx, fy, timeSec)
        if (id) { setSelectedClipId(id); return true }
        setSelectedClipId(null)
        return false
    }
    useEffect(() => {
        if (!playbackStore) return
        const ids = downstreamMonitorIds ?? []
        const unregs = ids.map(id => playbackStore.registerVideoPick(id, (fx, fy, t) => pickRef.current(fx, fy, t)))
        return () => { for (const u of unregs) u() }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [playbackStore, monitorIdsStr])
    const inspectorBadge = (
        <TimelinePillBadges
            nodeId={node.id}
            settingsOpen={settingsOpen}
            inspectorOpen={inspectorOpen}
            onToggle={(which) => {
                if (which === "settings") {
                    const next = !settingsOpen
                    setSettingsOpen(next)
                    if (next) setInspectorOpen(false)
                } else {
                    const next = !inspectorOpen
                    setInspectorOpen(next)
                    if (next) setSettingsOpen(false)
                }
            }}
        />
    )
    // A preset writes both dimensions in one history entry.
    const onCompSizeChange = useCallback((w: number, h: number) => {
        onParamsChange?.(node.id, [{ paramKey: "width", value: w }, { paramKey: "height", value: h }])
    }, [onParamsChange, node.id])
    const onCompFpsChange = useCallback((f: number) => {
        onParamChange?.(node.id, "fps", f, "commit")
    }, [onParamChange, node.id])
    const inspectorWidth = Math.max(240, Math.min(320, effectiveWidth))
    // Centred on the node, not the lanes area (that drifts it right by half
    // the gutter).
    const inspectorLeft = Math.max(0, (effectiveWidth - inspectorWidth) / 2)
    const inspectorTop = effectiveHeight + PILL_BELOW_GAP + NODE_TITLE_PILL_HEIGHT + sp.sm

    return (
        <View
            style={{ position: "absolute", left: node.x, top: node.y, width: effectiveWidth, height: effectiveHeight }}
            sharedTransform={sharedTransform}
        >
            <View
                testID={nodeTestId}
                style={{
                    position: "absolute", top: 0, left: 0, width: effectiveWidth, height: effectiveHeight,
                    backgroundColor: colors.background,
                    ...nodeBorderStyle(ng, colors, { selected: isSelected, hidden: isHidden, highlight: isTimelineDropTarget ? colors.accent : undefined }),
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    overflow: "hidden",
                }}
                onPointerEnter={() => onHover?.(node.id)}
                onPointerLeave={() => onHoverEnd?.(node.id)}
                onPointerDown={bodyHandlers.onPointerDown}
                onPointerMove={bodyHandlers.onPointerMove}
                onPointerUp={bodyHandlers.onPointerUp} onLostPointerCapture={bodyHandlers.onLostPointerCapture}
                onMagnify={onBodyMagnify}
                onScroll={onBodyScroll}
            >
                {/* Ruler, inset by the gutter so time->x stays container-relative */}
                <View
                    testID={`timeline-ruler-${node.id}`}
                    style={{
                        position: "absolute", top: 0, left: GUTTER, right: 0, height: RULER_H,
                        backgroundColor: colors.background, overflow: "hidden",
                    }}
                    onPointerDown={(e: PointerEvent) => {
                        if (e.button === 2) { e.stopPropagation(); openLaneMenu(e.x, e.y); return }
                        onRulerDown(e)
                    }}
                    onPointerMove={onRulerMove}
                    onPointerUp={onRulerUp} onLostPointerCapture={onRulerLostCapture}
                >
                    {ticks.map((t, i) => {
                        const x = timeToX(t)
                        if (x < 0 || x > contentWidth) return null
                        return (
                            <View key={i} style={{ position: "absolute", left: x, top: 0, bottom: 0 }}>
                                <View style={{ position: "absolute", left: 0, top: 0, width: 1, height: 6, backgroundColor: colors.border }} />
                                <Text testID={`timeline-tick-${node.id}-${Math.round(t * 10)}`} style={{ position: "absolute", left: 2, top: 7, fontSize: typo.fontSizeXs, color: colors.textSecondary }}>
                                    {formatTick(t, tickStep)}
                                </Text>
                            </View>
                        )
                    })}
                </View>

                {/* Gutter: lane numbers, Mute/Solo */}
                <TimelineGutter
                    nodeId={node.id}
                    top={RULER_H}
                    width={GUTTER}
                    height={lanesAreaHeight}
                    tracks={displayTracks}
                    laneHeight={laneHeight}
                    laneTop={layout.laneTopForTrack}
                    laneLabel={layout.laneLabel}
                    onLaneMenu={openGutterLaneMenu}
                    onToggleMute={toggleLaneMute}
                    onToggleSolo={toggleLaneSolo}
                />

                {/* Track lanes, inset by the gutter */}
                <View
                    testID={`timeline-lanes-${node.id}`}
                    style={{
                        position: "absolute", top: RULER_H, left: GUTTER, right: 0, height: lanesAreaHeight,
                        overflow: "hidden",
                    }}
                >
                    <TimelineLaneBackgrounds
                        nodeId={node.id} trackCount={displayTracks.length} laneHeight={laneHeight}
                        laneTop={layout.laneTopForTrack} signalDropTrackIndex={signalDropTrackIndex}
                        onLaneMenu={openLaneMenu} startMmbPan={startMmbPan} moveMmbPan={moveMmbPan} endMmbPan={endMmbPan}
                    />
                    {/* Clips are FLAT in one stable parent, absolute by lane: a clip
                        crossing lanes mid-drag is never re-parented, so its element
                        and its pointer capture survive. */}
                    {displayTracks.flatMap((track, ti) => {
                        const laneTop = layout.laneTopForTrack(ti)
                        return track.clips.map(clip => {
                            const x = timeToX(clip.timelineStart)
                            const w = clip.duration * pxPerSec
                            if (x + w < 0 || x > contentWidth) return null
                            const src = sourceByGuid.get(clip.sourceGuid)
                            const isSel = clip.id === selectedClipId
                            // The tint keys on the clip's kind, not the lane.
                            const isAudio = normalizeKind(clip.kind) === "audio"
                            const showAudioSuffix = shouldSuffixAudioLabel(clip.kind, src?.kind)
                            // A flat pill until peaks resolve.
                            const peaks = isAudio && src ? peaksBySource.get(src.path) : undefined
                            const srcDur = src?.durationSec ?? 0
                            const showWaveform = !!peaks && srcDur > 0
                            // A transform glyph shows a non-identity transform / fit.
                            const clipH = laneHeight - 6
                            const fadeInW = clip.fadeInSec ? Math.min(clip.fadeInSec * pxPerSec, Math.max(2, w)) : 0
                            const fadeOutW = clip.fadeOutSec ? Math.min(clip.fadeOutSec * pxPerSec, Math.max(2, w)) : 0
                            const hasXform = !isAudio && (((clip.fit ?? "fit") !== "fit") || (!!clip.transform && Object.keys(clip.transform).length > 0))
                            // Wrap marks: wide passes only, culled to the visible span.
                            const visL = Math.max(0, -x)
                            const visR = Math.min(Math.max(2, w), contentWidth - x)
                            const wrapTimes = clip.loop === true && srcDur > 0 && (srcDur / clip.speed) * pxPerSec >= WRAP_MARK_MIN_PX
                                ? loopWrapTimes(clip, srcDur).filter(t => t * pxPerSec >= visL - 1 && t * pxPerSec <= visR + 1) : []
                            // Aspect-correct cells, each the strip tile nearest its source
                            // time: zoom changes the cell count, never the shape. Cells
                            // outside the visible range are culled.
                            const strip = !isAudio && src ? filmstripsBySource.get(src.path) : undefined
                            const stripCells = strip && srcDur > 0
                                ? filmstripCells({
                                    clipW: Math.max(2, w), clipH,
                                    srcDurSec: srcDur, sourceInSec: clip.sourceIn,
                                    windowSec: clip.duration * clip.speed,
                                    loop: clip.loop === true,
                                    tileAspect: strip.height > 0 ? strip.tileWidth / strip.height : 0,
                                    tileCount: strip.tileCount,
                                    visibleLeft: Math.max(0, -x),
                                    visibleRight: Math.min(Math.max(2, w), contentWidth - x),
                                })
                                : []
                            const hasStrip = (!!strip && stripCells.length > 0) || src?.still === true
                            const isHovered = clip.id === hoveredClipId
                            // Hidden on slivers; the hot zone still trims there.
                            const showHandles = (isSel || isHovered) && w > 24
                            return (
                                <View
                                    key={clip.id}
                                    testID={`timeline-clip-${clip.id}`}
                                    style={{
                                        position: "absolute", left: x, top: laneTop + 3, width: Math.max(2, w), height: laneHeight - 6,
                                        borderRadius: 4,
                                        backgroundColor: isAudio ? hexAlpha(colors.success, 0.2) : colors.surfaceHover,
                                        borderWidth: isSel ? 2 : 1,
                                        borderColor: isSel ? colors.accent : (isAudio ? colors.success : colors.border),
                                        overflow: "hidden",
                                        justifyContent: "center",
                                        // A disabled lane's clips are dropped from the bake.
                                        opacity: track.enabled === false ? 0.4 : 1,
                                    }}
                                    onPointerDown={(e: PointerEvent) => onClipDown(e, clip.id)}
                                    onPointerMove={onClipMove}
                                    onPointerUp={onClipUp} onLostPointerCapture={onClipLostCapture}
                                    onPointerEnter={() => setHoveredClipId(clip.id)}
                                    onPointerLeave={() => setHoveredClipId(prev => (prev === clip.id ? null : prev))}
                                >
                                    {hasStrip && strip && (
                                        <View
                                            testID={`timeline-clip-filmstrip-${clip.id}`}
                                            style={{ position: "absolute", left: 0, top: 0, width: Math.max(2, w), height: clipH, pointerEvents: "none" }}
                                        >
                                            {stripCells.map(cell => (
                                                <View
                                                    key={cell.index}
                                                    testID={`timeline-clip-filmstrip-cell-${clip.id}-${cell.index}`}
                                                    style={{ position: "absolute", left: cell.left, top: 0, width: cell.width, height: clipH, overflow: "hidden" }}
                                                >
                                                    <Image
                                                        testID={`timeline-clip-filmstrip-img-${clip.id}-${cell.index}`}
                                                        textureId={strip.textureId}
                                                        resizeMode="stretch"
                                                        style={{ position: "absolute", left: cell.imageLeft, top: 0, width: cell.imageWidth, height: clipH }}
                                                    />
                                                </View>
                                            ))}
                                        </View>
                                    )}
                                    {src?.still && <StillClipCells playbackStore={playbackStore} nodeId={src.nodeId} clipId={clip.id} width={Math.max(2, w)} height={clipH} visibleLeft={Math.max(0, -x)} visibleRight={Math.min(Math.max(2, w), contentWidth - x)} />}
                                    {showWaveform && peaks && (
                                        <WaveformBars
                                            testID={`timeline-clip-waveform-${clip.id}`}
                                            peaks={peaks}
                                            startFrac={clip.sourceIn / srcDur}
                                            endFrac={(clip.sourceIn + clip.duration * clip.speed) / srcDur}
                                            width={Math.max(2, w)}
                                            height={laneHeight - 6}
                                            color={hexAlpha(colors.success, 0.55)}
                                            visibleLeft={Math.max(0, -x)}
                                            visibleRight={Math.min(Math.max(2, w), contentWidth - x)}
                                        />
                                    )}
                                    {/* Fade wedges */}
                                    {fadeInW > 0 && (
                                        <View testID={`timeline-clip-fadein-${clip.id}`} style={{ position: "absolute", left: 0, top: 0, width: fadeInW, height: clipH, pointerEvents: "none" }}>
                                            <Path d={`M 0 0 L ${fadeInW} 0 L 0 ${clipH} Z`} style={{ fill: hexAlpha(colors.text, 0.28), width: fadeInW, height: clipH }} />
                                        </View>
                                    )}
                                    {fadeOutW > 0 && (
                                        <View testID={`timeline-clip-fadeout-${clip.id}`} style={{ position: "absolute", right: 0, top: 0, width: fadeOutW, height: clipH, pointerEvents: "none" }}>
                                            <Path d={`M ${fadeOutW} 0 L ${fadeOutW} ${clipH} L 0 0 Z`} style={{ fill: hexAlpha(colors.text, 0.28), width: fadeOutW, height: clipH }} />
                                        </View>
                                    )}
                                    {/* Loop wrap marks: edge notches, never across the pictures */}
                                    {wrapTimes.map((t, wi) => (
                                        <React.Fragment key={`wrap-${wi}`}>
                                            <View testID={wi === 0 ? `timeline-clip-loopwrap-${clip.id}` : undefined}
                                                style={{ position: "absolute", left: Math.round(t * pxPerSec), top: 0, width: 1, height: WRAP_MARK_H, backgroundColor: hexAlpha(colors.text, 0.5), pointerEvents: "none" }} />
                                            <View style={{ position: "absolute", left: Math.round(t * pxPerSec), bottom: 0, width: 1, height: WRAP_MARK_H, backgroundColor: hexAlpha(colors.text, 0.5), pointerEvents: "none" }} />
                                        </React.Fragment>
                                    ))}
                                    {/* Transform glyph */}
                                    {hasXform && (
                                        <View testID={`timeline-clip-xform-${clip.id}`} style={{ position: "absolute", right: 3, top: 3, pointerEvents: "none" }}>
                                            <Icon name="ui-transform" size={10} color={hexAlpha(colors.text, 0.7)} />
                                        </View>
                                    )}
                                    <ClipChips clip={clip}
                                        hasXform={hasXform} channelName={publishedChannelOf(clip.id, clipSignalNames)} />
                                    {/* A padded row: the name truncates while " Audio" survives,
                                        clipped to one line. The labels reserve the full glyph box
                                        (textBoxTrim "none"): cap-trimmed, overflow hidden clipped
                                        their descenders. */}
                                    {showLabels && (
                                    <View style={{ flexDirection: "row", paddingLeft: 8, paddingRight: 8, pointerEvents: "none", alignItems: "baseline", minWidth: 0, overflow: "hidden" }}>
                                        {/* Over a filmstrip the label carries its own scrim. */}
                                        <Text testID={`timeline-clip-label-${clip.id}`} style={{ flexShrink: 1, fontSize: typo.fontSizeSm, color: colors.text, textBoxTrim: "none", ...(hasStrip ? { backgroundColor: hexAlpha(colors.background, 0.6), backgroundRadius: 3, backgroundPaddingX: 3 } : {}) }} numberOfLines={1}>
                                            {src?.label ?? "?"}
                                        </Text>
                                        {showAudioSuffix && (
                                            <Text testID={`timeline-clip-audiosuffix-${clip.id}`} style={{ flexShrink: 0, fontSize: typo.fontSizeSm, color: colors.text, textBoxTrim: "none" }} numberOfLines={1}>
                                                {" Audio"}
                                            </Text>
                                        )}
                                    </View>
                                    )}
                                    {/* Visual only: no handlers, so the down bubbles to onClipDown,
                                        whose position math picks the trim mode. */}
                                    {showHandles && (
                                        <>
                                            <View
                                                testID={`timeline-clip-handle-l-${clip.id}`}
                                                style={{
                                                    position: "absolute", left: 0, top: 0, width: TRIM_HANDLE_W, height: clipH,
                                                    cursor: "ew-resize", alignItems: "center", justifyContent: "center",
                                                    backgroundColor: isSel ? colors.accent : hexAlpha(colors.text, 0.25),
                                                }}
                                            >
                                                <View style={{ width: 1.5, height: 10, borderRadius: 1, backgroundColor: isSel ? colors.background : hexAlpha(colors.background, 0.8) }} />
                                            </View>
                                            <View
                                                testID={`timeline-clip-handle-r-${clip.id}`}
                                                style={{
                                                    position: "absolute", right: 0, top: 0, width: TRIM_HANDLE_W, height: clipH,
                                                    cursor: "ew-resize", alignItems: "center", justifyContent: "center",
                                                    backgroundColor: isSel ? colors.accent : hexAlpha(colors.text, 0.25),
                                                }}
                                            >
                                                <View style={{ width: 1.5, height: 10, borderRadius: 1, backgroundColor: isSel ? colors.background : hexAlpha(colors.background, 0.8) }} />
                                            </View>
                                        </>
                                    )}
                                    {/* After the trim handles: hit-testing is document order, so a
                                        point handle at t=0/end wins over the edge hot zone inside its
                                        own rect (the NLE convention). */}
                                    {isSel && (clip.volumeRamps?.length ?? 0) > 0 && (
                                        <VolumeEnvelope clip={clip} w={Math.max(2, w)} h={clipH} getScale={getScale}
                                            onMove={onMoveVolumePoint} onRemove={onRemoveVolumePoint} />
                                    )}
                                    {isSel && (clip.transformKeys?.length ?? 0) > 0 && (
                                        <TransformKeyTicks clip={clip} w={Math.max(2, w)} h={clipH} onRemove={onRemoveTransformKey} />
                                    )}
                                    <ClipDropWash clipId={clip.id} w={Math.max(2, w)} h={clipH}
                                        signalHover={signalDropClipIds?.includes(clip.id) === true} />
                                </View>
                            )
                        })
                    })}
                    {/* After the clips, so it sits above them. Modified pointers fall
                        through to the clip edge gestures (roll/trim). */}
                    <TimelineTransitionChrome
                        nodeId={node.id}
                        junctions={computeJunctions(displayTracks, pxPerSec, offsetSec, contentWidth, layout.laneTopForTrack, laneHeight, sourceDurationRef.current)}
                        onAdd={addTransition}
                        onMenu={openWedgeMenu}
                        onEdgeDown={onClipDown} onEdgeMove={onClipMove} onEdgeUp={onClipUp} onEdgeLost={onClipLostCapture}
                        revealJunctions={transitionDragActive} dropJunctionId={transitionDropJunctionId}
                        pxPerSec={pxPerSec} getScale={getScale} onResize={resizeTransition}
                    />
                </View>

                {/* Body frame: adds the gutter. */}
                <TimelinePlayhead
                    nodeId={node.id} playhead={playhead} timeToX={timeToX} contentWidth={contentWidth}
                    left={GUTTER} height={RULER_H + lanesAreaHeight} color={colors.accent}
                />

                {/* Identity and mode are gesture-start state; the live numbers
                    ride displayTracks. */}
                {trimDragUI && (() => {
                    const found = findClip(displayTracks, trimDragUI.clipId)
                    if (!found) return null
                    // A roll tracks the boundary (the right clip's start).
                    const isStart = trimDragUI.mode === "trim-start" || trimDragUI.mode === "roll"
                    const edgeT = isStart ? found.clip.timelineStart : found.clip.timelineStart + found.clip.duration
                    const x = timeToX(edgeT)
                    const left = Math.max(GUTTER, Math.min(GUTTER + x - 42, effectiveWidth - 110))
                    const top = Math.max(2, RULER_H + layout.laneTopForTrack(found.trackIndex) - 20)
                    const label = trimDragUI.mode === "roll"
                        ? `Roll ${edgeT.toFixed(2)}s`
                        : `${isStart ? "In" : "Out"} ${edgeT.toFixed(2)}s · ${found.clip.duration.toFixed(2)}s${trimDragUI.mode === "ripple-end" ? " · ripple" : ""}`
                    return (
                        <View // eslint-disable-line magerie/no-hand-built-pill -- trim readout bubble (a sentence of text), not a key pill
                            testID={`timeline-trim-readout-${node.id}`}
                            style={{
                                position: "absolute", left, top,
                                backgroundColor: hexAlpha(colors.background, 0.92),
                                borderWidth: 1, borderColor: colors.border, borderRadius: 4,
                                paddingLeft: 6, paddingRight: 6, paddingTop: 2, paddingBottom: 2,
                                pointerEvents: "none",
                            }}
                        >
                            <Text testID={`timeline-trim-readout-text-${node.id}`} style={{ fontSize: typo.fontSizeXs, color: colors.text, textBoxTrim: "none" }}>
                                {label}
                            </Text>
                        </View>
                    )
                })()}
                <StaleDot testID={`node-stale-dot-${node.id}`} />
            </View>

            {isSelected && onResize && (
                <View
                    testID={`resize-handle-${node.id}`}
                    style={{
                        position: "absolute", right: 0, bottom: 0,
                        width: RESIZE_HANDLE_SIZE, height: RESIZE_HANDLE_SIZE, backgroundColor: colors.nodeSelected,
                    }}
                    onPointerDown={resizeHandlers.onPointerDown} onPointerMove={resizeHandlers.onPointerMove}
                    onPointerUp={resizeHandlers.onPointerUp} onLostPointerCapture={resizeHandlers.onLostPointerCapture}
                />
            )}

            {/* Off-screen debug state for tests */}
            <TimelineDebugState nodeId={node.id} selectedClipId={selectedClipId} tracks={tracks} displayTracks={displayTracks}
                playhead={playhead} bodyRenders={bodyRendersRef.current} pxPerSec={pxPerSec} offsetSec={offsetSec} trimDragUI={trimDragUI}
                compW={(params.width as number) || 0} compH={(params.height as number) || 0} compFps={(params.fps as number) || 0} />

            <View style={{ position: "absolute", left: 0, top: effectiveHeight, width: effectiveWidth, pointerEvents: "box-none" }}>
                <NodeTitlePill
                    nodeId={node.id}
                    nodeType={node.type}
                    label={node.label}
                    dragHandlers={dragHandlers}
                    onRename={onRename}
                    editTrigger={renameTrigger}
                    trailingContent={inspectorBadge}
                    onContextMenu={onContextMenu ? (pos) => onContextMenu(node.id, pos) : undefined}
                />
            </View>

            {/* Toast, e.g. the detach track-cap message: above the node, clear
                of the title pill and the panels below it. */}
            {toast && (
                <View style={{ position: "absolute", left: 0, top: 0, width: effectiveWidth, height: 0, pointerEvents: "none" }}>
                    <View testID={`timeline-toast-${node.id}`} style={{ position: "absolute", bottom: sp.sm, left: 0, right: 0, alignItems: "center" }}>
                        <View /* eslint-disable-line magerie/no-hand-built-pill -- transient toast, not a key pill */ style={{ backgroundColor: hexAlpha(colors.background, 0.92), borderRadius: 4, borderWidth: 1, borderColor: colors.border, paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}>
                            <Text testID={`timeline-toast-text-${node.id}`} style={{ fontSize: typo.fontSizeXs, color: colors.text }}>{toast}</Text>
                        </View>
                    </View>
                </View>
            )}

            {/* Above the board, or an auto-placed Monitor below covers it. */}
            {(inspectorOpen || settingsOpen) && <NodePanel x={node.x} y={node.y} width={effectiveWidth} height={effectiveHeight} sharedTransform={sharedTransform}>
                {/* Inspector: the selected clip's properties */}
                {inspectorOpen && (
                    <TimelineInspector
                        nodeId={node.id}
                        channels={channels}
                        drivenValues={drivenValues}
                        decodePending={decodePending}
                        onPickDrivenBy={selectedClipId ? (p, x, y) => openDrivenByMenu(selectedClipId, p, x, y) : undefined}
                        left={inspectorLeft}
                        top={inspectorTop}
                        width={inspectorWidth}
                        clip={selected?.clip ?? null}
                        sourceLabel={selected ? sourceByGuid.get(selected.clip.sourceGuid)?.label : undefined}
                        selectedIsVideo={selectedIsVideo}
                        selectedCanDetach={selectedCanDetach}
                        selectedHasAudio={selectedHasAudio}
                        selectedAudioEnabled={selectedAudioEnabled}
                        selectedHasTransform={selectedHasTransform}
                        fit={selectedFit}
                        transform={selectedTransform}
                        fadeIn={selectedFadeIn}
                        fadeOut={selectedFadeOut}
                        maxFadeIn={maxFadeIn}
                        maxFadeOut={maxFadeOut}
                        volume={selectedVolume}
                        volumeRampCount={selectedRampCount}
                        onAddVolumePoint={onAddVolumePoint}
                        onClearVolumeRamps={onClearVolumeRamps}
                        transformKeyCount={selectedKeyCount}
                        onAddTransformKey={onAddTransformKey}
                        onClearTransformKeys={onClearTransformKeys}
                        renderHintLabel={renderHintNode?.label}
                        onRenderHint={onRenderHint}
                        transitionSec={selectedTransitionSec}
                        maxTransitionSec={maxTransitionSec}
                        onTransitionChange={onTransitionChange}
                        onTransitionRemove={onTransitionRemove}
                        transitionGraphLabel={selectedTransitionGraphRef ? resolveNode?.(selectedTransitionGraphRef)?.label ?? selectedTransitionGraphRef : undefined}
                        selectedLoop={selectedLoop}
                        canLoop={canLoop}
                        onToggleLoop={onToggleLoop}
                        onStartChange={onStartChange}
                        onDurationChange={onDurationChange}
                        onSpeedChange={onSpeedChange}
                        onVolumeChange={onVolumeChange}
                        onToggleMute={toggleMute}
                        onDetachAudio={onDetachAudio}
                        onToggleAudioEnabled={onToggleAudioEnabled}
                        onFitChange={onFitChange}
                        onTransformChange={onTransformChange}
                        onResetTransform={onResetTransform}
                        onFadeChange={onFadeChange}
                    />
                )}

                {/* Composition settings; the badges keep it exclusive with the inspector */}
                {settingsOpen && (
                    <TimelineSettingsPanel
                        nodeId={node.id}
                        left={inspectorLeft}
                        top={inspectorTop}
                        width={inspectorWidth}
                        compWidth={params.width || 1280}
                        compHeight={params.height || 720}
                        fps={params.fps || 30}
                        onSizeChange={onCompSizeChange}
                        onFpsChange={onCompFpsChange}
                    />
                )}
            </NodePanel>}
        </View>
    )
})

export function VideoTimelineBody({ node, facts, ctx, connections, nodeMap, timelineWiring, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    const {
        filterDropTarget, timelineDropTarget, timelineDropRequest, signalBindRequest,
        transitionDropRequest, transitionDragActive,
    } = facts
    // Signal-subgraph drop hover (signal-design.md).
    const sd = filterDropTarget
    const signalDropHere = sd?.nodeId === node.id && (sd.kind === "signalClip" || sd.kind === "signalTrack") ? sd : undefined
    const playbackStore = ctx.playbackStore
    // On open the sources publish after the board mounts: hear them land, so
    // clips draw their filmstrips at once rather than at the next re-render.
    const upstreamIds = useMemo(
        () => connections.filter(c => c.toNodeId === node.id && c.toPortId.includes("in-video")).map(c => c.fromNodeId),
        [connections, node.id],
    )
    const outputsKey = useNodeVideoOutputsKey(playbackStore, upstreamIds)
    const sources = useMemo(
        () => upstreamVideoSources(node.id, connections, playbackStore, nodeMap),
        // outputsKey stands for the store's outputs the sources read.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [node.id, connections, playbackStore, nodeMap, outputsKey],
    )
    return (
        <VideoTimelineNode
            node={node}
            getScale={ctx.getScale}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            sources={sources}
            isTimelineDropTarget={timelineDropTarget?.nodeId === node.id}
            signalDropClipIds={signalDropHere?.affectedClipIds} signalDropTrackIndex={signalDropHere?.trackIndex}
            transitionDropJunctionId={filterDropTarget?.nodeId === node.id && filterDropTarget.kind === "junction" ? filterDropTarget.clipId : undefined}
            transitionDragActive={transitionDragActive} listTransitionGraphs={() => listTransitionGraphsFromNodes(nodeMap.values())}
            transitionDropRequest={transitionDropRequest?.nodeId === node.id ? transitionDropRequest : null}
            resolveNode={(id) => {
                const n = nodeMap.get(id)
                return n ? { label: n.label, type: n.type } : undefined
            }}
            onButtonPress={ctx.onButtonPress}
            viewStateScope={ctx.viewStateScope}
            dropRequest={timelineDropRequest?.nodeId === node.id ? timelineDropRequest : null}
            signalBindRequest={signalBindRequest?.nodeId === node.id ? signalBindRequest : null}
            dropPreviewRegistryRef={ctx.timelineDropPreviewRegistryRef}
            channels={timelineWiring?.channels}
            clipSignalNames={timelineWiring?.clipSignalNames}
            getNodeInstanceState={ctx.getNodeInstanceState}
            emitAction={ctx.emitAction}
            playbackStore={playbackStore}
            downstreamMonitorIds={timelineWiring?.monitors} interactionStore={ctx.store}
            chrome={chrome}
            onParamChange={ctx.onParamChange}
            onParamsChange={ctx.onParamsChange}
            sharedTransform={sharedTransform}
            renameTrigger={renameTrigger}
        />
    )
}
