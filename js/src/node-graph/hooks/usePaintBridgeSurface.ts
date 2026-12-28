// Paint surface for MCP agent strokes: the usePainting trio plus paint-target
// geometry for useGraphCommandBridge. getPaintTarget uses the SAME helpers as
// the stamp plan (resolveNodeTexture + nodePaintableSize +
// computeContainTransform), so agent coordinates (mcp/paint.ts) can't drift
// from where dabs land. Flipbooks: strokes land on the ACTIVE frame, and
// selectPaintFrame asks the node (useFlipbookFrames) to switch or add one, so
// undo, the float gate and the frame activator stay the node's.

import { useCallback, useMemo } from "react"
import type { MutableRefObject } from "react"
import type { GraphNode } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import { nodePaintableSize } from "../flipbookLayout"
import { computeContainTransform } from "../imageContainTransform"
import { executeHeadlessFloodFill } from "../colorDropFill"
import type { BrushSettings } from "../../brush"
import { getFlipbookSessions } from "../../canvas"
import type { FlipbookAction } from "../types"
import type { UsePaintingResult } from "./types"

/** What selectPaintFrame did: the frame now receiving strokes. */
export type PaintFrameResult =
    | { ok: true; index: number; count: number; added: boolean }
    | { ok: false; error: string }

export interface PaintBridgeSurface {
    beginStroke: (containerX: number, containerY: number, pressure: number, viewportScale: number, tiltX?: number, tiltY?: number, timestamp?: number, pointerType?: string, settingsOverride?: BrushSettings) => void
    continueStroke: (containerX: number, containerY: number, pressure: number, tiltX?: number, tiltY?: number) => boolean
    endStroke: () => boolean
    beginSurfaceStroke: UsePaintingResult["beginSurfaceStroke"]
    getBrushSettings: () => BrushSettings
    subscribeBrushSettings: (listener: () => void) => () => void
    continueSurfaceStroke: (x: number, y: number, pressure: number, tiltX?: number, tiltY?: number, timestamp?: number, injected?: boolean) => boolean
    /** Fold the strokes between these into ONE undo entry (fills expand to
     *  many strokes). */
    beginPaintGroup: () => void
    endPaintGroup: (label: string) => number
    getPaintTarget: (nodeId: string) => { texId?: string; texW: number; texH: number; scale: number; offsetX: number; offsetY: number } | null
    floodFillPaint: (nodeId: string, seedX: number, seedY: number, color: { r: number; g: number; b: number }, threshold: number) => { ok: boolean; error?: string }
    /** Flipbook: make frame `index` (or a new blank frame after the active
     *  one) the one strokes land on. */
    selectPaintFrame: (nodeId: string, frame: number | "new") => PaintFrameResult
}

