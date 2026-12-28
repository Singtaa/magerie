// Video Render body: preview strip, Duration slider, FPS chips, a live "N
// frames" cost hint and the Render button, with a tooltip saying what it does.
// Baked, a poster shows, and a stale dot when duration/fps diverge from the
// bake. Editing them never clears the baked asset: the executor reads the
// BAKED values. The button emits nodeButtonPress; the App's useVideoRender
// runs the bake.

import React, { memo, useEffect, useMemo, useState } from "react"
import { View, Text, Image, Icon, Pressable, NodeSliderRow } from "../../components"
import { useColors, useNodeGraph, useTypography, useSpacing } from "../../theme"
import { nodeBorderStyle } from "../nodeBorder"
import { Tooltip } from "../../tooltip"
import { useNodeShell, useBakedPoster } from "../hooks"
import { useVideoPlaybackSession } from "./useVideoPlaybackSession"
import { FrameFailureNote } from "./FrameFailureNote"
import { NodeTitlePill } from "../Node"
import { NodePreview } from "../controls"
import { calculateNodeMinSize } from "../nodeFactory"
import { containCheckerCellSize } from "../nodePreviewLayout"
import { useNodeVideoOutput } from "../../pipeline"
import type { VideoRenderParams } from "../../video"
import type { PlaybackStore } from "../../pipeline"
import type { SharedTransform } from "../../styles"
import { NODE_WIDTH, NODE_HEIGHT, type GraphNode, type NodeChromeHandlers } from "../types"
import { StaleDot } from "../NodeBadges"
import type { ChangePhase } from "../../utils"
import { computeUpstreamGraphHash } from "../../video"
import { bakeFeedNaturalSec } from "../videoNodeShared"
import { pipelineConnections } from "../../graph-model"
import type { NodeBodyProps } from "../graphNodeSlotCtx"
import { signingPortId } from "../../nodes"

const FPS_OPTIONS = [24, 25, 30, 60]
const DURATION_MIN = 0.5, DURATION_SLIDER_MAX = 30, DURATION_ENTRY_MAX = 300

export interface VideoRenderNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    chrome: NodeChromeHandlers
    onButtonPress?: (nodeId: string, nodeType: string, buttonKey: string) => void
    onParamChange?: (nodeId: string, paramId: string, value: unknown, phase?: ChangePhase) => void
    /** For the live preview of the upstream image feed (what will be baked). */
    playbackStore?: PlaybackStore
    /** Node id feeding the in-image port (the preview source); undefined = unconnected. */
    upstreamImageId?: string
    /** Live hash of the transitive upstream feed; differing from the baked
     *  hash means stale. */
    currentGraphHash?: string
    /** The length the feed has by itself (`bakeFeedNaturalSec`); when it
     *  differs from durationSec, a chip offers to adopt it. */
    naturalDurationSec?: number | null
    sharedTransform?: SharedTransform
    renameTrigger?: number
}

