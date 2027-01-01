// Probe, thumbnail and decode are native and async; this displays cached
// params and owns the poster texture's lifetime.

import React, { memo, useEffect, useMemo, useRef, useState } from "react"
import { View, Text, Button, Pressable, Icon, Popover, NodeParamRow, NODE_PARAM_ROW_PADDING_X, stopUnlessContextClick } from "../../components"
import { Image } from "../../components"
import { Tooltip } from "../../tooltip"
import { useColors, useEffects, useNodeGraph, useSizing, useSpacing, useTypography } from "../../theme"
import { nodeBorderStyle } from "../nodeBorder"
import { useNodeShell, useResize } from "../hooks"
import { useVideoPlaybackSession } from "./useVideoPlaybackSession"
import { SessionTimeScrub } from "./SessionTimeScrub"
import { FrameFailureNote } from "./FrameFailureNote"
import { useNodeVideoOutput, type PlaybackStore } from "../../pipeline"
import { ToggleControl } from "../controls"
import { NodeTitlePill } from "../Node"
import { calculateNodeMinSize } from "../nodeFactory"
import { probeVideoParams, formatVideoTime, posterBucketFor, findCachedProxy, startProxyJob, proxyJobProgress, cancelProxyJob, subscribeProxyJobs } from "../../video"
import { fileName } from "../fileStem"
import type { VideoProxyParams } from "../../video"
import type { SharedTransform, PointerEvent } from "../../styles"
import { StaleDot } from "../NodeBadges"
import {
    NODE_WIDTH,
    NODE_HEIGHT,
    RESIZE_HANDLE_SIZE,
    type GraphNode,
    type NodeChromeHandlers,
} from "../types"
import type { ChangePhase } from "../../utils"
import type { NodeBodyProps } from "../graphNodeSlotCtx"
import { atJobTurn, forkTake } from "../../determinism"

export interface VideoProxyNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    /** The preview plays the node's own output descriptor, so the executor's
     *  proxy resolution applies. Absent: no preview. */
    playbackStore?: PlaybackStore
    chrome: NodeChromeHandlers
    onParamChange?: (nodeId: string, paramId: string, value: unknown, phase?: ChangePhase) => void
    /** One history entry: a resolution pick's height and proxyRef clear undo
     *  together. */
    onParamsChange?: (nodeId: string, entries: Array<{ paramKey: string; value: unknown }>) => void
    sharedTransform?: SharedTransform
    renameTrigger?: number
    /** The Video node: `sourcePath` is its bytes' file in the OS video cache,
     *  not a file the person chose. No Relink, and its proxy is found with no
     *  staleness check (the cached file's time moves each time it is used). */
    embedded?: boolean
}

const VIDEO_FILTERS = [{ name: "Video", extensions: ["mp4", "mov", "m4v"] }]

const PROXY_HEIGHT_OPTIONS = [240, 360, 540, 720]

// Fits the label and four segments in one row, with slack for DirectWrite.
const OPTIMIZE_PANEL_WIDTH = 272

// As the Monitor's transport pill.
const PREVIEW_FADE_MS = 120