export function usePaintBridgeSurface(args: {
    latestNodesRef: MutableRefObject<GraphNode[]>
    resolveNodeTexture: (node: GraphNode, layerId?: string) => { texId: string | undefined; texW: number; texH: number }
    beginStroke: PaintBridgeSurface["beginStroke"]
    continueStroke: (containerX: number, containerY: number, pressure: number, modifiers?: { shift: boolean }, tiltX?: number, tiltY?: number, timestamp?: number, rawX?: number, rawY?: number, injected?: boolean) => boolean
    continueAgentStroke: UsePaintingResult["continueAgentStroke"]
    endStroke: () => boolean
    beginSurfaceStroke: UsePaintingResult["beginSurfaceStroke"]
    getBrushSettings: () => BrushSettings
    subscribeBrushSettings: (listener: () => void) => () => void
    /** Group strokes into ONE undo entry (fills expand to many strokes). */
    beginPaintGroup: () => void
    endPaintGroup: (label: string) => number
    /** Live session composite (recomputed on read), or undefined before a
     *  session exists. The paint result thumbnails THIS: resolveNodeTexture's
     *  no-layer branch returns the cached PIPELINE output, stale white on the
     *  first paint of a fresh node. */
    getLiveComposite: (nodeId: string) => string | undefined
    getColorDropTarget: (nodeId: string) => { layerTextureId: string; layerId: string | null; canvasW: number; canvasH: number; alphaLock: boolean } | null
    commitColorDropFill: (nodeId: string, finalTextureId: string) => void
    /** Active lasso mask for a node: "" = no selection, null = selection
     *  active but excludes this node (refuse), mask id otherwise. */
    getLassoMaskFor: (node: GraphNode, canvasW: number, canvasH: number) => string | null | ""
    /** The Flipbook's own frame-op dispatch (useFlipbookFrames). */
    flipbookAction: (nodeId: string, action: FlipbookAction) => void
}): PaintBridgeSurface {
    const { latestNodesRef, resolveNodeTexture, beginStroke, continueStroke, continueAgentStroke, endStroke, beginSurfaceStroke, getBrushSettings, subscribeBrushSettings, beginPaintGroup, endPaintGroup, getLiveComposite, getColorDropTarget, commitColorDropFill, getLassoMaskFor, flipbookAction } = args
    const getPaintTarget = useCallback((nodeId: string) => {
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node) return null
        if (node.type === "flipbook") {
            // Every frame shares the store's canvas size; strokes land on the
            // active frame, whose session is registered under the node id
            // (so getLiveComposite reads the active frame). An instance does
            // not paint (usePainting's paintable set skips it too).
            const store = node.instanceOf ? undefined : getFlipbookSessions(nodeId)
            if (!store || !store.width || !store.height) return null
            const area = nodePaintableSize(node.type, node.width ?? NODE_WIDTH, node.height ?? NODE_HEIGHT)
            const tx = computeContainTransform(area.w, area.h, store.width, store.height)
            return { texId: getLiveComposite(nodeId), texW: store.width, texH: store.height, scale: tx.scale, offsetX: tx.offsetX, offsetY: tx.offsetY }
        }
        if (node.type !== "image") return null
        const { texId, texW, texH } = resolveNodeTexture(node)
        if (!texW || !texH) return null
        const area = nodePaintableSize(node.type, node.width ?? NODE_WIDTH, node.height ?? NODE_HEIGHT)
        const tx = computeContainTransform(area.w, area.h, texW, texH)
        // The LIVE composite: the pipeline fallback is stale on a first paint
        // (see getLiveComposite).
        const live = getLiveComposite(nodeId)
        return { texId: live || texId, texW, texH, scale: tx.scale, offsetX: tx.offsetX, offsetY: tx.offsetY }
    }, [latestNodesRef, resolveNodeTexture, getLiveComposite])
    const floodFillPaint = useCallback((nodeId: string, seedX: number, seedY: number, color: { r: number; g: number; b: number }, threshold: number) => {
        const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
        if (!gpu) return { ok: false, error: "Flood fill needs the GPU (unavailable in this build)." }
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node || node.type !== "image") return { ok: false, error: "Flood fill targets image nodes." }
        const target = getColorDropTarget(nodeId)
        if (!target) return { ok: false, error: "Node not fillable (locked layer, instance, or no canvas)." }
        const lasso = getLassoMaskFor(node, target.canvasW, target.canvasH)
        if (lasso === null) return { ok: false, error: "The active selection does not overlap this node." }
        const final = executeHeadlessFloodFill(gpu, {
            layerTextureId: target.layerTextureId,
            canvasW: target.canvasW, canvasH: target.canvasH,
            seedX, seedY, color, threshold,
            alphaLock: target.alphaLock,
            lassoMaskId: lasso === "" ? null : lasso,
        })
        if (!final) return { ok: false, error: "Flood-fill compute failed (GPU kernels unavailable)." }
        commitColorDropFill(nodeId, final)
        gpu.releaseTexture(final)
        return { ok: true }
    }, [latestNodesRef, getColorDropTarget, commitColorDropFill, getLassoMaskFor])
    const selectPaintFrame = useCallback((nodeId: string, frame: number | "new"): PaintFrameResult => {
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node || node.type !== "flipbook") return { ok: false, error: "frame applies to Flipbook nodes only." }
        const store = getFlipbookSessions(nodeId)
        const frames = ((node.params ?? {}) as { frames?: Array<{ id: string }> }).frames ?? []
        if (!store || frames.length === 0) return { ok: false, error: "The Flipbook has no frame canvases yet. Retry in a moment." }
        // The node refuses frame ops while pixels float (a lasso Transform or
        // a V-drag): a flip would move the session under the float.
        const busy = "The Flipbook did not change frames: pixels are floating on it (a lasso Transform or a V-drag). Retry when the user has committed it."
        if (frame === "new") {
            const known = new Set(frames.map(f => f.id))
            const activeIdx = Math.max(0, frames.findIndex(f => f.id === store.activeFrameId))
            flipbookAction(nodeId, { type: "addFrame", mode: "blank" })
            const now = store.activeFrameId
            if (!now || known.has(now)) return { ok: false, error: busy }
            return { ok: true, index: activeIdx + 1, count: frames.length + 1, added: true }
        }
        if (!Number.isInteger(frame) || frame < 0 || frame >= frames.length) {
            return { ok: false, error: `Frame ${String(frame)} is out of range: this Flipbook has ${frames.length} frame(s), 0..${frames.length - 1}. Use "new" to add one.` }
        }
        flipbookAction(nodeId, { type: "selectFrame", index: frame })
        if (store.activeFrameId !== frames[frame].id) return { ok: false, error: busy }
        return { ok: true, index: frame, count: frames.length, added: false }
    }, [latestNodesRef, flipbookAction])

    return useMemo(() => ({
        beginStroke,
        continueStroke: continueAgentStroke,
        endStroke,
        beginSurfaceStroke,
        getBrushSettings,
        subscribeBrushSettings,
        // Window points: the live pointer's offset is 0.
        continueSurfaceStroke: (x: number, y: number, pressure: number, tiltX?: number, tiltY?: number, timestamp?: number, injected?: boolean) =>
            continueStroke(x, y, pressure, undefined, tiltX, tiltY, timestamp, x, y, injected),
        beginPaintGroup,
        endPaintGroup,
        getPaintTarget,
        floodFillPaint,
        selectPaintFrame,
    }), [beginStroke, continueStroke, continueAgentStroke, endStroke, beginSurfaceStroke, getBrushSettings, subscribeBrushSettings, beginPaintGroup, endPaintGroup, getPaintTarget, floodFillPaint, selectPaintFrame])
}