export const VideoRenderNode = memo(function VideoRenderNode({
    node, getScale, isSelected, isDragging: isDraggingProp, isHidden,
    chrome,
    onButtonPress, onParamChange, playbackStore, upstreamImageId, currentGraphHash, naturalDurationSec, sharedTransform, renameTrigger,
}: VideoRenderNodeProps) {
    const {
        onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd,
        onHover, onHoverEnd, onRename,
    } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    const sp = useSpacing()
    const params = (node.params ?? {}) as unknown as VideoRenderParams
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT
    // Square, content-width, capped so controls + button keep a >=12px bottom
    // gap. 162 = paddings 12+14, two 8px gaps, the measured 85px controls, the
    // 32px button and 3px Windows text slack (pinned by
    // timelapse-node-layout.test.tsx). Declared here so previewCheckerConfig
    // sizes cells in preview pixels.
    const previewSize = Math.max(40, Math.min(nodeWidth - 24, nodeHeight - 162))

    const durationSec = params.durationSec ?? 3
    const fps = params.fps ?? 30
    const baked = !!params.assetRef && params.width > 0 && params.height > 0
    // Stale: settings or upstream content diverged from the bake.
    const stale = baked && (
        durationSec !== (params.bakeDurationSec || 0)
        || fps !== (params.bakeFps || 0)
        || (upstreamImageId ?? "") !== (params.bakeUpstreamId ?? "")
        || (currentGraphHash ?? "") !== (params.bakeGraphHash ?? "")
    )
    const frames = Math.max(1, Math.round(durationSec * fps))

    // In-place playback of the bake, the session hook's lazy mode: a session
    // only while playing (Play starts from 0, Stop shows the poster). Looping is
    // NATIVE: a JS end-rewind raced the coalesced seek.
    const descriptorJson = useNodeVideoOutput(playbackStore, node.id)
    const [playing, setPlaying] = useState(false)
    // Play/Pause shows only while the pointer is over the PREVIEW.
    const [previewHovered, setPreviewHovered] = useState(false)
    // A bake WITH alpha (luma-matte companion) previews over a checkerboard: its
    // session clears transparent (__previewTransparent) on a modified copy, so
    // monitors / export stay opaque black.
    const bakedWithAlpha = !!params.bakeMatteRef
    const previewDescriptor = useMemo(() => {
        if (!descriptorJson || !bakedWithAlpha) return descriptorJson
        try { return JSON.stringify({ ...JSON.parse(descriptorJson), __previewTransparent: true }) } catch { return descriptorJson }
    }, [descriptorJson, bakedWithAlpha])
    const session = useVideoPlaybackSession({ descriptor: playing ? previewDescriptor : undefined, loop: true, autoplay: true, board: { store: playbackStore, nodeId: node.id } })
    const canPlay = baked && session.available && !!descriptorJson
    // A vanished descriptor (the bake was cleared) ends playback.
    useEffect(() => { if (playing && !descriptorJson) setPlaying(false) }, [playing, descriptorJson])
    const previewCheckerConfig = useMemo(() => {
        if (!bakedWithAlpha || !session.textureId || typeof magerie === "undefined" || !magerie.gpu?.getTextureSize) return null
        const s = magerie.gpu.getTextureSize(session.textureId)
        if (!s) return null
        // The board's one cell size (raster-relative cells shrink to ~6px in a
        // small preview and noise alpha hides them), for the bake as contain
        // places it in the square preview: fit, never up.
        return { cellSize: containCheckerCellSize(s, { width: previewSize, height: previewSize }) }
    }, [bakedWithAlpha, session.textureId, previewSize])

    // Poster of the baked asset.
    const bakedDur = params.bakeDurationSec || params.durationSec
    const posterTextureId = useBakedPoster({
        assetRef: params.assetRef, enabled: baked && session.available,
        posterTime: bakedDur > 0 ? bakedDur * 0.25 : 0,
        nodeLongEdge: Math.max(nodeWidth, nodeHeight), sourceLongEdge: Math.max(params.width, params.height),
    })
    // Truthful preview: baked + fresh shows the POSTER (the baked reality); the
    // live upstream feed shows only when un-baked or stale (it is what WILL bake).
    const showPoster = baked && !stale && !!posterTextureId
    // Play/STOP (not pause): with looping, a resume-mid-frame is pointless.
    const togglePlay = () => {
        if (playing) setPlaying(false)
        else if (canPlay) setPlaying(true)
    }

    const minSize = useMemo(
        () => calculateNodeMinSize(node.type, node.params as Record<string, unknown> | undefined),
        [node.type, node.params],
    )
    const { isDragging, dragHandlers, bodyHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id, isSelected, onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu,
        isDragging: isDraggingProp,
    })
    void isDragging
    void minSize
    // FIXED size (not userSized): the body is a fixed stack, nothing scales.
    const effectiveWidth = nodeWidth
    const effectiveHeight = nodeHeight
    const onRenderPress = () => onButtonPress?.(node.id, "videoRender", "renderButton")
    const setDuration = (v: number, phase?: ChangePhase) =>
        onParamChange?.(node.id, "durationSec", Math.max(DURATION_MIN, Math.min(DURATION_ENTRY_MAX, v)), phase)
    const setFps = (v: number) => onParamChange?.(node.id, "fps", v, "commit")

    return (
        <View
            style={{ position: "absolute", left: node.x, top: node.y, width: effectiveWidth, height: effectiveHeight }}
            sharedTransform={sharedTransform}
        >
            <View
                testID={nodeTestId}
                style={{
                    // Standard node chrome, as Time / Noise.
                    position: "absolute", top: 0, left: 0, width: effectiveWidth, height: effectiveHeight,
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
                {/* Square preview. While playing, the baked video's session texture
                    binds here in place of the live upstream feed (#419 V2f); else the
                    live NodePreview of the upstream image (what will be baked), or the
                    standard empty treatment. Baked -> a duration chip + a Play/Pause
                    overlay (on hover / while playing). */}
                <View
                    style={{ alignSelf: "center" }}
                    onPointerEnter={() => setPreviewHovered(true)}
                    onPointerLeave={() => setPreviewHovered(false)}
                >
                    {playing && session.textureId ? (
                        <View style={{ width: previewSize, height: previewSize, borderRadius: 6, overflow: "hidden", backgroundColor: colors.imageNodeBackground }}>
                            {/* Matted bake: the checker the Image draws under the
                                (alpha-carrying) session texture reveals the transparency
                                (#419 V2n, #1274). */}
                            <Image testID={`video-render-play-image-${node.id}`} textureId={session.textureId} transparencyChecker={previewCheckerConfig ?? undefined} resizeMode="contain" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
                            <FrameFailureNote nodeId={node.id} failure={session.frameFailure} />
                        </View>
                    ) : showPoster ? (
                        <View style={{ width: previewSize, height: previewSize, borderRadius: 6, overflow: "hidden", backgroundColor: colors.imageNodeBackground }}>
                            <Image testID={`video-render-poster-image-${node.id}`} textureId={posterTextureId} resizeMode="contain" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
                        </View>
                    ) : upstreamImageId ? (
                        // Same texture as the upstream node's own preview, so a DISTINCT
                        // instanceKey: two previews sharing a native-binding key orphan one and
                        // free its texture.
                        <NodePreview nodeId={upstreamImageId} instanceKey={`${node.id}-vrinput`} playbackStore={playbackStore} size={previewSize} borderRadius={6} />
                    ) : (
                        <View
                            testID={`video-render-empty-${node.id}`}
                            style={{ width: previewSize, height: previewSize, borderRadius: 6, backgroundColor: colors.imageNodeBackground, alignItems: "center", justifyContent: "center" }}
                        >
                            <Text style={{ fontSize: typo.fontSizeXs, color: colors.imageNodeText }} numberOfLines={1}>Connect an image</Text>
                        </View>
                    )}
                    {baked && !playing && (
                        <View
                            testID={`video-render-poster-${node.id}`}
                            // eslint-disable-next-line magerie/no-raw-hex-colors -- duration pill sits over arbitrary video frames, stays dark regardless of theme
                            style={{ position: "absolute", left: 4, bottom: 4, height: 16, paddingHorizontal: 6, borderRadius: 8, backgroundColor: "rgba(0, 0, 0, 0.6)", alignItems: "center", justifyContent: "center" }}
                        >
                            {/* eslint-disable-next-line magerie/no-raw-hex-colors -- duration text over the video poster pill, theme-independent */}
                            <Text testID={`video-render-duration-${node.id}`} style={{ fontSize: typo.fontSizeXs, color: "#ffffff", fontWeight: "semibold" }}>{`${durationSec.toFixed(1)}s`}</Text>
                        </View>
                    )}
                    {/* Single centered Play/STOP toggle - a BARE icon (no chip) with
                        a drop shadow for legibility over arbitrary video. Shown ONLY
                        while the pointer is over the preview, including while playing
                        (hover reveals Stop). Stop returns the preview to the static
                        poster; Play restarts from 0. #419 V2h / V2k. The toggle is a
                        SMALL centered hit target (box-none wrapper), NOT a
                        full-preview overlay - grabbing the rest of the preview
                        drag-moves the node (#458 polish). */}
                    {canPlay && previewHovered && (
                        <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", pointerEvents: "box-none" }}>
                            <Pressable
                                testID={`video-render-play-${node.id}`}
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

                {/* Controls group (standard shells; secondary text clears WCAG on
                    the dark node body). stopPropagation so the controls own drags. */}
                <View style={{ gap: 6 }} onPointerDown={(e) => e.stopPropagation()}>
                    <NodeSliderRow
                        label="Duration"
                        value={durationSec}
                        min={DURATION_MIN}
                        max={DURATION_SLIDER_MAX}
                        step={0.1}
                        allowUnbounded="above"
                        formatValue={(v) => `${v.toFixed(1)}s`}
                        valueTestID={`video-render-duration-value-${node.id}`}
                        trackTestID={`video-render-duration-track-${node.id}`}
                        onChange={setDuration}
                    />
                    {/* Duration chip (#422 P3): the feed's own length (a script's
                        //@duration, a Particles Loop, a Frame's animation) when it
                        differs from Duration. Tap to adopt it (one undoable commit). */}
                    {naturalDurationSec != null && Math.abs(naturalDurationSec - durationSec) > 1e-6 && (
                        <Pressable
                            testID={`video-render-duration-chip-${node.id}`}
                            onPress={() => onParamChange?.(node.id, "durationSec", naturalDurationSec, "commit")}
                            style={({ hovered }) => ({ flexDirection: "row", alignItems: "center", alignSelf: "flex-start", height: 18, paddingHorizontal: 6, borderRadius: 4, borderWidth: 1, borderColor: colors.accent, backgroundColor: hovered ? colors.surfaceHover : "transparent" })}
                        >
                            <Text testID={`video-render-duration-chip-label-${node.id}`} style={{ fontSize: typo.fontSizeXs, color: colors.accent, fontWeight: "semibold" }}>
                                {`Use ${Math.round(naturalDurationSec * 10) / 10}s`}
                            </Text>
                        </Pressable>
                    )}
                    {/* FPS chips (Inspector Fit-chip idiom). */}
                    <View style={{ flexDirection: "row", gap: sp.xs, alignItems: "center" }}>
                        <Text style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary, marginRight: 2 }}>FPS</Text>
                        {FPS_OPTIONS.map((v) => {
                            const active = fps === v
                            return (
                                <Pressable
                                    key={v}
                                    testID={`video-render-fps-${v}-${node.id}`}
                                    onPress={() => setFps(v)}
                                    style={({ hovered }) => ({ flex: 1, height: 20, borderRadius: 4, alignItems: "center", justifyContent: "center", backgroundColor: active ? colors.accentFill : (hovered ? colors.surfaceHover : "transparent") })}
                                >
                                    <Text testID={`video-render-fps-${v}-label-${node.id}`} style={{ fontSize: typo.fontSizeXs, fontWeight: "semibold", color: active ? "#ffffff" : colors.text }}>{v}</Text>
                                </Pressable>
                            )
                        })}
                    </View>
                    {/* Live cost hint. */}
                    <Text testID={`video-render-frames-${node.id}`} style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary, textAlign: "center" }}>
                        {`${frames} frames`}
                    </Text>
                </View>

                {/* One primary button, always "Render" (the stale dot conveys
                    divergence). Full width of the body with the standard 32px control
                    height - blue bg + white text, like the Exporter's Export button
                    filling its row (#419 V2h). */}
                <Tooltip id="render.imageToVideo" testID={`video-render-button-tip-${node.id}`} style={{ alignSelf: "stretch" }}>
                    <Pressable
                        testID={`video-render-button-${node.id}`}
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

                {/* Staleness cue: current duration/fps/upstream diverged from the
                    baked ones (a corner accent dot). */}
                <StaleDot testID={`video-render-stale-dot-${node.id}`} clearedBy={stale ? "render" : undefined} />
            </View>

            <View style={{ position: "absolute", left: 0, top: effectiveHeight, width: effectiveWidth, pointerEvents: "box-none" }}>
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

export function VideoRenderBody({ node, ctx, connections, nodeMap, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    const nodes = [...nodeMap.values()]
    // The engine's edge set, as the Timeline drop asks it.
    const naturalSec = bakeFeedNaturalSec(node.id, nodes, pipelineConnections(nodes, connections, undefined))
    return (
        <VideoRenderNode
            node={node}
            getScale={ctx.getScale}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            playbackStore={ctx.playbackStore}
            upstreamImageId={connections.find(c => c.toNodeId === node.id && c.toPortId.includes("in-image"))?.fromNodeId}
            currentGraphHash={computeUpstreamGraphHash(node.id, nodes, connections, signingPortId)}
            naturalDurationSec={naturalSec}
            chrome={chrome}
            onButtonPress={ctx.onButtonPress}
            onParamChange={ctx.onParamChange}
            sharedTransform={sharedTransform}
            renameTrigger={renameTrigger}
        />
    )
}