export const VideoProxyNode = memo(function VideoProxyNode({
    node,
    getScale,
    isSelected,
    isDragging: isDraggingProp,
    isHidden,
    playbackStore,
    chrome,
    onParamChange,
    onParamsChange,
    sharedTransform,
    renameTrigger,
    embedded = false,
}: VideoProxyNodeProps) {
    const {
        onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd,
        onHover, onHoverEnd, onRename,
    } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    const sz = useSizing()
    const sp = useSpacing()
    const fx = useEffects()
    const params = (node.params ?? {}) as unknown as VideoProxyParams
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT

    const [fileMissing, setFileMissing] = useState(false)
    useEffect(() => {
        if (!params.sourcePath) {
            setFileMissing(false)
            return
        }
        setFileMissing(!magerie.fs.exists(params.sourcePath))
    }, [params.sourcePath])

    // One texture at a time; released on replace and on unmount.
    const [posterTextureId, setPosterTextureId] = useState<string | undefined>(undefined)
    const posterRef = useRef<string | undefined>(undefined)
    // Grow-only bucket (see posterBucketFor).
    const [posterBucket, setPosterBucket] = useState(512)
    useEffect(() => {
        const next = posterBucketFor(Math.max(nodeWidth, nodeHeight), Math.max(params.width, params.height), posterBucket)
        if (next > posterBucket) setPosterBucket(next)
    }, [nodeWidth, nodeHeight, posterBucket, params.width, params.height])
    useEffect(() => {
        // From the original: the embedded proxy is for playback only.
        const path = params.sourcePath
        if (!path || fileMissing) return
        let cancelled = false
        const posterTime = params.duration > 0 ? Math.min(1, params.duration * 0.1) : 0
        magerie.video.thumbnail(path, posterTime, posterBucket, (result) => {
            if (!result) return
            if (cancelled) {
                magerie.gpu?.releaseTexture(result.textureId)
                return
            }
            if (posterRef.current) magerie.gpu?.releaseTexture(posterRef.current)
            posterRef.current = result.textureId
            setPosterTextureId(result.textureId)
        })
        return () => { cancelled = true }
    }, [params.sourcePath, params.duration, params.width, fileMissing, posterBucket])
    useEffect(() => () => {
        if (posterRef.current) {
            magerie.gpu?.releaseTexture(posterRef.current)
            posterRef.current = undefined
        }
    }, [])

    // Keeps the GUID: the node's identity survives the file moving.
    const handleRelink = () => {
        magerie.dialog.showOpenDialog(
            { title: "Relink Video", filters: VIDEO_FILTERS },
            (paths) => {
                if (paths.length === 0 || !onParamChange) return
                const newPath = paths[0]
                // One entry once the probe answers: an edit made meanwhile
                // cannot split it, and a replay lands it among the clicks
                // where its take did (Record Mode).
                const relink = forkTake("relink")
                probeVideoParams(newPath, (info) => atJobTurn(relink, 0, () => {
                    const entries = [
                        { paramKey: "sourcePath", value: newPath as unknown },
                        // The proxy belonged to the old file.
                        { paramKey: "proxyKey", value: "" },
                        { paramKey: "proxyRef", value: "" },
                        ...Object.entries(info ?? {}).map(([paramKey, value]) => ({ paramKey, value })),
                    ]
                    if (onParamsChange) onParamsChange(node.id, entries)
                    else for (const e of entries) onParamChange(node.id, e.paramKey, e.value)
                }))
            },
        )
    }

    // The proxy's job, shared with every node on this source and height
    // (the video module's proxy jobs): non-null while it runs.
    const [proxyPct, setProxyPct] = useState<number | null>(() => {
        const p = proxyJobProgress(params.sourcePath, params.proxyHeight)
        return p === null ? null : Math.round(p * 100)
    })
    useEffect(() => {
        const read = () => {
            const p = proxyJobProgress(params.sourcePath, params.proxyHeight)
            setProxyPct(p === null ? null : Math.round(p * 100))
        }
        read()
        return subscribeProxyJobs(read)
    }, [params.sourcePath, params.proxyHeight])
    const nodeRef = useRef(node)
    nodeRef.current = node

    // One entry; falls back for harnesses without onParamsChange. A legacy
    // embedded proxy goes with it: the cache has the new one.
    const commitProxy = (key: string, height: number) => {
        const entries = [
            { paramKey: "proxyHeight", value: height },
            { paramKey: "proxyKey", value: key },
            { paramKey: "proxyRef", value: "" },
        ]
        if (onParamsChange) onParamsChange(node.id, entries)
        else for (const e of entries) onParamChange?.(node.id, e.paramKey, e.value)
    }

    // Pinned at start: by the async done, undo or relink may have moved the
    // params. Commit the captured height with the key, and drop the answer if
    // the source changed underneath. The proxy stays in the cache either way.
    const runProxyJob = (toast: boolean) => {
        const bakedSourcePath = params.sourcePath
        const bakedHeight = params.proxyHeight
        if (!bakedSourcePath) return
        const progressId = toast ? magerie.progress.start("Making proxy", 100) : 0
        let cancelSent = false
        const unsubscribe = toast ? subscribeProxyJobs(() => {
            const p = proxyJobProgress(bakedSourcePath, bakedHeight)
            if (p === null) return
            magerie.progress.update(progressId, Math.round(p * 100))
            // Relay the toast's cancel to the job once.
            if (magerie.progress.isCancelled(progressId) && !cancelSent) {
                cancelSent = true
                cancelProxyJob(bakedSourcePath, bakedHeight)
            }
        }) : () => {}
        // Its answer lands among the clicks where the take's did (Record Mode).
        const job = forkTake("proxyJob")
        const started = startProxyJob(bakedSourcePath, bakedHeight, (path, key) => atJobTurn(job, 0, () => {
            unsubscribe()
            const latest = nodeRef.current.params as Partial<VideoProxyParams> | undefined
            const current = latest?.sourcePath === bakedSourcePath && latest?.proxyHeight === bakedHeight
            if (path && key && !current) {
                // Made for a source the node has moved off: nothing to
                // commit, and its entry ends (#896; clear() keeps an entry
                // still running, so end it first). The cache keeps the file.
                if (toast) {
                    magerie.progress.cancel(progressId)
                    magerie.progress.clear(progressId)
                }
            } else if (path && key) {
                if (toast) magerie.progress.done(progressId)
                if (latest?.proxyKey !== key) commitProxy(key, bakedHeight)
            } else if (toast) {
                if (cancelSent) magerie.progress.clear(progressId)
                else magerie.progress.fail(progressId, "Proxy failed")
            }
        }))
        if (!started && toast) {
            unsubscribe()
            magerie.progress.fail(progressId, "Optimize failed")
        }
    }

    const handleMakeProxy = () => {
        if (!params.sourcePath || proxyPct !== null) return
        runProxyJob(true)
    }

    // The proxy asked for is missing (evicted, another machine) or stale (the
    // source changed in place, or an older recipe's, whose key stays): rebuild
    // it from the source, quietly; the chip
    // shows the progress and playback reads the original meanwhile.
    const proxyMissing = !!params.proxyKey && params.proxyEnabled && !fileMissing && !!params.sourcePath
        && findCachedProxy(params.proxyKey, params.sourcePath) === ""
    useEffect(() => {
        if (proxyMissing && proxyJobProgress(params.sourcePath, params.proxyHeight) === null) runProxyJob(false)
        // runProxyJob reads the params it is keyed on.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [proxyMissing, params.proxyKey, params.sourcePath, params.proxyHeight])

    const [panelOpen, setPanelOpen] = useState(false)
    const handleSelectHeight = (h: number) => {
        // The running job targets the old height.
        if (proxyPct !== null) return
        if (h === params.proxyHeight) return
        // One entry: separately, one Cmd+Z would restore the old proxy under
        // the new height. Clearing the key prompts a re-run at the new size.
        const entries = [
            { paramKey: "proxyHeight", value: h },
            { paramKey: "proxyKey", value: "" },
            { paramKey: "proxyRef", value: "" },
        ]
        if (onParamsChange) onParamsChange(node.id, entries)
        else for (const e of entries) onParamChange?.(node.id, e.paramKey, e.value)
    }
    // No node drag from the badge; a right-click reaches the pill's menu.
    const handleBadgePointerDown = (e: PointerEvent) => stopUnlessContextClick(e)
    const handleBadgePress = () => setPanelOpen((open) => !open)

    // A session exists only while previewing (the hook destroys it when
    // `descriptor` is undefined), so idle proxies cost nothing. Loops natively;
    // no transport controls: the Monitor owns those. Any number play at once,
    // so selection has no say in it.
    const descriptorJson = useNodeVideoOutput(playbackStore, node.id)
    const [previewing, setPreviewing] = useState(false)
    const [hovered, setHovered] = useState(false)
    const session = useVideoPlaybackSession({
        descriptor: previewing ? descriptorJson : undefined,
        loop: true,
        autoplay: true,
        board: { store: playbackStore, nodeId: node.id },
    })
    // A lost descriptor or a missing file ends the preview.
    useEffect(() => {
        if (previewing && (!descriptorJson || fileMissing)) setPreviewing(false)
    }, [previewing, descriptorJson, fileMissing])
    const canPreview = session.available && !fileMissing && !!descriptorJson
    const previewActive = previewing && !!session.textureId
    const handlePreviewToggle = () => {
        if (previewing) {
            setPreviewing(false)
            return
        }
        if (!canPreview) return
        onSelect(node.id, { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false })
        setPreviewing(true)
    }
    // While previewing, Stop surfaces on hover only.
    const previewButtonVisible = canPreview && (previewing ? hovered : (hovered || isSelected))

    const minSize = useMemo(
        () => calculateNodeMinSize(node.type, node.params as Record<string, unknown> | undefined),
        [node.type, node.params],
    )

    const { dragHandlers, bodyHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id,
        isSelected,
        onSelect,
        onMove,
        onDragStart,
        onDragEnd,
        onClickEnd,
        onContextMenu,
        isDragging: isDraggingProp,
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

    const sourceFileName = params.sourcePath ? fileName(params.sourcePath) : ""
    const metaChip = params.duration > 0
        ? `${formatVideoTime(params.duration)}  ${params.width}×${params.height}  ${Math.round(params.fps)}fps`
        : ""

    // Copy says "Optimize"; params and APIs keep proxy*. Gated on the proxy
    // capability, which may land separately from playback.
    const badgeVisible = magerie.video.capabilities().proxy && !fileMissing && params.sourcePath !== ""
    // Or it pops back open when the badge returns.
    useEffect(() => {
        if (!badgeVisible) setPanelOpen(false)
    }, [badgeVisible])
    // Accent: optimized media in use. Mid-transcode, the percentage shows.
    const hasProxy = !!(params.proxyKey || params.proxyRef)
    let badgeState: "idle" | "optimizing" | "optimized-on" | "optimized-off" = "idle"
    let badgeColor = colors.textSecondary
    let badgeActive = false
    let badgeTip = "Create optimized media for smooth editing. Click to choose resolution"
    if (proxyPct !== null) {
        badgeState = "optimizing"
        badgeTip = "Optimizing video"
    } else if (hasProxy) {
        badgeState = params.proxyEnabled ? "optimized-on" : "optimized-off"
        badgeActive = params.proxyEnabled
        badgeColor = params.proxyEnabled ? colors.accent : colors.textSecondary
        badgeTip = params.proxyEnabled
            ? "Playing optimized media. Click for settings"
            : "Optimized media off. Click for settings"
    }
    const optimizeBadge = badgeVisible ? (
        <Tooltip description={badgeTip} testID={`video-optimize-tip-${node.id}`}>
            <Pressable
                testID={`video-optimize-badge-${node.id}`}
                onPress={handleBadgePress}
                onPointerDown={handleBadgePointerDown}
                style={{
                    height: 22,
                    borderRadius: 4,
                    paddingLeft: 6,
                    paddingRight: 6,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: badgeActive || panelOpen ? colors.surfaceHover : "transparent",
                }}
            >
                {badgeState === "optimizing" ? (
                    <Text
                        testID={`video-proxy-chip-${node.id}`}
                        style={{ fontSize: typo.fontSizeSm, fontWeight: "semibold", color: badgeColor }}
                    >
                        {`${proxyPct}%`}
                    </Text>
                ) : (
                    <Icon testID={`video-proxy-chip-${node.id}`} name="ui-zap" size={13} color={badgeColor} />
                )}
                {/* Debug mirror: the icon has no text. */}
                <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                    <Text testID={`video-proxy-state-${node.id}`}>{badgeState}</Text>
                </View>
            </Pressable>
        </Tooltip>
    ) : null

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
                onPointerDown={bodyHandlers.onPointerDown}
                onPointerMove={bodyHandlers.onPointerMove}
                onPointerUp={bodyHandlers.onPointerUp}
            >
                {posterTextureId && !fileMissing && !previewActive && (
                    <Image
                        testID={`video-poster-${node.id}`}
                        textureId={posterTextureId}
                        resizeMode="contain"
                        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
                    />
                )}

                {/* Repainted natively: React never sees playback frames. */}
                {previewActive && !fileMissing && (
                    <Image
                        testID={`video-preview-image-${node.id}`}
                        textureId={session.textureId}
                        resizeMode="contain"
                        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
                    />
                )}

                {previewActive && <FrameFailureNote nodeId={node.id} failure={session.frameFailure} />}

                {fileMissing && (
                    <View
                        testID={`video-missing-${node.id}`}
                        style={{
                            position: "absolute",
                            top: 0, left: 0, right: 0, bottom: 0,
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 8,
                        }}
                    >
                        <Text style={{ fontSize: 12, color: colors.errorText }}>
                            File missing
                        </Text>
                        <Text style={{ fontSize: 11, color: colors.textSecondary }} numberOfLines={1}>
                            {sourceFileName}
                        </Text>
                        {!embedded && (
                            <View onPointerDown={(e) => e.stopPropagation()}>
                                <Button label="Relink" size="sm" onPress={handleRelink} testID={`video-relink-${node.id}`} />
                            </View>
                        )}
                    </View>
                )}

                {!fileMissing && metaChip !== "" && !previewActive && (
                    <View
                        style={{
                            position: "absolute",
                            left: 6,
                            bottom: 6,
                            // eslint-disable-next-line magerie/no-raw-hex-colors -- metadata chip over the video thumbnail, stays dark regardless of theme
                            backgroundColor: "rgba(0, 0, 0, 0.55)",
                            borderRadius: 3,
                            paddingLeft: 5,
                            paddingRight: 5,
                            paddingTop: 2,
                            paddingBottom: 2,
                            pointerEvents: "none",
                        }}
                    >
                        {/* eslint-disable-next-line magerie/no-raw-hex-colors -- metadata text on the chip over video, theme-independent */}
                        <Text testID={`video-meta-${node.id}`} style={{ fontSize: 10, color: "#ffffff" }}>
                            {metaChip}
                        </Text>
                    </View>
                )}

                {/* Mounted only when preview is possible; revealed by opacity so
                    it stays mounted for the fade. The button gates its own hits
                    while faded out. */}
                {canPreview && (
                <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
                    <Pressable
                        testID={`video-preview-play-${node.id}`}
                        onPress={handlePreviewToggle}
                        onPointerDown={(e) => e.stopPropagation()}
                        style={{
                            width: 36,
                            height: 36,
                            borderRadius: 18,
                            alignItems: "center",
                            justifyContent: "center",
                            // eslint-disable-next-line magerie/no-raw-hex-colors -- scrim button over the video thumbnail, stays dark regardless of theme
                            backgroundColor: "rgba(20, 20, 24, 0.62)",
                            opacity: previewButtonVisible ? 1 : 0,
                            pointerEvents: previewButtonVisible ? "auto" : "none",
                            transition: `opacity ${PREVIEW_FADE_MS}ms`,
                        }}
                    >
                        {/* eslint-disable-next-line magerie/no-raw-hex-colors -- glyph on the dark scrim button over video, theme-independent */}
                        <Icon name={previewing ? "ui-pause" : "ui-play"} size={16} color="#ffffff" />
                    </Pressable>
                </View>
                )}

                {/* No loop/volume: the Monitor owns transport. */}
                {previewActive && (
                    <View
                        testID={`video-preview-bar-${node.id}`}
                        style={{
                            position: "absolute",
                            left: 6,
                            right: 6,
                            bottom: 6,
                            height: 20,
                            borderRadius: 10,
                            flexDirection: "row",
                            alignItems: "center",
                            paddingLeft: 8,
                            paddingRight: 8,
                            gap: 6,
                            // eslint-disable-next-line magerie/no-raw-hex-colors -- scrub strip floats over arbitrary video, stays dark regardless of theme
                            backgroundColor: "rgba(20, 20, 24, 0.62)",
                        }}
                        onPointerDown={(e) => e.stopPropagation()}
                    >
                        <SessionTimeScrub
                            clock={session.clock}
                            timeTestID={`video-preview-time-${node.id}`}
                            sliderHeight={14}
                            fillColor={colors.accent}
                            onScrub={session.scrub}
                            onScrubEnd={session.endScrub}
                        />
                    </View>
                )}

                {/* Debug mirror: preview state. */}
                <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                    <Text testID={`video-preview-state-${node.id}`}>
                        {previewing ? (previewActive ? "previewing" : "starting") : "idle"}
                    </Text>
                </View>
                <StaleDot testID={`node-stale-dot-${node.id}`} />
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
                    trailingContent={optimizeBadge}
                    onContextMenu={onContextMenu ? (pos) => onContextMenu(node.id, pos) : undefined}
                />
                {panelOpen && badgeVisible && (
                    <View style={{ marginTop: 6, flexDirection: "row", justifyContent: "center", pointerEvents: "box-none" }}>
                        <Popover
                            testID={`video-optimize-panel-${node.id}`}
                            onClose={() => setPanelOpen(false)}
                            minWidth={OPTIMIZE_PANEL_WIDTH}
                            maxWidth={OPTIMIZE_PANEL_WIDTH}
                            paddingVertical={8}
                            paddingHorizontal={8}
                        >
                            <NodeParamRow label="Resolution" testID={`video-optimize-res-row-${node.id}`}>
                                <View style={{ flexDirection: "row", gap: 2 }}>
                                    {PROXY_HEIGHT_OPTIONS.map((h) => {
                                        const selected = params.proxyHeight === h
                                        return (
                                            <Pressable
                                                key={String(h)}
                                                testID={`video-optimize-res-${h}-${node.id}`}
                                                onPress={() => handleSelectHeight(h)}
                                                style={({ hovered }) => ({
                                                    height: 22,
                                                    paddingLeft: sp.xs,
                                                    paddingRight: sp.xs,
                                                    alignItems: "center",
                                                    justifyContent: "center",
                                                    borderRadius: sz.radiusSm,
                                                    backgroundColor: selected
                                                        ? colors.accentFill
                                                        : hovered ? colors.hoverOverlay : "transparent",
                                                    opacity: proxyPct !== null ? fx.opacityDisabled : 1,
                                                })}
                                            >
                                                <Text style={{
                                                    fontSize: typo.fontSizeSm,
                                                    fontWeight: "medium",
                                                    color: selected ? colors.text : colors.textSecondary,
                                                }}>
                                                    {`${h}p`}
                                                </Text>
                                            </Pressable>
                                        )
                                    })}
                                </View>
                            </NodeParamRow>
                            {hasProxy ? (
                                <ToggleControl
                                    label="Use optimized"
                                    value={params.proxyEnabled}
                                    onChange={(v) => onParamChange?.(node.id, "proxyEnabled", v)}
                                    testID={`video-optimize-toggle-${node.id}`}
                                />
                            ) : (
                                <View style={{ flexDirection: "row", paddingHorizontal: NODE_PARAM_ROW_PADDING_X }}>
                                    <Button
                                        testID={`video-optimize-run-${node.id}`}
                                        label={proxyPct !== null ? `Optimizing ${proxyPct}%` : "Optimize"}
                                        intent="primary"
                                        fullWidth
                                        disabled={proxyPct !== null}
                                        onPress={handleMakeProxy}
                                    />
                                </View>
                            )}
                            {/* Debug mirror: selected height. */}
                            <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                                <Text testID={`video-optimize-selected-${node.id}`}>{String(params.proxyHeight)}</Text>
                            </View>
                        </Popover>
                    </View>
                )}
            </View>
        </View>
    )
})

export function VideoProxyBody({ node, ctx, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    return (
        <VideoProxyNode
            node={node}
            getScale={ctx.getScale}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            playbackStore={ctx.playbackStore}
            chrome={chrome}
            onParamChange={ctx.onParamChange} onParamsChange={ctx.onParamsChange}
            sharedTransform={sharedTransform}
            renameTrigger={renameTrigger}
        />
    )
}
