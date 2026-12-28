// fps is DERIVED from history size and target duration (duration first).
// Render emits nodeButtonPress; the App's useTimelapseBake walks the source
// canvas's paint history read-only.

import React, { memo, useEffect, useMemo, useState } from "react"
import { View, Text, Image, Icon, Pressable, NodeSliderRow } from "../../components"
import { useColors, useNodeGraph, useTypography, useSizing, useEffects } from "../../theme"
import { nodeBorderStyle } from "../nodeBorder"
import { Tooltip } from "../../tooltip"
import { useNodeShell, useBakedPoster, useAnyPaintSignal } from "../hooks"
import type { NodePaintSignal } from "../hooks"
import { useVideoPlaybackSession } from "./useVideoPlaybackSession"
import { FrameFailureNote } from "./FrameFailureNote"
import { NodeTitlePill } from "../Node"
import { NodePreview } from "../controls"
import { getPaintSession, getPendingTimelapseInfo, isPendingTimelapseInfoLoading, isTimelapseResuming, subscribePendingTimelapseInfo } from "../../canvas"
import { planTimelapseFrameCount, planAsDrawnDurationSec, hasTimelapseTiming, timelapseSource, TIMELAPSE_FPS } from "../../video"
import { useNodeVideoOutput } from "../../pipeline"
import type { VideoTimelapseParams, TimelapsePacing } from "../../video"
import type { PlaybackStore } from "../../pipeline"
import type { SharedTransform } from "../../styles"
import { NODE_WIDTH, NODE_HEIGHT, type GraphNode, type NodeChromeHandlers } from "../types"
import { StaleDot } from "../NodeBadges"
import type { ChangePhase } from "../../utils"
import type { NodeBodyProps } from "../graphNodeSlotCtx"

// Typing past the slider goes to 4 hours: a whole long session.
const DURATION_MIN = 1, DURATION_SLIDER_MAX = 120, DURATION_ENTRY_MAX = 4 * 3600
// As-drawn pause clamp; typing allows 10 minutes to keep breaks.
const GAP_MIN = 1, GAP_SLIDER_MAX = 30, GAP_ENTRY_MAX = 600

// A segmented toggle: world-space bodies must not render inline dropdowns.
const PACING_OPTIONS: ReadonlyArray<{ value: TimelapsePacing; label: string }> = [
    { value: "fit", label: "Fit duration" },
    { value: "asDrawn", label: "As drawn" },
]

const PacingToggle = memo(function PacingToggle({
    nodeId, pacing, onSetPacing,
}: { nodeId: string; pacing: TimelapsePacing; onSetPacing: (p: TimelapsePacing) => void }) {
    const colors = useColors()
    const typo = useTypography()
    const sz = useSizing()
    const fx = useEffects()
    return (
        <View
            testID={`timelapse-pacing-toggle-${nodeId}`}
            style={{
                flexDirection: "row", alignSelf: "center", height: 24,
                borderRadius: sz.radiusFull, backgroundColor: colors.background,
                padding: 2, gap: 2,
            }}
        >
            {PACING_OPTIONS.map(opt => {
                const isActive = opt.value === pacing
                return (
                    <Pressable
                        key={opt.value}
                        testID={`timelapse-pacing-${opt.value}-${nodeId}`}
                        onPress={() => onSetPacing(opt.value)}
                        style={({ hovered }) => ({
                            height: 20, paddingHorizontal: 10, borderRadius: sz.radiusFull,
                            justifyContent: "center" as const,
                            backgroundColor: isActive
                                ? colors.accentFill
                                : hovered ? colors.backgroundTertiary : undefined,
                        })}
                    >
                        <Text style={{
                            // eslint-disable-next-line magerie/no-raw-hex-colors -- content on an accent fill is white (ui-guidelines "Accent: identity vs fill")
                            color: isActive ? "#ffffff" : colors.textSecondary,
                            fontSize: typo.fontSizeXs,
                            ...(isActive ? fx.onAccentTextShadow : null),
                        }}>
                            {opt.label}
                        </Text>
                    </Pressable>
                )
            })}
        </View>
    )
})

