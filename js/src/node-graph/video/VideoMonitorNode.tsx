// The native playback session (useVideoPlaybackSession) decodes on its own
// threads and repaints a registered texture every App tick, so the <Image>
// updates at frame rate without React. React handles only the transport bar,
// polled at 5 Hz while playing or moving (stopped while still); per poll only
// the leaves that show the time re-render (the scrub slider and timecode, the
// audio playhead, the gizmo), never the body (#1056). This adds the
// Monitor-only parts: transport registry, gizmo context, pick routing, audio
// body, volume params.

import React, { memo, useEffect, useMemo, useReducer, useRef, useState } from "react"
import { View, Text, Icon, Pressable, Slider, Button } from "../../components"
import { Image } from "../../components"
import { Tooltip } from "../../tooltip"
import { containCheckerCellSize } from "../nodePreviewLayout"
import { subscribeAudioPeaks, getCachedPeaks, waveformBarHeights } from "../videoWaveform"
import { normalizeKind, RENDER_VIDEO_BUTTON } from "../../video"
import type { TrackKind, VideoCompositionDesc } from "../../video"
import { useColors, useNodeGraph, useSpacing, useTypography } from "../../theme"
import { nodeBorderStyle } from "../nodeBorder"
import { useNodeShell, useResize, useDrag } from "../hooks"
import { useVideoPlaybackSession } from "./useVideoPlaybackSession"
import type { VideoSessionStatus } from "./useVideoPlaybackSession"
import { useLiveValue } from "./liveValue"
import { SessionTimeScrub } from "./SessionTimeScrub"
import { FrameFailureNote } from "./FrameFailureNote"
import { useLiveDegradedExits } from "./timelineChrome"
import type { LiveValue } from "./liveValue"
import { NodeTitlePill } from "../Node"
import { calculateNodeMinSize } from "../nodeFactory"
import { useNodeVideoOutput, type PlaybackStore, type VideoGizmoContext } from "../../pipeline"
import { computeContainTransform } from "../../graph-model"
import { MonitorGizmoOverlay } from "./MonitorGizmoOverlay"
import type { VideoMonitorParams } from "../../video"
import type { SharedTransform } from "../../styles"
import { localPointer } from "../../utils"
import { StaleDot } from "../NodeBadges"
import {
    NODE_WIDTH,
    NODE_HEIGHT,
    RESIZE_HANDLE_SIZE,
    type GraphNode,
    type SelectModifiers, type NodeChromeHandlers,
} from "../types"
import type { ChangePhase } from "../../utils"
import type { NodeBodyProps, FedRenderState } from "../graphNodeSlotCtx"

const TRANSPORT_FADE_MS = 120
const AUDIO_WAVEFORM_BARS = 64

/** A waveform + playhead once a single source's peaks resolve, else an
 *  audio icon, in the rect the video would fill. */
function MonitorAudioBody({ nodeId, peaks, clock }: {
    nodeId: string
    peaks: number[] | null
    clock: LiveValue<VideoSessionStatus | null>
}) {
    const colors = useColors()
    const typo = useTypography()
    const showWaveform = !!peaks && peaks.length > 0
    return (
        <View
            testID={`monitor-audio-body-${nodeId}`}
            style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" }}
        >
            {showWaveform ? (
                <View
                    testID={`monitor-audio-waveform-${nodeId}`}
                    style={{ position: "relative", width: "88%", height: "60%", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 1 }}
                >
                    {waveformBarHeights(peaks as number[], 0, 1, AUDIO_WAVEFORM_BARS).map((h, i) => (
                        <View key={i} style={{ flex: 1, height: `${Math.max(3, h * 100)}%`, backgroundColor: colors.accent, borderRadius: 1 }} />
                    ))}
                    <AudioPlayhead clock={clock} color={colors.text} />
                </View>
            ) : (
                <View style={{ alignItems: "center", gap: 6 }}>
                    <Icon name="ui-audio" size={28} color={colors.textSecondary} />
                    <Text numberOfLines={1} style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary, textOverflow: "ellipsis" }}>
                        Audio
                    </Text>
                </View>
            )}
        </View>
    )
}

