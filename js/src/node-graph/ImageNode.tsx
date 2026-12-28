import React, { memo, useMemo, useEffect, useRef, useState } from "react"
import { View, Image, Text, GlassPill } from "../components"
import { useColors, useNodeGraph, useTypography } from "../theme"
import { nodeBorderStyle } from "./nodeBorder"
import { useNodeShell, useResize, useRotate } from "./hooks"
import { activePaintingNodeIds } from "./hooks/usePainting"
import { useInpaintInFlight } from "./inpaintStatus"
import { imageUsesPipelineOutput, imageDisplayTexture } from "./imageNodeMode"
import { ImageControl } from "./controls"
import { calculateNodeMinSize } from "./nodeFactory"
import type { NodeType } from "../document"
import type { SharedTransform } from "../styles"
import { useNodeOutputTexture } from "../pipeline"
import type { PlaybackStore } from "../pipeline"
import { computeOverlayRect, makeNodeTransform, overlayRectTransform, type FloatingOverlay } from "../lasso"
import { StaleDot } from "./NodeBadges"
import {
    NODE_WIDTH,
    NODE_HEIGHT,
    MIN_NODE_WIDTH,
    MIN_NODE_HEIGHT,
    RESIZE_HANDLE_SIZE,
    type GraphNode,
    type NodeChromeHandlers,
} from "./types"
import type { ChangePhase } from "../utils"
import type { NodeBodyProps } from "./graphNodeSlotCtx"


export interface ImageNodeProps {
    node: GraphNode
    /** A getter: always current without a re-render. */
    getScale: () => number
    isSelected: boolean
    isDragging?: boolean
    /** Reduced opacity: a hidden node shown by the toggle. */
    isHidden?: boolean
    /** The alt-drag filter drop target: accent glow. */
    isFilterDropTarget?: boolean
    /** Pointer events pass through (brush tool). */
    disableInteraction?: boolean
    chrome: NodeChromeHandlers
    onRotate?: (nodeId: string, rotation: number) => void
    onRotateEnd?: (nodeId: string, rotation: number) => void
    onParamChange?: (nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase) => void
    onButtonPress?: (nodeId: string, nodeType: string, buttonKey: string) => void
    playbackStore?: PlaybackStore
    /** Re-render signal on stroke commit; the display reads
     *  `nativeSessionsRef`. */
    paintedTextureId?: string
    /** Per raw image node. With an entry, the <Image> binds to
     *  `session.compositeTextureId`, refreshed in place per dab and on layer
     *  changes. */
    nativeSessionsRef?: React.RefObject<Map<string, {
        session: import("../canvas").NativeStrokeSession
        layerMap: Map<string, string>
    }>>
    /** Over the canvas while painting. */
    strokeOverlayTextureId?: string
    strokeOverlayOpacity?: number
    /** Replaces the display while the Timelapse popover scrubs history; the
     *  caller unsets it on leaving replay. */
    timelapseDisplayTextureId?: string
    /** GPU-direct drag offset. */
    sharedTransform?: SharedTransform
    /** Managed satellite nodes. */
    readOnly?: boolean
    /** Lifted-pixel pieces being V-dragged over this node, drawn clipped to it
     *  (Image nodes as clipping windows). */
    floatingOverlays?: ReadonlyArray<FloatingOverlay>
    /** True = yield the pointer-down to the lasso V-drag
     *  (`floatingPixelDrag.tryStartDrag`) instead of a node move. */
    shouldYieldOnPointerDown?: (e: import("../styles").PointerEvent) => boolean
    /** A real or phantom (instance) wire feeds `in-image`; see
     *  shouldUsePipelineOutput. */
    hasUpstreamInput?: boolean
}

