// Board framing (F toggles centre-at-1 / fit, reset zoom, auto-frame on open)
// and the texture-derived node sizing shortcuts (fit ratio, real size).

import { useCallback, useEffect, useRef } from "react"
import { getTimelineFit } from "../videoNodeShared"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, Connection, NodeGraphAction } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import type { PenStroke } from "../../graph-model"
import type { SharedValue } from "../../animation"
import type { PlaybackStore } from "../../pipeline"
import { getStrokeBBox } from "../penStrokeGeometry"
import { computeFitRatioSize } from "../imageContainTransform"
import { computeRealSizeToggle } from "../imageRealSizeToggle"
import { rasterDimensions } from "../../nodes/io/vectorFrame"
import type { VectorFrameParams } from "../../node-types"
import { FLIPBOOK_CHROME_HEIGHT } from "../flipbookLayout"
import { calculateCodeNodeFitSize, CODE_FIT_NODE_TYPES, calculateTextNodeFitSize, TEXT_FIT_NODE_TYPES } from "../fitToContent"
import { calculateNodeMinSize } from "../nodeFactory"
import { probeImageDimensions } from "./useGraphFileDrop"
import { MIN_SCALE, MAX_SCALE } from "./useViewport"
import { useDocumentOptional } from "../../context"
import { flushSync } from "../../reconciler"
import type { BoardView } from "../../document"
import { viewportToBoardView, boardViewToViewport } from "../boardView"
import type { NodeInteractionStore, NodeLiveRect } from "../interactionStore"
import type { UsePaintingResult, UseGraphFramingOptions, UseGraphFramingResult, SetViewOptions, NodeFitTrack, UseNodeFitTransitionResult } from "./types"

// Video nodes report size via getVideoNodeContentSize, not a texture.
const FIT_CONTENT_NODE_TYPES = new Set(["image", "renderer2d", "videoProxy", "video", "videoMonitor", "flipbook"])

/** World units "fit" leaves around the bounds. */
const FIT_PADDING = 50

export interface FrameBoundsOptions extends SetViewOptions {
    /** World units around the bounds in "fit" mode. Default FIT_PADDING; the
     *  glide's Edge to Edge passes 0 (#848). */
    padding?: number
    /** The band at the top the view keeps clear. Default the board's (the
     *  title bar); the glide's Edge to Edge passes 0, since the board runs
     *  under the title bar to the window's top (#848). */
    topInset?: number
}

/** Chrome below the letterboxed content: the fit shortcuts fit the content
 *  area and add this back. */
function fitChromeHeight(nodeType: string): number {
    return nodeType === "flipbook" ? FLIPBOOK_CHROME_HEIGHT : 0
}