/** A light full-height line so it reads over the accent bars on the dark
 *  body. Follows the clock itself. */
function AudioPlayhead({ clock, color }: { clock: LiveValue<VideoSessionStatus | null>; color: string }) {
    const st = useLiveValue(clock)
    const frac = st && st.duration > 0 ? Math.max(0, Math.min(1, st.time / st.duration)) : 0
    return <View style={{ position: "absolute", top: 0, bottom: 0, left: `${frac * 100}%`, width: 2, backgroundColor: color }} />
}

/** The gizmo hides outside its clip's span, so it follows the clock. */
function LiveMonitorGizmo({ clock, ...rest }: Omit<React.ComponentProps<typeof MonitorGizmoOverlay>, "currentTime"> & {
    clock: LiveValue<VideoSessionStatus | null>
}) {
    const st = useLiveValue(clock)
    return <MonitorGizmoOverlay {...rest} currentTime={st?.time ?? 0} />
}

export interface VideoMonitorNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    playbackStore?: PlaybackStore
    /** Tells unwired ("Connect a video") from wired with nothing to play yet. */
    videoSourceId?: string
    chrome: NodeChromeHandlers
    sharedTransform?: SharedTransform
    renameTrigger?: number
    onParamChange?: (nodeId: string, paramId: string, value: unknown, phase?: ChangePhase) => void
    /** The filter fed a video that feeds this Monitor, while its chain
     *  lowers (#1060): the Monitor offers its Render. */
    renderSourceId?: string
    renderSourceType?: string
    renderSourceState?: FedRenderState
    onButtonPress?: (nodeId: string, nodeType: string, buttonKey: string) => void
}

/** What the Monitor's Render offer reads: "Render again" once the render it
 *  plays is out of date, "Render" once its filter's frames came late with
 *  no render yet. */
function renderOfferLabel(state: FedRenderState, wasBehind: boolean): string | null {
    if (state === "stale") return "Render again"
    return state === "none" && wasBehind ? "Render" : null
}