export const ImageNode = memo(function ImageNode({
    node,
    getScale,
    isSelected,
    isDragging: isDraggingProp,
    isHidden,
    isFilterDropTarget,
    disableInteraction,
    chrome,
    onRotate,
    onRotateEnd,
    playbackStore,
    paintedTextureId,
    nativeSessionsRef,
    strokeOverlayTextureId,
    strokeOverlayOpacity,
    timelapseDisplayTextureId,
    onParamChange,
    sharedTransform,
    readOnly,
    floatingOverlays,
    shouldYieldOnPointerDown,
    hasUpstreamInput,
}: ImageNodeProps) {
    const {
        onSelect, onMove, onDragStart, onDragEnd, onCaptureLost, onClickEnd, onContextMenu,
        onResize, onResizeEnd, onHover, onHoverEnd,
    } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()

    // Content-Aware Fill: the model reports no progress, so the pill is
    // indeterminate dots (ButtonControl's cadence), from the shared
    // inpaintStatus registry so both menus light it.
    const inpaintBusy = useInpaintInFlight(node.id)
    const [fillDots, setFillDots] = useState(1)
    useEffect(() => {
        if (!inpaintBusy) return
        setFillDots(1)
        const interval = setInterval(() => setFillDots(d => (d % 3) + 1), 400)
        return () => clearInterval(interval)
    }, [inpaintBusy])
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT
    const rotation = node.rotation ?? 0

    const pipelineTexture = useNodeOutputTexture(playbackStore, node.id)

    // The native canvas owns the pixels: bind to `session.compositeTextureId`
    // (refreshed in place per dab). Timelapse scrub overrides it; without a
    // session, the pipeline output (upstream inputs, instances).
    const nativeSessionEntry = nativeSessionsRef?.current?.get(node.id)
    const nativeCompositeId = nativeSessionEntry?.session.compositeTextureId || undefined

    const usePipelineOutput = imageUsesPipelineOutput(node, !!hasUpstreamInput)
    const outputTextureId = imageDisplayTexture({
        historyPreview: timelapseDisplayTextureId,
        usePipelineOutput,
        pipelineTexture,
        nativeComposite: nativeCompositeId,
    })

    // Playback ticks update the Image element directly, bypassing React.
    const paintedTextureRef = useRef(paintedTextureId)
    paintedTextureRef.current = paintedTextureId
    const timelapseTextureRef = useRef(timelapseDisplayTextureId)
    timelapseTextureRef.current = timelapseDisplayTextureId
    // The same display rule for playback ticks, or a paint+wire node
    // re-asserts the stale composite every tick.
    const usePipelineOutputRef = useRef(usePipelineOutput)
    usePipelineOutputRef.current = usePipelineOutput
    useEffect(() => {
        if (!playbackStore) return
        let cachedEl: { setTextureId: (id: string) => void } | null = null
        return playbackStore.registerNativeBinding(`image-${node.id}`, (snapshot) => {
            // Don't override timelapse replay (user is scrubbing/playing history)
            if (timelapseTextureRef.current) return
            // The painted texture has priority, unless the pipeline wins and it is
            // a stale composite.
            if (paintedTextureRef.current && !usePipelineOutputRef.current) return
            // Don't override during active painting (prevents flicker with playback ticks)
            if (activePaintingNodeIds.has(node.id)) return
            const textureId = snapshot.nodeOutputTextures.get(node.id)
            if (!textureId) return
            if (!cachedEl) {
                cachedEl = (magerie.findElementByTestId(`playback-image-${node.id}`) ?? null) as typeof cachedEl
            }
            if (cachedEl) cachedEl.setTextureId(textureId)
        })
    }, [playbackStore, node.id])

    // The composite id is stable across dabs and refreshed in place
    // (RefreshMultiLayerComposite); re-push setTextureId per playback tick so
    // mid-stroke content shows without a React render.
    useEffect(() => {
        if (!nativeSessionEntry) return
        if (!playbackStore) return
        if (!nativeSessionsRef) return
        let lastId: string | undefined
        return playbackStore.registerNativeBinding(`native-base-${node.id}`, () => {
            // Pipeline output wins (filter, upstream wire, instance) →
            // don't override with the native composite.
            if (usePipelineOutputRef.current) return
            const entry = nativeSessionsRef.current?.get(node.id)
            if (!entry) return
            const id = entry.session.compositeTextureId
            if (!id || id === lastId) return
            const el = magerie.findElementByTestId(`playback-image-${node.id}`) as
                unknown as { setTextureId: (id: string) => void } | null
            if (!el) return
            lastId = id
            el.setTextureId(id)
        })
    }, [playbackStore, node.id, nativeSessionsRef, nativeSessionEntry])

    const minSize = useMemo(
        () => calculateNodeMinSize(node.type),
        [node.type]
    )

    const { isDragging, dragHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id,
        isSelected,
        onSelect,
        onMove,
        onDragStart,
        onDragEnd,
        onCaptureLost,
        onClickEnd,
        onContextMenu,
        isDragging: isDraggingProp,
        shouldYieldOnPointerDown,
    })

    const resizeBaseOptions = {
        initialX: node.x,
        initialY: node.y,
        initialWidth: nodeWidth,
        initialHeight: nodeHeight,
        rotation,
        getScale,
        minWidth: minSize.width,
        minHeight: minSize.height,
        onResize: (x: number, y: number, width: number, height: number) => {
            onResize?.(node.id, width, height, x, y)
        },
        onResizeEnd: (x: number, y: number, width: number, height: number) => {
            onResizeEnd?.(node.id, width, height, x, y)
        },
    }
    const resizeBR = useResize({ ...resizeBaseOptions, corner: "br" })

    const activeResize = resizeBR.isResizing ? resizeBR : null
    // The checker under the canvas is sized from the RESTING node size, so a
    // resize gesture stretches it and it settles on release, instead of
    // rebuilding a checker texture every move.
    const restingSize = useMemo(() => ({ width: nodeWidth, height: nodeHeight }), [nodeWidth, nodeHeight])

    // Use live resize dimensions during drag so React doesn't overwrite native updates
    const effectiveWidth = activeResize ? activeResize.currentWidth : nodeWidth
    const effectiveHeight = activeResize ? activeResize.currentHeight : nodeHeight
    const effectiveX = activeResize ? activeResize.currentX : node.x
    const effectiveY = activeResize ? activeResize.currentY : node.y

    // Rotate handle is centered exactly on the top-right corner point.
    // Offset is from node center in local (unrotated) space — useRotate derives
    // the screen-space pivot from this and the cursor position.
    const handleOffset = useMemo(() => ({
        x: effectiveWidth / 2,
        y: -effectiveHeight / 2,
    }), [effectiveWidth, effectiveHeight])

    const { handlers: rotateHandlers } = useRotate({
        initialRotation: rotation,
        handleOffset,
        onRotate: (rot) => {
            onRotate?.(node.id, rot)
        },
        onRotateEnd: (rot) => {
            onRotateEnd?.(node.id, rot)
        },
    })

    const localAssetRef = node.params ? (node.params as { assetRef?: string }).assetRef ?? "" : ""
    const rotationDeg = rotation * (180 / Math.PI)

    // Overlay rects are in display units (pre-rotation local space). The clip
    // wrapper sits at the CANVAS region (inside the letterbox), so a drag
    // preview never shows over letterbox the commit can't write.
    const overlayData = useMemo(() => {
        if (!floatingOverlays || floatingOverlays.length === 0) return null
        const params = (node.params ?? {}) as { canvasWidth?: number; canvasHeight?: number }
        const canvasW = params.canvasWidth ?? 1024
        const canvasH = params.canvasHeight ?? 1024
        const destTransform = makeNodeTransform(node, { w: canvasW, h: canvasH })
        const wrapperWidth = destTransform.nodeW - 2 * destTransform.offsetX
        const wrapperHeight = destTransform.nodeH - 2 * destTransform.offsetY
        return {
            wrapperLeft: destTransform.offsetX,
            wrapperTop: destTransform.offsetY,
            wrapperWidth,
            wrapperHeight,
            rects: floatingOverlays.map(overlay => ({
                overlay,
                rect: computeOverlayRect(overlay, destTransform),
            })),
        }
    }, [floatingOverlays, node])

    return (
        <View
            testID={nodeTestId}
            style={{
                position: "absolute",
                left: effectiveX,
                top: effectiveY,
                width: effectiveWidth,
                height: effectiveHeight,
                backgroundColor: colors.imageNodeBackground,
                borderRadius: 0,
                overflow: isSelected ? "visible" : "hidden",
                transform: [{ rotate: `${rotationDeg}deg` }],
                transformOrigin: "center",
                pointerEvents: disableInteraction ? "none" : "auto",
                borderWidth: isHidden ? 1 : undefined,
                borderColor: isHidden ? colors.textSecondary : undefined,
                borderStyle: isHidden && !isSelected ? "dashed" : undefined,
                glow: isFilterDropTarget
                    ? { radius: 12, color: colors.accent }
                    : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
            }}
            sharedTransform={sharedTransform}
            onPointerEnter={() => onHover?.(node.id)}
            onPointerLeave={() => onHoverEnd?.(node.id)}
            onPointerDown={dragHandlers.onPointerDown}
            onPointerMove={dragHandlers.onPointerMove}
            onPointerUp={dragHandlers.onPointerUp}
            onLostPointerCapture={dragHandlers.onLostPointerCapture}
        >
            <ImageControl
                label="Image"
                value={localAssetRef}
                outputTextureId={outputTextureId}
                onChange={readOnly ? undefined : (value, phase) => onParamChange?.(node.id, "assetRef", value, phase)}
                strokeOverlayTextureId={strokeOverlayTextureId}
                strokeOverlayOpacity={strokeOverlayOpacity}
                imageTestID={`playback-image-${node.id}`}
                displaySize={restingSize}
            />

            {/* Phase 5f: lasso V-drag floating overlays. Wrapped in their own
                overflow:hidden container so they always clip to the node
                silhouette, regardless of `isSelected` (the outer View flips
                to `overflow: visible` when selected so resize handles can
                spill out — overlays must NOT spill out the same way). */}
            {overlayData && overlayData.rects.length > 0 && (
                <View
                    testID={`floating-overlay-clip-${node.id}`}
                    style={{
                        position: "absolute",
                        left: overlayData.wrapperLeft,
                        top: overlayData.wrapperTop,
                        width: overlayData.wrapperWidth,
                        height: overlayData.wrapperHeight,
                        overflow: "hidden",
                        pointerEvents: "none",
                    }}
                >
                    {overlayData.rects.map(({ overlay, rect }, i) => {
                        return (
                            <Image
                                key={`floating-overlay-${i}`}
                                testID={`floating-overlay-${node.id}-${i}`}
                                textureId={overlay.liftedTextureId}
                                // Stretch: cover would hide the lasso
                                // Transform's per-axis scale (V-drag is
                                // uniform, so a no-op there).
                                resizeMode="stretch"
                                style={{
                                    position: "absolute",
                                    // Rects are display coords; these are
                                    // relative to the canvas-region wrapper.
                                    left: rect.left - overlayData.wrapperLeft,
                                    top: rect.top - overlayData.wrapperTop,
                                    width: rect.width,
                                    height: rect.height,
                                    transform: overlayRectTransform(rect),
                                    transformOrigin: "center",
                                    pointerEvents: "none",
                                }}
                            />
                        )
                    })}
                </View>
            )}

            {/* Selection outline: an overlay at the node boundary, drawn just
                OUTSIDE it like every node's (nodeBorderStyle), so the canvas
                that fills the node never covers it. The root stops clipping
                while selected, so the outline is not cut off. */}
            {isSelected && (
                <View
                    testID={`selection-outline-${node.id}`}
                    style={{
                        position: "absolute",
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                        ...nodeBorderStyle(ng, colors, { selected: true }),
                        pointerEvents: "none",
                    }}
                />
            )}

            {/* Content-Aware Fill busy pill — bottom-center so it stays out
                of the (usually central) fill region. pointerEvents none: the
                canvas stays paintable while the model runs. */}
            {inpaintBusy && (
                <View
                    testID={`inpaint-progress-${node.id}`}
                    style={{
                        position: "absolute",
                        left: 0,
                        right: 0,
                        bottom: 8,
                        alignItems: "center",
                        pointerEvents: "none",
                    }}
                >
                    <GlassPill style={{ paddingHorizontal: 10, paddingVertical: 5 }}>
                        <Text style={{ fontSize: typo.fontSizeSm, color: colors.text }}>
                            {`Content-Aware Fill${".".repeat(fillDots)}`}
                        </Text>
                    </GlassPill>
                </View>
            )}

            {/* Bottom-right resize handle — OVERLAPS the selection outline
                (drawn after it, same color) instead of abutting its inner
                edge. Abutment leaves a subpixel AA seam between the handle
                quad and the SDF border under fractional board zoom; overlap
                makes the corner read as one solid block at any zoom. Still
                no overhang past the node rect. */}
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
                    onPointerDown={resizeBR.handlers.onPointerDown}
                    onPointerMove={resizeBR.handlers.onPointerMove}
                    onPointerUp={resizeBR.handlers.onPointerUp}
                    onLostPointerCapture={resizeBR.handlers.onLostPointerCapture}
                />
            )}

            {/* Top-right rotate handle — solid dot whose center sits exactly
                on the top-right corner point of the node. */}
            {isSelected && onRotate && (
                <View
                    testID={`rotate-handle-${node.id}`}
                    style={{
                        position: "absolute",
                        right: -RESIZE_HANDLE_SIZE / 2,
                        top: -RESIZE_HANDLE_SIZE / 2,
                        width: RESIZE_HANDLE_SIZE,
                        height: RESIZE_HANDLE_SIZE,
                        borderRadius: RESIZE_HANDLE_SIZE / 2,
                        backgroundColor: colors.nodeSelected,
                    }}
                    onPointerDown={rotateHandlers.onPointerDown}
                    onPointerMove={rotateHandlers.onPointerMove}
                    onPointerUp={rotateHandlers.onPointerUp}
                    onLostPointerCapture={rotateHandlers.onLostPointerCapture}
                />
            )}

            <StaleDot testID={`node-stale-dot-${node.id}`} />
        </View>
    )
})