export function useGraphFraming(options: UseGraphFramingOptions): UseGraphFramingResult {
    const {
        nodes,
        store,
        selectedNodeIdsRef,
        selectedConnectionIds,
        selectedStrokeIds,
        measuredNodeHeights,
        latestNodesRef,
        latestConnectionsRef,
        nodeMapRef,
        penStrokesRef,
        boardBoundsRef,
        nativeSessionsRef,
        playbackStore,
        containerSize,
        viewportX,
        viewportY,
        viewportScale,
        setView,
        topInset,
        autoFrameKey,
        initialView,
        codeFontSize,
        setNodes,
        emitAction,
        scaleVectorFrameLocal,
        beginNodeFitTransition,
    } = options

    const docContext = useDocumentOptional()

    const lastFrameModeRef = useRef<"center" | "fit">("fit")

    // Any selection change resets F to centre-at-1 first.
    useEffect(() => {
        return store.subscribeSelection(() => {
            lastFrameModeRef.current = "fit"
        })
    }, [store])
    useEffect(() => {
        lastFrameModeRef.current = "fit"
    }, [selectedConnectionIds, selectedStrokeIds])

    const getNodesBounds = useCallback((targetNodes: GraphNode[]) => {
        let minX = Infinity, minY = Infinity
        let maxX = -Infinity, maxY = -Infinity
        for (const node of targetNodes) {
            const nodeWidth = node.width ?? NODE_WIDTH
            const nodeHeight = measuredNodeHeights.current.get(node.id) ?? node.height ?? NODE_HEIGHT
            minX = Math.min(minX, node.x)
            minY = Math.min(minY, node.y)
            maxX = Math.max(maxX, node.x + nodeWidth)
            maxY = Math.max(maxY, node.y + nodeHeight)
        }
        return { minX, minY, maxX, maxY }
    }, [measuredNodeHeights])

    // Also the MCP frameBounds entry, which passes bounds from the
    // authoritative graph: React node state lags a just-dispatched batch.
    const frameToBounds = useCallback((minX: number, minY: number, maxX: number, maxY: number, mode: "center" | "fit", options?: FrameBoundsOptions) => {
        const { width: containerWidth, height: containerHeight } = containerSize.current
        const inset = options?.topInset ?? topInset
        const visibleCenterY = (containerHeight + inset) / 2
        const centerX = (minX + maxX) / 2
        const centerY = (minY + maxY) / 2

        if (mode === "center") {
            setView({ x: containerWidth / 2 - centerX, y: visibleCenterY - centerY, scale: 1 }, options)
        } else {
            const padding = options?.padding ?? FIT_PADDING
            const boxWidth = (maxX - minX) + padding * 2
            const boxHeight = (maxY - minY) + padding * 2
            const visibleHeight = containerHeight - inset
            const scaleX = containerWidth / boxWidth
            const scaleY = visibleHeight / boxHeight
            const newScale = Math.min(scaleX, scaleY, MAX_SCALE)
            const clampedScale = Math.max(newScale, MIN_SCALE)
            setView({ x: containerWidth / 2 - centerX * clampedScale, y: visibleCenterY - centerY * clampedScale, scale: clampedScale }, options)
        }
    }, [containerSize, topInset, setView])

    const zoomToFit = useCallback((nodeIds?: string[], connectionIds?: string[], strokeIds?: string[], options?: SetViewOptions) => {
        const hasIdFilter = (nodeIds && nodeIds.length > 0)
            || (connectionIds && connectionIds.length > 0)
            || (strokeIds && strokeIds.length > 0)
        const targetNodes = hasIdFilter
            ? (nodeIds && nodeIds.length > 0 ? nodes.filter(n => nodeIds.includes(n.id)) : [])
            : nodes

        // F on a Video Timeline also runs its Fit.
        for (const n of targetNodes) {
            if (n.type === "videoTimeline") getTimelineFit(n.id)?.()
        }

        // A connection frames as its two endpoint nodes.
        const targetConnections = (connectionIds && connectionIds.length > 0)
            ? latestConnectionsRef.current.filter(c => connectionIds.includes(c.id))
            : []
        const connectionEndpointNodes: GraphNode[] = []
        if (targetConnections.length > 0) {
            const seen = new Set(targetNodes.map(n => n.id))
            for (const c of targetConnections) {
                for (const id of [c.fromNodeId, c.toNodeId]) {
                    if (seen.has(id)) continue
                    const n = nodeMapRef.current.get(id)
                    if (n) {
                        connectionEndpointNodes.push(n)
                        seen.add(id)
                    }
                }
            }
        }

        const targetStrokes = (strokeIds && strokeIds.length > 0)
            ? penStrokesRef.current.filter(s => strokeIds.includes(s.id))
            : []

        const allTargetNodes = [...targetNodes, ...connectionEndpointNodes]
        const board = hasIdFilter ? null : boardBoundsRef?.current.boardBounds() ?? null
        if (allTargetNodes.length === 0 && targetStrokes.length === 0 && !board) {
            lastFrameModeRef.current = "fit"
            setView({ x: 0, y: 0, scale: 1 }, options)
            return
        }

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        if (allTargetNodes.length > 0) {
            const nb = getNodesBounds(allTargetNodes)
            minX = nb.minX; minY = nb.minY; maxX = nb.maxX; maxY = nb.maxY
        }
        for (const bb of [...targetStrokes.map(getStrokeBBox), ...(board ? [board] : [])]) {
            if (bb.minX < minX) minX = bb.minX
            if (bb.minY < minY) minY = bb.minY
            if (bb.maxX > maxX) maxX = bb.maxX
            if (bb.maxY > maxY) maxY = bb.maxY
        }
        if (lastFrameModeRef.current === "fit") {
            frameToBounds(minX, minY, maxX, maxY, "center", options)
            lastFrameModeRef.current = "center"
        } else {
            frameToBounds(minX, minY, maxX, maxY, "fit", options)
            lastFrameModeRef.current = "fit"
        }
    }, [nodes, frameToBounds, setView, getNodesBounds,
        latestConnectionsRef, nodeMapRef, penStrokesRef, boardBoundsRef])

    const resetZoom = useCallback(() => {
        const { width: cw, height: ch } = containerSize.current
        const currentScale = viewportScale.value as number
        const currentX = viewportX.value as number
        const currentY = viewportY.value as number
        const centerWorldX = (cw / 2 - currentX) / currentScale
        const centerWorldY = (ch / 2 - currentY) / currentScale
        setView({ x: cw / 2 - centerWorldX, y: ch / 2 - centerWorldY, scale: 1 })
    }, [viewportX, viewportY, viewportScale, setView, containerSize])

    const zoomToFitAllRef = useRef(zoomToFit)
    zoomToFitAllRef.current = zoomToFit
    const hasAutoFramedRef = useRef(false)
    const shouldAutoFrame = autoFrameKey !== undefined
    const shouldAutoFrameRef = useRef(shouldAutoFrame)
    shouldAutoFrameRef.current = shouldAutoFrame

    const initialViewRef = useRef(initialView)
    initialViewRef.current = initialView
    const maybeAutoFrame = useCallback(() => {
        if (shouldAutoFrameRef.current && !hasAutoFramedRef.current) {
            hasAutoFramedRef.current = true
            // From "center", zoomToFit fits and leaves "fit", so the next F
            // centres at 100%.
            lastFrameModeRef.current = "center"
            const view = initialViewRef.current
            if (view) {
                // Same centre and zoom at any window size; lands at once.
                const vp = boardViewToViewport(view, containerSize.current, topInset)
                setView(vp, { animate: false })
                return
            }
            zoomToFitAllRef.current(undefined, undefined, undefined, { animate: false })
        }
    }, [containerSize, topInset, setView])

    const getBoardView = useCallback((viewport?: { x: number; y: number; scale: number }): BoardView => {
        // Until the first layout lands the opened view, the board sits at its
        // start: the view it is about to show is where the user is (#1029).
        const pending = shouldAutoFrameRef.current && !hasAutoFramedRef.current ? initialViewRef.current : undefined
        if (!viewport && pending) return pending
        const vp = viewport ?? { x: viewportX.value as number, y: viewportY.value as number, scale: viewportScale.value as number }
        return viewportToBoardView(vp, containerSize.current, topInset)
    }, [containerSize, topInset, viewportX, viewportY, viewportScale])

    // No assetRef probe: params are accurate from the drop-time probe, and the
    // pipeline output takes over after the first execute.
    const getImageNodeDisplaySize = useCallback((node: GraphNode): { width: number; height: number } => {
        const gpu = magerie.gpu
        const sessionEntry = nativeSessionsRef.current.get(node.id)
        if (sessionEntry) {
            const handle = magerie.canvas?.get(sessionEntry.session.canvasId)
            if (handle) return { width: handle.width, height: handle.height }
        }
        const texId = playbackStore?.getSnapshot().nodeOutputTextures.get(node.id)
        if (texId) {
            const size = gpu?.getTextureSize(texId)
            if (size) return size
        }
        const params = node.params as Record<string, unknown>
        return {
            width: (params.canvasWidth as number) ?? 1024,
            height: (params.canvasHeight as number) ?? 1024,
        }
    }, [playbackStore, nativeSessionsRef])

    // With the assetRef probe: a fresh doc may not have run the pipeline.
    const getImageNodeTextureSize = useCallback((node: GraphNode): { width: number; height: number } | undefined => {
        const gpu = magerie.gpu
        const sessionEntry = nativeSessionsRef.current.get(node.id)
        if (sessionEntry) {
            const handle = magerie.canvas?.get(sessionEntry.session.canvasId)
            if (handle) return { width: handle.width, height: handle.height }
        }
        // MUST return here: the fallback would probe the baked video as an
        // image.
        if (node.type === "flipbook") {
            const p = node.params as { width?: number; height?: number } | undefined
            if (p?.width && p?.height) return { width: p.width, height: p.height }
            return undefined
        }
        const texId = playbackStore?.getSnapshot().nodeOutputTextures.get(node.id)
        if (texId) {
            const size = gpu?.getTextureSize(texId)
            if (size) return size
        }
        const assetRef = (node.params as Record<string, unknown>)?.assetRef as string | undefined
        if (assetRef) return probeImageDimensions(assetRef, undefined, docContext?.readAsset)
        return undefined
    }, [playbackStore, docContext, nativeSessionsRef])

    // videoProxy: probed params (rotation-corrected); videoMonitor: its output
    // descriptor. Undefined until known.
    const getVideoNodeContentSize = useCallback((node: GraphNode): { width: number; height: number } | undefined => {
        if (node.type === "videoProxy" || node.type === "video") {
            const params = node.params as Record<string, unknown>
            const w = (params.width as number) ?? 0
            const h = (params.height as number) ?? 0
            if (w <= 0 || h <= 0) return undefined
            const rotation = (params.rotation as number) ?? 0
            const swap = rotation === 90 || rotation === 270
            return swap ? { width: h, height: w } : { width: w, height: h }
        }
        if (node.type === "videoMonitor") {
            const json = playbackStore?.getSnapshot().nodeVideoOutputs.get(node.id)
            if (!json) return undefined
            try {
                const desc = JSON.parse(json) as { width?: number; height?: number }
                if (typeof desc.width === "number" && typeof desc.height === "number"
                    && desc.width > 0 && desc.height > 0) {
                    return { width: desc.width, height: desc.height }
                }
            } catch {
            }
            return undefined
        }
        return undefined
    }, [playbackStore])

    // Code nodes fit to their source on both fit chords, anchored top-left so
    // the first line stays where the user reads.
    const collectCodeNodeFits = useCallback(() => {
        const fits: Array<{ nodeId: string; width: number; height: number; x: number; y: number }> = []
        const codeNodes = nodes.filter(n => CODE_FIT_NODE_TYPES.has(n.type) && selectedNodeIdsRef.current.has(n.id))
        for (const node of codeNodes) {
            const code = ((node.params as Record<string, unknown> | undefined)?.code as string | undefined) ?? ""
            const minSize = calculateNodeMinSize(node.type)
            const fitted = calculateCodeNodeFitSize(code, codeFontSize, minSize)
            if (!fitted) continue
            const nodeW = node.width ?? NODE_WIDTH
            const nodeH = node.height ?? NODE_HEIGHT
            if (fitted.width === nodeW && fitted.height === nodeH) continue
            fits.push({ nodeId: node.id, width: fitted.width, height: fitted.height, x: node.x, y: node.y })
        }
        const textNodes = nodes.filter(n => TEXT_FIT_NODE_TYPES.has(n.type) && selectedNodeIdsRef.current.has(n.id))
        for (const node of textNodes) {
            const text = ((node.params as Record<string, unknown> | undefined)?.text as string | undefined) ?? ""
            const minSize = calculateNodeMinSize(node.type)
            const fitted = calculateTextNodeFitSize(text, codeFontSize, minSize)
            if (!fitted) continue
            const nodeW = node.width ?? NODE_WIDTH
            const nodeH = node.height ?? NODE_HEIGHT
            if (fitted.width === nodeW && fitted.height === nodeH) continue
            fits.push({ nodeId: node.id, width: fitted.width, height: fitted.height, x: node.x, y: node.y })
        }
        return fits
    }, [nodes, selectedNodeIdsRef, codeFontSize])

    // Local-first, like handleNodeResizeEnd; the action records undo.
    const applyNodeFits = useCallback((
        fits: Array<{ nodeId: string; width: number; height: number; x: number; y: number }>,
        frameScales: ReadonlyArray<{ nodeId: string; scale: number }> = [],
    ) => {
        if (fits.length === 0 && frameScales.length === 0) return
        // One render and one edit: on LegacyRoot flushSync batches the local
        // update, the transition start and the history commit, and one
        // resizeNodes is one Cmd+Z. A Frame's scale rides in the same action.
        flushSync(() => {
            const byId = new Map(latestNodesRef.current.map(n => [n.id, n]))
            const rectOf = (n: GraphNode): NodeLiveRect => ({ x: n.x, y: n.y, width: n.width ?? NODE_WIDTH, height: n.height ?? NODE_HEIGHT })
            const tracks: NodeFitTrack[] = []
            const scales: Array<{ nodeId: string; scale: number; anchor: "center" }> = []
            for (const s of frameScales) {
                const n = byId.get(s.nodeId)
                const to = n && scaleVectorFrameLocal ? scaleVectorFrameLocal(s.nodeId, s.scale, "center") : null
                if (!n || !to) continue
                tracks.push({ nodeId: s.nodeId, from: rectOf(n), to, scaleContent: true })
                scales.push({ nodeId: s.nodeId, scale: s.scale, anchor: "center" })
            }
            for (const f of fits) {
                const n = byId.get(f.nodeId)
                if (n) tracks.push({ nodeId: f.nodeId, from: rectOf(n), to: { x: f.x, y: f.y, width: f.width, height: f.height } })
            }
            beginNodeFitTransition?.(tracks)
            if (fits.length === 0 && scales.length === 0) return
            if (fits.length > 0) setNodes(prev => {
                const byId = new Map(fits.map(f => [f.nodeId, f]))
                const next = prev.map(n => {
                    const f = byId.get(n.id)
                    return f ? { ...n, width: f.width, height: f.height, x: f.x, y: f.y } : n
                })
                latestNodesRef.current = next
                return next
            })
            emitAction({
                type: "resizeNodes",
                resizes: fits.map(f => ({ nodeId: f.nodeId, width: f.width, height: f.height, x: f.x, y: f.y })),
                ...(scales.length > 0 ? { scales } : {}),
            })
        })
    }, [emitAction, setNodes, latestNodesRef, beginNodeFitTransition, scaleVectorFrameLocal])

    // Removes the letterboxing; the texture keeps its on-screen size, anchored
    // at the node centre.
    const imageFitRatio = useCallback(() => {
        const fits: Array<{ nodeId: string; width: number; height: number; x: number; y: number }> = []

        const targetNodes = nodes.filter(n => FIT_CONTENT_NODE_TYPES.has(n.type) && selectedNodeIdsRef.current.has(n.id))
        for (const node of targetNodes) {
            const isVideo = node.type === "videoProxy" || node.type === "video" || node.type === "videoMonitor"
            const tex = isVideo ? getVideoNodeContentSize(node) : getImageNodeTextureSize(node)
            if (!tex || tex.width === 0 || tex.height === 0) continue
            const nodeW = node.width ?? NODE_WIDTH
            const nodeH = node.height ?? NODE_HEIGHT
            const fitted = computeFitRatioSize(nodeW, nodeH, tex.width, tex.height, node.type, fitChromeHeight(node.type))
            if (fitted.width === nodeW && fitted.height === nodeH) continue
            const newX = node.x + (nodeW - fitted.width) / 2
            const newY = node.y + (nodeH - fitted.height) / 2
            fits.push({ nodeId: node.id, width: fitted.width, height: fitted.height, x: newX, y: newY })
        }

        fits.push(...collectCodeNodeFits())
        applyNodeFits(fits)
    }, [nodes, selectedNodeIdsRef, getImageNodeTextureSize, getVideoNodeContentSize, collectCodeNodeFits, applyNodeFits])

    // 1:1 or 1:2 (convenient on high DPI; for canvas2d, whose texture is 2x,
    // that is the logical size). Centre-anchored. No max and a 1 px floor:
    // the point is the TRUE size, so neither the drag ceiling nor the per-type
    // minimum applies.
    const imageRealSize = useCallback(() => {
        const fits: Array<{ nodeId: string; width: number; height: number; x: number; y: number }> = []
        const frameScales: Array<{ nodeId: string; scale: number }> = []
        // A Frame's "texture" is its output: a Scale, not a resize.
        if (scaleVectorFrameLocal) {
            for (const node of nodes) {
                if (node.type !== "vectorFrame" || !selectedNodeIdsRef.current.has(node.id)) continue
                const out = rasterDimensions((node.params ?? {}) as unknown as VectorFrameParams)
                const currentW = node.width ?? NODE_WIDTH
                const currentH = node.height ?? NODE_HEIGHT
                const target = computeRealSizeToggle(currentW, currentH, out.w, out.h, {
                    minWidth: 1, minHeight: 1, maxWidth: Number.POSITIVE_INFINITY, maxHeight: Number.POSITIVE_INFINITY,
                })
                if (target.width === currentW) continue
                frameScales.push({ nodeId: node.id, scale: target.width / currentW })
            }
        }
        const targetNodes = nodes.filter(n => FIT_CONTENT_NODE_TYPES.has(n.type) && selectedNodeIdsRef.current.has(n.id))
        for (const node of targetNodes) {
            const isVideo = node.type === "videoProxy" || node.type === "video" || node.type === "videoMonitor"
            const size = isVideo ? getVideoNodeContentSize(node) : getImageNodeTextureSize(node)
            if (!size || size.width === 0 || size.height === 0) continue
            const currentW = node.width ?? NODE_WIDTH
            const currentH = node.height ?? NODE_HEIGHT
            // 1:1 is the content area; chrome is added back.
            const chromeH = fitChromeHeight(node.type)
            const target = computeRealSizeToggle(currentW, currentH - chromeH, size.width, size.height, {
                minWidth: 1,
                minHeight: 1,
                maxWidth: Number.POSITIVE_INFINITY,
                maxHeight: Number.POSITIVE_INFINITY,
            })
            const targetH = target.height + chromeH
            if (target.width === currentW && targetH === currentH) continue
            const newX = node.x + (currentW - target.width) / 2
            const newY = node.y + (currentH - targetH) / 2
            fits.push({ nodeId: node.id, width: target.width, height: targetH, x: newX, y: newY })
        }
        fits.push(...collectCodeNodeFits())
        applyNodeFits(fits, frameScales)
    }, [nodes, selectedNodeIdsRef, getImageNodeTextureSize, getVideoNodeContentSize, collectCodeNodeFits, applyNodeFits, scaleVectorFrameLocal])

    return {
        zoomToFit,
        frameToBounds,
        resetZoom,
        maybeAutoFrame,
        getBoardView,
        getImageNodeDisplaySize,
        imageFitRatio,
        imageRealSize,
    }
}