export const VideoMonitorNode = memo(function VideoMonitorNode({
    node,
    getScale,
    isSelected,
    isDragging: isDraggingProp,
    isHidden,
    playbackStore,
    chrome,
    sharedTransform,
    renameTrigger,
    onParamChange,
    videoSourceId,
    renderSourceId,
    renderSourceType,
    renderSourceState = "none",
    onButtonPress,
}: VideoMonitorNodeProps) {
    const {
        onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd,
        onHover, onHoverEnd, onRename,
    } = chrome
    // Body renders, shown off-screen for tests: a playing session's poll
    // must not add any (#1056).
    const bodyRendersRef = useRef(0)
    bodyRendersRef.current++
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    const sp = useSpacing()
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT

    // Playback-only: the native session, not the descriptor/export.
    const volume = (node.params as VideoMonitorParams | undefined)?.volume ?? 1
    const muted = (node.params as VideoMonitorParams | undefined)?.muted === true
    // Native auto-loop; saved with the board.
    const loop = (node.params as VideoMonitorParams | undefined)?.loop === true
    const effectiveVolume = muted ? 0 : volume
    // Interim onParamChange doesn't round-trip into node.params, so a
    // controlled value={volume} FREEZES during a drag. Own the value while
    // dragging; the committed param takes over on release.
    const [volumeDrag, setVolumeDrag] = useState<number | null>(null)
    const volumeDisplay = volumeDrag ?? volume

    // Opt-in checker so an alpha comp doesn't read as broken over the default
    // opaque black. Preview-only; export never sees it.
    const transparencyGrid = (node.params as VideoMonitorParams | undefined)?.transparencyGrid === true

    // Its own pipeline output (a pass-through of its input), as JSON.
    const descriptorJson = useNodeVideoOutput(playbackStore, node.id)
    // For click -> raster-fraction mapping.
    const rasterSize = useMemo(() => {
        if (!descriptorJson) return { width: 0, height: 0 }
        try {
            const d = JSON.parse(descriptorJson) as { width?: number; height?: number }
            return { width: d.width || 0, height: d.height || 0 }
        } catch { return { width: 0, height: 0 } }
    }, [descriptorJson])
    // Any clip with a mattePath (as the Video Render preview decides). Opaque
    // comps never show the toggle.
    const hasAlphaClip = useMemo(() => {
        if (!descriptorJson) return false
        try {
            const d = JSON.parse(descriptorJson) as { tracks?: Array<{ clips?: Array<{ sourceRef?: { mattePath?: string } }> }> }
            return (d.tracks ?? []).some(t => (t.clips ?? []).some(c => !!c.sourceRef?.mattePath))
        } catch { return false }
    }, [descriptorJson])
    const gridActive = transparencyGrid && hasAlphaClip

    // EVERY clip audio-kind (semantic, not raster-size), so an audio-only
    // Timeline feeding the monitor qualifies too.
    const audioOnly = useMemo(() => {
        if (!descriptorJson) return false
        try {
            const d = JSON.parse(descriptorJson) as { tracks?: Array<{ clips?: Array<{ kind?: TrackKind }> }> }
            let clipCount = 0
            for (const t of d.tracks ?? []) for (const c of t.clips ?? []) {
                clipCount++
                if (normalizeKind(c.kind) !== "audio") return false
            }
            return clipCount >= 1
        } catch { return false }
    }, [descriptorJson])
    // A waveform only for exactly one distinct source.
    const audioPaths = useMemo(() => {
        if (!audioOnly || !descriptorJson) return [] as string[]
        try {
            const d = JSON.parse(descriptorJson) as { tracks?: Array<{ clips?: Array<{ sourceRef?: { path?: string } }> }> }
            const paths = new Set<string>()
            for (const t of d.tracks ?? []) for (const c of t.clips ?? []) if (c.sourceRef?.path) paths.add(c.sourceRef.path)
            return [...paths]
        } catch { return [] as string[] }
    }, [audioOnly, descriptorJson])
    const singleAudioPath = audioPaths.length === 1 ? audioPaths[0] : null
    const [, bumpPeaks] = useReducer((x: number) => x + 1, 0)
    useEffect(() => {
        if (!singleAudioPath) return
        return subscribeAudioPeaks(singleAudioPath, bumpPeaks)
    }, [singleAudioPath])
    const audioPeaks = singleAudioPath ? getCachedPeaks(singleAudioPath) : null

    // With the grid on, the PREVIEW session clears transparent
    // (__previewTransparent) on a COPY of the descriptor; the exporter's stays
    // untouched, so export stays opaque black.
    // A video with nothing to play yet names the node whose Render makes it
    // (#1060): no session, and the Monitor offers that Render. A still
    // (a Flipbook's selected frame) is for previews: the session never sees
    // it, so flipping frames does not rebuild playback.
    const { pending, playable } = useMemo(() => {
        if (!descriptorJson) return { pending: undefined, playable: undefined }
        try {
            const d = JSON.parse(descriptorJson) as VideoCompositionDesc
            const { pending: p, still, ...rest } = d
            const clips = (d.tracks ?? []).some(t => (t.clips ?? []).length > 0)
            if (p && !clips) return { pending: p, playable: undefined }
            return { pending: undefined, playable: still ? JSON.stringify(rest) : descriptorJson }
        } catch { return { pending: undefined, playable: descriptorJson } }
    }, [descriptorJson])
    const sessionDescriptor = useMemo(() => {
        if (!playable || !gridActive) return playable
        try { return JSON.stringify({ ...JSON.parse(playable), __previewTransparent: true }) } catch { return playable }
    }, [playable, gridActive])
    // Publish only real status changes, so timeline followers don't churn on
    // idle polls.
    const lastPublishedRef = useRef<{ time: number; playing: boolean } | null>(null)
    const session = useVideoPlaybackSession({
        descriptor: sessionDescriptor,
        volume: effectiveVolume,
        loop,
        board: { store: playbackStore, nodeId: node.id },
        onStatus: (st) => {
            const lp = lastPublishedRef.current
            if (!lp || lp.playing !== st.playing || Math.abs(lp.time - st.time) > 0.001) {
                lastPublishedRef.current = { time: st.time, playing: st.playing }
                playbackStore?.publishVideoTransport()
            }
        },
    })
    const { available, textureId: sessionTextureId, status } = session
    const [hovered, setHovered] = useState(false)

    // The engine names the filters whose frames come late, polled only while
    // playing a source with no fresh render. Seen once, the offer stays for
    // that source and render state, through a pause.
    const offerFor = renderSourceId !== undefined ? `${renderSourceId}|${renderSourceState}` : ""
    const lateExits = useLiveDegradedExits(!!status?.playing && offerFor !== "" && renderSourceState !== "fresh")
    const [lateFor, setLateFor] = useState("")
    useEffect(() => {
        if (renderSourceId !== undefined && lateExits.has(renderSourceId)) setLateFor(offerFor)
    }, [lateExits, renderSourceId, offerFor])
    const renderOffer = offerFor ? renderOfferLabel(renderSourceState, lateFor === offerFor) : null

    // An upstream Timeline drives (scrub -> seek/pause) and follows (playing ->
    // playhead) this monitor. `transport` is stable across session rebuilds.
    useEffect(() => {
        if (!playbackStore) return
        return playbackStore.registerVideoTransport(node.id, session.transport)
    }, [playbackStore, node.id, session.transport])

    // An upstream Timeline publishes the selected clip's transform context to
    // this slot. Absent = no overlay layer at all.
    const [gizmoCtx, setGizmoCtx] = useState<VideoGizmoContext | undefined>(undefined)
    useEffect(() => {
        if (!playbackStore) return
        const read = () => setGizmoCtx(playbackStore.getVideoGizmoContext(node.id))
        read()
        return playbackStore.subscribeVideoGizmo(read)
    }, [playbackStore, node.id])

    const minSize = useMemo(
        () => calculateNodeMinSize(node.type, node.params as Record<string, unknown> | undefined),
        [node.type, node.params],
    )

    // The shell drives the TITLE PILL only, capturing on the pill, so it never
    // fights the body's gesture for the pointer.
    const { dragHandlers, bodyStandsDown, nodeTestId } = useNodeShell({
        nodeId: node.id,
        isSelected,
        onSelect,
        onMove,
        onDragStart,
        onDragEnd,
        onClickEnd,
        onContextMenu,
        isDragging: isDraggingProp,
        captureTestId: `node-title-pill-${node.id}`,
    })

    const { isResizing, currentWidth: resizeWidth, currentHeight: resizeHeight, handlers: resizeHandlers } = useResize({
        initialX: node.x,
        initialY: node.y,
        initialWidth: nodeWidth,
        initialHeight: nodeHeight,
        getScale,
        minWidth: minSize.width,
        minHeight: minSize.height,
        onResize: (_x, _y, width, height) => onResize?.(node.id, width, height),
        onResizeEnd: (_x, _y, width, height) => onResizeEnd?.(node.id, width, height),
    })

    const effectiveWidth = isResizing ? resizeWidth : nodeWidth
    const effectiveHeight = isResizing ? resizeHeight : nodeHeight
    const hasVideo = !!descriptorJson && !!sessionTextureId
    // The board's one cell size as the Monitor resizes: the raster placed in
    // the body as contain does (fit, never up), so a small video keeps it too.
    const checkerConfig = useMemo(() => {
        if (!gridActive || rasterSize.width <= 0 || rasterSize.height <= 0 || effectiveWidth <= 0 || effectiveHeight <= 0) return null
        return { cellSize: containCheckerCellSize(rasterSize, { width: effectiveWidth, height: effectiveHeight }) }
    }, [gridActive, rasterSize, effectiveWidth, effectiveHeight])
    const transportVisible = isSelected || hovered

    // The body owns everything EXCEPT the selected clip's rect/handles (the
    // gizmo captures those). A CLICK picks: a clip-rect hit selects the clip,
    // a miss selects the Monitor. A DRAG moves the node WITHOUT selecting it,
    // so selection only changes on a click.
    //
    // Maps a body point through the letterbox to a raster FRACTION for the
    // upstream timeline's pick callback. True when a clip was hit.
    const runPick = (bodyX: number, bodyY: number): boolean => {
        const pick = playbackStore?.getVideoPick(node.id)
        if (!pick) return false
        const rw = rasterSize.width, rh = rasterSize.height
        if (rw <= 0 || rh <= 0) return false
        const vt = computeContainTransform(effectiveWidth, effectiveHeight, rw, rh)
        if (vt.scale <= 0) return false
        const fx = (bodyX - vt.offsetX) / (rw * vt.scale)
        const fy = (bodyY - vt.offsetY) / (rh * vt.scale)
        return pick(fx, fy, session.clock.current?.time ?? 0)
    }
    const bodyDownRef = useRef<{ x: number; y: number; mods: SelectModifiers }>({ x: 0, y: 0, mods: { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false } })
    const bodyGesture = useDrag({
        captureTestId: nodeTestId,
        onDragStart: (e) => {
            // Body LAYOUT coords, the space runPick maps; containerX/Y are
            // screen px.
            const p = localPointer(e)
            bodyDownRef.current = {
                x: p.x, y: p.y,
                mods: { metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey },
            }
            // No onSelect: a drag never changes selection.
            onDragStart?.(node.id)
        },
        onDrag: ({ dx, dy }, e) => { onMove(node.id, dx, dy, e.ctrlKey) },
        onDragEnd: (_e, { hasMoved }) => {
            onDragEnd?.(node.id)
            if (hasMoved) return
            // A miss selects the Monitor the standard way (modifiers kept). A
            // Ctrl/Cmd click toggles selection on every node body, so it never
            // picks.
            const { x, y, mods } = bodyDownRef.current
            if (mods.metaKey || mods.ctrlKey || !runPick(x, y)) onSelect(node.id, mods)
        },
    })

    return (
        <View
            style={{
                position: "absolute",
                left: node.x,
                top: node.y,
                width: effectiveWidth,
                height: effectiveHeight,
            }}
            sharedTransform={sharedTransform}
        >
            <View
                testID={nodeTestId}
                style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: effectiveWidth,
                    height: effectiveHeight,
                    backgroundColor: colors.background,
                    borderRadius: 0,
                    ...nodeBorderStyle(ng, colors, { selected: isSelected, hidden: isHidden }),
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    overflow: "hidden",
                }}
                onPointerEnter={() => { setHovered(true); onHover?.(node.id) }}
                onPointerLeave={() => { setHovered(false); onHoverEnd?.(node.id) }}
                onPointerDown={bodyStandsDown ? undefined : bodyGesture.handlers.onPointerDown}
                onPointerMove={bodyStandsDown ? undefined : bodyGesture.handlers.onPointerMove}
                onPointerUp={bodyStandsDown ? undefined : bodyGesture.handlers.onPointerUp}
                onLostPointerCapture={bodyStandsDown ? undefined : bodyGesture.handlers.onLostPointerCapture}
            >
                {/* The transparency checker under the video (#419 V2s, drawn by the
                    Image since #1274): the alpha-carrying session texture blends over
                    it, so transparent regions read as the grid, not opaque black. */}
                {hasVideo && !audioOnly && (
                    <Image
                        testID={`video-monitor-image-${node.id}`}
                        textureId={sessionTextureId}
                        transparencyChecker={checkerConfig ?? undefined}
                        resizeMode="contain"
                        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
                    />
                )}

                {/* Audio-only composition: a waveform + playhead (single source
                    with resolved peaks) or an audio icon fallback, instead of the
                    black video frame. Fills the same content rect. (#435) */}
                {audioOnly && (
                    <MonitorAudioBody
                        nodeId={node.id}
                        peaks={singleAudioPath ? audioPeaks : null}
                        clock={session.clock}
                    />
                )}

                {/* Gizmo overlay: captures ONLY the selected clip's rect + handles
                    (transform). A press anywhere else bubbles to the body gesture,
                    which drags the node or (on a click) routes the pick. #419 V1h.
                    A click on the selected rect where another clip is on top
                    runs the same pick through onPick (#419 V2y). */}
                {hasVideo && !audioOnly && gizmoCtx && (
                    <LiveMonitorGizmo
                        ctx={gizmoCtx}
                        clock={session.clock}
                        bodyWidth={effectiveWidth}
                        bodyHeight={effectiveHeight}
                        nodeId={node.id}
                        onPick={(x, y) => { runPick(x, y) }}
                    />
                )}

                {hasVideo && !audioOnly && <FrameFailureNote nodeId={node.id} failure={session.frameFailure} />}

                {!hasVideo && !audioOnly && (
                    <View style={{
                        position: "absolute",
                        top: 0, left: 0, right: 0, bottom: 0,
                        alignItems: "center",
                        justifyContent: "center",
                    }}>
                        <Text testID={`video-monitor-empty-${node.id}`} style={{ fontSize: 11, color: colors.textSecondary }}>
                            {available
                                ? (pending || videoSourceId ? "No video yet." : "Connect a video")
                                : "Video support on Windows: in progress"}
                        </Text>
                    </View>
                )}

                {pending && (
                    <View
                        style={{ position: "absolute", top: sp.sm, right: sp.sm }}
                        // The body's press would select and drag the node.
                        onPointerDown={(e) => e.stopPropagation()}
                    >
                        <Tooltip id="render.monitor" testID={`video-monitor-render-tip-${node.id}`}>
                            <Button
                                testID={`video-monitor-render-${node.id}`}
                                label="Render"
                                intent="primary"
                                size="sm"
                                onPress={() => onButtonPress?.(pending.nodeId, pending.nodeType, "renderButton")}
                            />
                        </Tooltip>
                    </View>
                )}

                {!pending && renderOffer && renderSourceId !== undefined && (
                    <View
                        style={{ position: "absolute", top: sp.sm, right: sp.sm }}
                        // The body's press would select and drag the node.
                        onPointerDown={(e) => e.stopPropagation()}
                    >
                        <Tooltip id="render.monitor" testID={`video-monitor-render-tip-${node.id}`}>
                            <Button
                                testID={`video-monitor-render-${node.id}`}
                                label={renderOffer}
                                intent="primary"
                                size="sm"
                                onPress={() => onButtonPress?.(renderSourceId, renderSourceType ?? "", RENDER_VIDEO_BUTTON)}
                            />
                        </Tooltip>
                    </View>
                )}

                <View
                    testID={`video-transport-${node.id}`}
                    style={{
                        position: "absolute",
                        left: 10,
                        right: 10,
                        bottom: 10,
                        height: 30,
                        borderRadius: 15,
                        flexDirection: "row",
                        alignItems: "center",
                        paddingLeft: 10,
                        paddingRight: 12,
                        gap: 8,
                        // eslint-disable-next-line magerie/no-raw-hex-colors -- transport bar floats over arbitrary video, stays dark regardless of theme
                        backgroundColor: "rgba(20, 20, 24, 0.62)",
                        backdropBlur: 12,
                        opacity: transportVisible ? 1 : 0,
                        pointerEvents: transportVisible ? "auto" : "none",
                        transition: `opacity ${TRANSPORT_FADE_MS}ms`,
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                >
                    <Pressable
                        testID={`video-play-${node.id}`}
                        onPress={session.togglePlay}
                        disabled={!hasVideo}
                        style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center" }}
                    >
                        <Icon
                            name={status?.playing ? "ui-pause" : "ui-play"}
                            size={14}
                            color={hasVideo ? "#ffffff" : "rgba(255, 255, 255, 0.4)"}
                        />
                    </Pressable>
                    {/* Loop: accent tint when on, like the grid toggle. */}
                    <Tooltip description="Loop" testID={`video-monitor-loop-tip-${node.id}`}>
                        <Pressable
                            testID={`video-monitor-loop-${node.id}`}
                            onPress={() => onParamChange?.(node.id, "loop", !loop, "commit")}
                            style={{ width: 18, height: 18, alignItems: "center", justifyContent: "center" }}
                        >
                            <Icon name="ui-repeat" size={13} color={loop ? colors.accent : "#ffffff"} />
                        </Pressable>
                    </Tooltip>
                    <SessionTimeScrub
                        clock={session.clock}
                        timeTestID={`video-time-${node.id}`}
                        sliderHeight={16}
                        disabled={!hasVideo}
                        fillColor={colors.accent}
                        onScrub={session.scrub}
                        onScrubEnd={session.endScrub}
                    />
                    {/* Transparency grid toggle (#419 V2s): only surfaced when the
                        comp carries an alpha clip; accent tint when on. */}
                    {hasAlphaClip && (
                        <Tooltip description="Transparency grid" testID={`video-monitor-grid-tip-${node.id}`}>
                            <Pressable
                                testID={`video-monitor-grid-${node.id}`}
                                onPress={() => onParamChange?.(node.id, "transparencyGrid", !transparencyGrid, "commit")}
                                style={{ width: 18, height: 18, alignItems: "center", justifyContent: "center" }}
                            >
                                <Icon name="ui-grid" size={13} color={transparencyGrid ? colors.accent : "#ffffff"} />
                            </Pressable>
                        </Tooltip>
                    )}
                    {/* Volume (#415 A3): speaker toggles mute, slider sets 0..100%.
                        Playback-only; applied via setSessionVolume. */}
                    <Pressable
                        testID={`video-monitor-mute-${node.id}`}
                        onPress={() => onParamChange?.(node.id, "muted", !muted, "commit")}
                        style={{ width: 18, height: 18, alignItems: "center", justifyContent: "center" }}
                    >
                        <Icon name="ui-audio" size={13} color={muted ? "rgba(255, 255, 255, 0.35)" : "#ffffff"} />
                    </Pressable>
                    <View testID={`video-monitor-volume-${node.id}`} style={{ width: 52 }}>
                        <Slider
                            testID={`video-monitor-volume-slider-${node.id}`}
                            value={volumeDisplay}
                            min={0}
                            max={1}
                            step={0.01}
                            height={16}
                            formatValue={() => ""}
                            fillColor={colors.accent}   // see the scrub slider above
                            onChange={(v) => { if (typeof v === "number") { setVolumeDrag(v); onParamChange?.(node.id, "volume", v, "live") } }}
                            onChangeEnd={(v) => { if (typeof v === "number") { onParamChange?.(node.id, "volume", v, "commit"); setVolumeDrag(null) } }}
                        />
                    </View>
                </View>
                <StaleDot testID={`node-stale-dot-${node.id}`} />
                <View style={{ position: "absolute", left: -9999, top: -9999, pointerEvents: "none" }}>
                    <Text testID={`video-monitor-debug-renders-${node.id}`}>{String(bodyRendersRef.current)}</Text>
                </View>
            </View>

            {isSelected && onResize && (
                <View
                    testID={`resize-handle-${node.id}`}
                    style={{
                        position: "absolute",
                        right: 0,
                        bottom: 0,
                        width: RESIZE_HANDLE_SIZE,
                        height: RESIZE_HANDLE_SIZE,
                        backgroundColor: colors.nodeSelected,
                    }}
                    onPointerDown={resizeHandlers.onPointerDown}
                    onPointerMove={resizeHandlers.onPointerMove}
                    onPointerUp={resizeHandlers.onPointerUp}
                    onLostPointerCapture={resizeHandlers.onLostPointerCapture}
                />
            )}

            <View style={{
                position: "absolute",
                left: 0,
                top: effectiveHeight,
                width: effectiveWidth,
                pointerEvents: "box-none",
            }}>
                <NodeTitlePill
                    nodeId={node.id}
                    nodeType={node.type}
                    label={node.label}
                    dragHandlers={dragHandlers}
                    onRename={onRename}
                    editTrigger={renameTrigger}
                    onContextMenu={onContextMenu ? (pos) => onContextMenu(node.id, pos) : undefined}
                />
            </View>
        </View>
    )
})

export function VideoMonitorBody({ node, facts, ctx, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    return (
        <VideoMonitorNode
            node={node}
            getScale={ctx.getScale}
            onParamChange={ctx.onParamChange}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            playbackStore={ctx.playbackStore}
            videoSourceId={facts.videoSourceId}
            renderSourceId={facts.renderSourceId}
            renderSourceType={facts.renderSourceType}
            renderSourceState={facts.renderSourceState}
            onButtonPress={ctx.onButtonPress}
            chrome={chrome}
            sharedTransform={sharedTransform}
            renameTrigger={renameTrigger}
        />
    )
}