// compositeTextureId is refreshed in place per dab. The slot re-reads it on a
// stroke commit (facts.paintVersion) and when its own session begins
// (ctx.paintSignal, per node: #784).
export function ImageBody({ node, facts, ctx, isSelected, isDragging, isHidden, sharedTransform, chrome }: NodeBodyProps) {
    let paintedTextureId: string | undefined
    const sessionEntry = ctx.nativeSessionsRef.current.get(node.id)
    const nodeLayers = (node.params as Record<string, unknown>)?.layers as
        Array<{ visible: boolean; filterNodeId?: string }> | undefined
    const hasLayerFilters = nodeLayers?.some(l => l.visible && l.filterNodeId)
    if (sessionEntry) {
        if (ctx.isPlaying && hasLayerFilters && !sessionEntry.session.isActive) {
            paintedTextureId = undefined
        } else {
            paintedTextureId = sessionEntry.session.compositeTextureId
                || undefined
        }
    }
    return (
        <ImageNode
            node={node}
            getScale={ctx.getScale}
            isSelected={!ctx.hideBrushNodes && isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            isFilterDropTarget={facts.filterDropTarget?.nodeId === node.id}
            disableInteraction={ctx.isBrushMode}
            playbackStore={ctx.playbackStore}
            paintedTextureId={paintedTextureId}
            nativeSessionsRef={ctx.nativeSessionsRef}
            chrome={chrome}
            onRotate={ctx.onRotate}
            onRotateEnd={ctx.onRotateEnd}
            onParamChange={ctx.onParamChange}
            onButtonPress={ctx.onButtonPress}
            sharedTransform={sharedTransform}
            readOnly={!!node.managedBy}
            timelapseDisplayTextureId={facts.historyPreviewTextureId}
            // V-drag/Transform are mutex; whichever has overlays wins.
            floatingOverlays={facts.floatingOverlays}
            shouldYieldOnPointerDown={ctx.shouldYieldOnPointerDown}
            // A wired in-image bypasses the layer stack's composite.
            hasUpstreamInput={facts.hasUpstreamImage}
        />
    )
}