/** "45s" / "2m 30s" / "1h 05m". Rounds FIRST: rounding the remainder
 *  carries ("2m 60s" for 179.97s). */
function formatDuration(v: number): string {
    const total = Math.round(v)
    if (total < 120) return `${total}s`
    if (total < 3600) {
        const m = Math.floor(total / 60), s = total % 60
        return s > 0 ? `${m}m ${s}s` : `${m}m`
    }
    const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60)
    return m > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${h}h`
}

export interface VideoTimelapseNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    chrome: NodeChromeHandlers
    onButtonPress?: (nodeId: string, nodeType: string, buttonKey: string) => void
    onParamChange?: (nodeId: string, paramId: string, value: unknown, phase?: ChangePhase) => void
    playbackStore?: PlaybackStore
    /** Undefined: unconnected. */
    upstreamImageId?: string
    /** History lives on the SOURCE node's session. */
    upstreamInstanceOf?: string
    sharedTransform?: SharedTransform
    renameTrigger?: number
    /** Any paint commit re-renders this node: it reads its source's history. */
    paintSignal?: NodePaintSignal
}

export const VideoTimelapseNode = memo(function VideoTimelapseNode({
    node, getScale, isSelected, isDragging: isDraggingProp, isHidden,
    chrome,
    onButtonPress, onParamChange, playbackStore,
    upstreamImageId, upstreamInstanceOf, sharedTransform, renameTrigger, paintSignal,
}: VideoTimelapseNodeProps) {
    // Here, not in the slot: the slot's render stops at this memo (#845).
    useAnyPaintSignal(paintSignal, true)
    const {
        onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onHover, onHoverEnd,
        onRename,
    } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    const params = (node.params ?? {}) as unknown as VideoTimelapseParams
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT
    // 180 = all but the preview: paddings 12+14, two 8px gaps, the 103px
    // controls stack (timelapse-node-layout.test.tsx), the 32px button and
    // 3px for DirectWrite. Keep it in step with the definition height.
    const previewSize = Math.max(40, Math.min(nodeWidth - 24, nodeHeight - 180))

    const targetDurationSec = params.targetDurationSec ?? 30
    const holdLastSec = params.holdLastSec ?? 2
    const pacingParam: TimelapsePacing = params.pacing === "asDrawn" ? "asDrawn" : "fit"
    const maxGapSec = Math.max(0.1, params.maxGapSec ?? 3)
    const baked = !!params.assetRef && params.width > 0 && params.height > 0

    // The SOURCE canvas's history, as the bake driver selects and hashes it:
    // the session recording log, else the capped undo stack.
    const sessionNodeId = upstreamInstanceOf || upstreamImageId
    const session = sessionNodeId ? getPaintSession(sessionNodeId) : undefined
    // No session yet, or its recording still on its way into it: the parked
    // recording's manifest, unloaded, stands for it.
    const recording = session && !isTimelapseResuming(sessionNodeId!) ? session : undefined
    const parked = !recording && sessionNodeId ? getPendingTimelapseInfo(sessionNodeId) : undefined
    // Its shape is read off the main thread: until it lands the history is
    // not known, which is neither none nor stale.
    const parkedLoading = !recording && !!sessionNodeId && isPendingTimelapseInfoLoading(sessionNodeId)
    const [, setInfoLanded] = useState(0)
    useEffect(() => subscribePendingTimelapseInfo(() => setInfoLanded(n => n + 1)), [])
    const historySize = session?.historySize() ?? 0
    const historyCursor = session?.historyCursor() ?? 0
    // Never the flushing count: this renders per paint commit, and a flush
    // encodes the patch on that frame (up to 370 ms at 4096^2).
    const recFrames = recording?.timelapseQueuedFrameCount() ?? parked?.frames ?? 0
    // A STALE log (paused, then changed) bakes whole and jump-cuts to the
    // canvas, as the bake driver does.
    const recStale = recording?.timelapseIsStale() ?? parked?.stale ?? false
    const { useRecording, bridge, lastState, key: historyHash } = timelapseSource({
        recFrames, recBytes: recording?.timelapseByteSize() ?? parked?.byteSize ?? 0, recStale,
        historySize, historyCursor, historyTopSerial: session?.historyTopSerial() ?? 0,
    })

    // O(1): duration * fps (the hold is carved out), no array per drag.
    const planFrames = lastState > 0 ? planTimelapseFrameCount(targetDurationSec) : 0

    // As the bake driver: "asDrawn" without a log or timing data renders as
    // "fit". The times cross the binding O(events): once per log change.
    const eventTimes = useMemo(
        () => {
            const times = pacingParam !== "asDrawn" || !useRecording ? []
                : recording ? recording.timelapseQueuedEventTimesMs() : [...(parked?.timesMs ?? [])]
            if (bridge && times.length > 0) times.push(times[times.length - 1] + Math.round(maxGapSec * 1000))
            return times
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [pacingParam, useRecording, historyHash, sessionNodeId, bridge, maxGapSec],
    )
    const timing = hasTimelapseTiming(eventTimes)
    const effectivePacing: TimelapsePacing =
        pacingParam === "asDrawn" && useRecording && timing ? "asDrawn" : "fit"
    const asDrawnDurationSec = effectivePacing === "asDrawn"
        ? planAsDrawnDurationSec(eventTimes, maxGapSec, holdLastSec) : 0

    // Stale: the history moved, the input points elsewhere, or the pacing
    // MODE changed. Duration and trim edits do not: the asset still plays
    // at ITS settings.
    const stale = baked && !parkedLoading && (
        historyHash !== (params.bakeHistoryHash ?? "")
        || (upstreamImageId ?? "") !== (params.bakeUpstreamId ?? "")
        || effectivePacing !== (params.bakePacing ?? "fit")
    )

    // Lazy session, as VideoRenderNode: only while playing, so Play starts at
    // 0 and Stop shows the poster.
    const descriptorJson = useNodeVideoOutput(playbackStore, node.id)
    const [playing, setPlaying] = useState(false)
    const [previewHovered, setPreviewHovered] = useState(false)
    const playback = useVideoPlaybackSession({ descriptor: playing ? descriptorJson : undefined, loop: true, autoplay: true, board: { store: playbackStore, nodeId: node.id } })
    const canPlay = baked && playback.available && !!descriptorJson
    useEffect(() => { if (playing && !descriptorJson) setPlaying(false) }, [playing, descriptorJson])

    // The LAST frame: the finished piece is the payoff.
    const posterTextureId = useBakedPoster({
        assetRef: params.assetRef, enabled: baked && playback.available,
        posterTime: Math.max(0, (params.bakeDurationSec || 1) - 0.05),
        nodeLongEdge: Math.max(nodeWidth, nodeHeight), sourceLongEdge: Math.max(params.width, params.height),
    })
    const showPoster = baked && !stale && !!posterTextureId

    const togglePlay = () => {
        if (playing) setPlaying(false)
        else if (canPlay) setPlaying(true)
    }

    const { dragHandlers, bodyHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id, isSelected, onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu,
        isDragging: isDraggingProp,
    })
    const onRenderPress = () => onButtonPress?.(node.id, "videoTimelapse", "renderButton")
    const setDuration = (v: number, phase?: ChangePhase) =>
        onParamChange?.(node.id, "targetDurationSec", Math.max(DURATION_MIN, Math.min(DURATION_ENTRY_MAX, v)), phase)
    const setMaxGap = (v: number, phase?: ChangePhase) =>
        onParamChange?.(node.id, "maxGapSec", Math.max(GAP_MIN, Math.min(GAP_ENTRY_MAX, v)), phase)
    const setPacing = (p: TimelapsePacing) => onParamChange?.(node.id, "pacing", p)

    return (
        <View
            style={{ position: "absolute", left: node.x, top: node.y, width: nodeWidth, height: nodeHeight }}
            sharedTransform={sharedTransform}
        >
            <View
                testID={nodeTestId}
                style={{
                    position: "absolute", top: 0, left: 0, width: nodeWidth, height: nodeHeight,
                    backgroundColor: colors.nodeBackground,
                    ...nodeBorderStyle(ng, colors, { selected: isSelected, hidden: isHidden }),
                    borderRadius: ng.nodeBorderRadius,
                    borderStyle: isHidden && !isSelected ? "dashed" : undefined,
                    boxShadow: `inset 0 1px 2 ${colors.nodeTopHighlight}`,
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    overflow: "hidden",
                    flexDirection: "column", paddingHorizontal: 12, paddingTop: 12, paddingBottom: 14, gap: 8,
                }}
                onPointerEnter={() => onHover?.(node.id)}
                onPointerLeave={() => onHoverEnd?.(node.id)}
                onPointerDown={bodyHandlers.onPointerDown}
                onPointerMove={bodyHandlers.onPointerMove}
                onPointerUp={bodyHandlers.onPointerUp}
            >
                {/* Session > baked poster > live source > empty. */}
                <View
                    style={{ alignSelf: "center" }}
                    onPointerEnter={() => setPreviewHovered(true)}
                    onPointerLeave={() => setPreviewHovered(false)}
                >
                    {playing && playback.textureId ? (
                        <View style={{ width: previewSize, height: previewSize, borderRadius: 6, overflow: "hidden", backgroundColor: colors.imageNodeBackground }}>
                            <Image testID={`timelapse-play-image-${node.id}`} textureId={playback.textureId} resizeMode="contain" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
                            <FrameFailureNote nodeId={node.id} failure={playback.frameFailure} />
                        </View>
                    ) : showPoster ? (
                        <View style={{ width: previewSize, height: previewSize, borderRadius: 6, overflow: "hidden", backgroundColor: colors.imageNodeBackground }}>
                            <Image testID={`timelapse-poster-image-${node.id}`} textureId={posterTextureId} resizeMode="contain" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
                        </View>
                    ) : upstreamImageId ? (
                        <NodePreview nodeId={upstreamImageId} instanceKey={`${node.id}-tlinput`} playbackStore={playbackStore} size={previewSize} borderRadius={6} />
                    ) : (
                        <View
                            testID={`timelapse-empty-${node.id}`}
                            style={{ width: previewSize, height: previewSize, borderRadius: 6, backgroundColor: colors.imageNodeBackground, alignItems: "center", justifyContent: "center" }}
                        >
                            <Text style={{ fontSize: typo.fontSizeXs, color: colors.imageNodeText }} numberOfLines={1}>Connect an Image node</Text>
                        </View>
                    )}
                    {baked && !playing && (
                        <View
                            // eslint-disable-next-line magerie/no-raw-hex-colors -- duration pill over arbitrary video frames, theme-independent
                            style={{ position: "absolute", left: 4, bottom: 4, height: 16, paddingHorizontal: 6, borderRadius: 8, backgroundColor: "rgba(0, 0, 0, 0.6)", alignItems: "center", justifyContent: "center" }}
                        >
                            {/* eslint-disable-next-line magerie/no-raw-hex-colors -- duration text over the poster pill, theme-independent */}
                            <Text testID={`timelapse-duration-${node.id}`} style={{ fontSize: typo.fontSizeXs, color: "#ffffff", fontWeight: "semibold" }}>{`${(params.bakeDurationSec || 0).toFixed(1)}s`}</Text>
                        </View>
                    )}
                    {/* SMALL, so the rest of the preview still drags the node. */}
                    {canPlay && previewHovered && (
                        <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", pointerEvents: "box-none" }}>
                            <Pressable
                                testID={`timelapse-play-${node.id}`}
                                onPress={togglePlay}
                                onPointerDown={(e) => e.stopPropagation()}
                                style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}
                            >
                                {/* eslint-disable-next-line magerie/no-raw-hex-colors -- bare play/stop icon + black legibility shadow over arbitrary video */}
                                <Icon name={playing ? "ui-stop" : "ui-play"} size={30} color="#ffffff" shadow={{ offsetX: 0, offsetY: 1, color: "rgba(0, 0, 0, 0.9)" }} />
                            </Pressable>
                        </View>
                    )}
                </View>

                {/* The slider row SWAPS with the pacing (constant geometry):
                    Fit picks a duration, As drawn tunes the pause trim. */}
                <View style={{ gap: 6 }} onPointerDown={(e) => e.stopPropagation()}>
                    <PacingToggle nodeId={node.id} pacing={pacingParam} onSetPacing={setPacing} />
                    {pacingParam === "fit" ? (
                        <NodeSliderRow
                            label="Duration"
                            value={targetDurationSec}
                            min={DURATION_MIN}
                            max={DURATION_SLIDER_MAX}
                            step={1}
                            allowUnbounded="above"
                            formatValue={(v) => formatDuration(v)}
                            valueTestID={`timelapse-duration-value-${node.id}`}
                            trackTestID={`timelapse-duration-track-${node.id}`}
                            onChange={setDuration}
                        />
                    ) : (
                        <NodeSliderRow
                            label="Trim pauses"
                            value={maxGapSec}
                            min={GAP_MIN}
                            max={GAP_SLIDER_MAX}
                            step={1}
                            allowUnbounded="above"
                            formatValue={(v) => `${Math.round(v)}s`}
                            valueTestID={`timelapse-gap-value-${node.id}`}
                            trackTestID={`timelapse-gap-track-${node.id}`}
                            onChange={setMaxGap}
                        />
                    )}
                    <Text testID={`timelapse-frames-${node.id}`} style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary, textAlign: "center" }}>
                        {effectivePacing === "asDrawn"
                            ? `${formatDuration(asDrawnDurationSec)} video, as drawn @ ${TIMELAPSE_FPS} fps`
                            : lastState > 0
                                ? `${formatDuration(planFrames / TIMELAPSE_FPS)} video, ${planFrames} frames @ ${TIMELAPSE_FPS} fps`
                                : parkedLoading ? " " : "No paint history yet"}
                    </Text>
                    {/* Says what the bake gets (whole session, or the last N
                        strokes) and when As drawn cannot be honoured. */}
                    <Text testID={`timelapse-coverage-${node.id}`} style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary, textAlign: "center" }}>
                        {pacingParam === "asDrawn" && effectivePacing === "fit" && lastState > 0
                            ? "No recorded timing. Renders as Fit duration"
                            : useRecording
                                ? bridge
                                    ? `Recording paused: ${recFrames - 1} steps, then a jump to the canvas`
                                    : `Covers the whole session (${recFrames - 1} steps)`
                                // To the cursor, as the bake plays it (#845).
                                : lastState > 0 ? `Covers last ${lastState} strokes` : " "}
                    </Text>
                </View>

                <Tooltip id="render.timelapse" testID={`timelapse-render-button-tip-${node.id}`} style={{ alignSelf: "stretch" }}>
                    <Pressable
                        testID={`timelapse-render-button-${node.id}`}
                        onPress={onRenderPress}
                        onPointerDown={(e) => e.stopPropagation()}
                        style={({ hovered, pressed }) => ({
                            height: 32, alignSelf: "stretch", alignItems: "center", justifyContent: "center",
                            borderRadius: 6,
                            backgroundColor: pressed ? colors.accentFillPressed : hovered ? colors.accentFillHover : colors.accentFill,
                        })}
                    >
                        <Text style={{ fontSize: typo.fontSizeSm, color: colors.text, fontWeight: "semibold" }}>Render</Text>
                    </Pressable>
                </Tooltip>

                <StaleDot testID={`timelapse-stale-dot-${node.id}`} clearedBy={stale ? "render" : undefined} />
            </View>

            <View style={{ position: "absolute", left: 0, top: nodeHeight, width: nodeWidth, pointerEvents: "box-none" }}>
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

export function VideoTimelapseBody({ node, ctx, connections, nodeMap, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    const upstream = connections.find(c => c.toNodeId === node.id && c.toPortId.includes("in-image"))?.fromNodeId
    const upstreamNode = upstream ? nodeMap.get(upstream) : undefined
    return (
        <VideoTimelapseNode
            node={node}
            getScale={ctx.getScale}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            playbackStore={ctx.playbackStore}
            upstreamImageId={upstreamNode?.type === "image" ? upstream : undefined}
            upstreamInstanceOf={upstreamNode?.type === "image" ? upstreamNode.instanceOf : undefined}
            chrome={chrome}
            onButtonPress={ctx.onButtonPress}
            onParamChange={ctx.onParamChange}
            sharedTransform={sharedTransform}
            renameTrigger={renameTrigger}
            paintSignal={ctx.paintSignal}
        />
    )
}
