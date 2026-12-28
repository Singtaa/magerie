// Cmd/Ctrl + drag on an image node moves one layer's CONTENT: the topmost
// layer with a visible pixel under the pointer. Whole-pixel moves (no
// resampling), previewed by rewriting the layer texture in place, committed as
// ONE paint-history step in the node's paint scope.
//
// The moved layer becomes selected on commit, so a click with no drag leaves
// selection alone and React state changes only at the end. Selection has no
// undo entry, so undoing the move leaves the layer selected.
//
// Pixels pushed past the canvas edge are cropped on release (no off-canvas
// storage).

import { useCallback, useRef } from "react"
import type { MutableRefObject } from "react"
import type { ActionLog, Action, ActionKind } from "../../actions"
import type { Layer } from "../../nodes"
import type { GraphNode } from "../types"
import { makeNodeTransform, worldToCanvas } from "../../lasso"
import type { NodeTransform } from "../../lasso"
import { isImageUpstreamDriven } from "../imageNodeMode"
import { engineKey } from "./paintCompositing"
import type { LayerStack } from "./usePaintingLayerOps"
import type { LayerContentDrag, UseLayerContentDragOptions } from "./types"

/** Of 255: a faint wash grabs its layer; a soft brush's near-zero fringe
 *  does not. */
export const LAYER_PICK_MIN_ALPHA = 8

interface ActiveDrag {
    nodeId: string
    layerId: string | null
    canvasId: string
    /** Written in place during the preview. */
    layerTextureId: string
    /** Pre-gesture pixels. Owned here. */
    originalTextureId: string
    /** A filtered layer shows its RAW pixels for the drag: the filter output
     *  would sit still while they move. */
    rawShownLayerId: string | null
    width: number
    height: number
    transform: NodeTransform
    startCanvas: { x: number; y: number }
    dx: number
    dy: number
}

function layerShows(layer: Layer | null): boolean {
    if (!layer) return true
    return layer.visible && layer.opacity > 0 && !layer.locked
}

/** 0-255, through a 1x1 scratch texture. */
function sampleAlpha(scratch: string, textureId: string, x: number, y: number): number {
    const gpu = magerie.gpu
    if (!gpu) return 0
    gpu.clearTexture(scratch, 0, 0, 0, 0)
    gpu.blitTexture(scratch, textureId, 0, 0, x, y, 1, 1, 0, 1.0)
    const rb = gpu.readbackTexture(scratch)
    return rb?.data[3] ?? 0
}

/** Index into `stack.layers` (top first), or -1. Hidden, zero-opacity and
 *  locked layers are looked through; a clipping layer shows only where its
 *  base has alpha too. */
export function pickLayerAt(stack: LayerStack, x: number, y: number): number {
    const gpu = magerie.gpu
    if (!gpu) return -1
    const scratch = gpu.createBlankTexture(1, 1, 0, 0, 0, 0)
    if (!scratch) return -1
    try {
        const alphaAt = new Map<number, number>()
        const alpha = (i: number): number => {
            let a = alphaAt.get(i)
            if (a === undefined) {
                a = sampleAlpha(scratch, stack.layers[i].textureId, x, y)
                alphaAt.set(i, a)
            }
            return a
        }
        for (let i = 0; i < stack.layers.length; i++) {
            const entry = stack.layers[i]
            if (!layerShows(entry.layer)) continue
            if (alpha(i) < LAYER_PICK_MIN_ALPHA) continue
            if (entry.layer?.clippingMask) {
                let base = i + 1
                while (base < stack.layers.length && stack.layers[base].layer?.clippingMask) base++
                if (base >= stack.layers.length) continue
                const baseLayer = stack.layers[base].layer
                if (baseLayer && !baseLayer.visible) continue
                if (alpha(base) < LAYER_PICK_MIN_ALPHA) continue
            }
            return i
        }
        return -1
    } finally {
        gpu.releaseTexture(scratch)
    }
}

export function useLayerContentDrag(options: UseLayerContentDragOptions): LayerContentDrag {
    const optionsRef = useRef(options)
    optionsRef.current = options
    const activeRef = useRef<ActiveDrag | null>(null)

    // GPU only: no history, no pipeline run, no React render per move.
    const writePreview = useCallback((d: ActiveDrag): void => {
        const gpu = magerie.gpu
        const handle = magerie.canvas?.get(d.canvasId)
        if (!gpu || !handle) return
        gpu.clearTexture(d.layerTextureId, 0, 0, 0, 0)
        gpu.blitTexture(d.layerTextureId, d.originalTextureId, d.dx, d.dy, 0, 0, d.width, d.height, 0, 1.0)
        handle.markCompositeDirty()
        const composite = handle.compositeTextureId()
        const el = magerie.findElementByTestId(`playback-image-${d.nodeId}`) as
            unknown as { setTextureId?: (id: string) => void } | null
        if (el?.setTextureId && composite) el.setTextureId(composite)
    }, [])

    const begin = useCallback((nodeId: string, screenX: number, screenY: number): boolean => {
        if (activeRef.current) return false
        const o = optionsRef.current
        const node = o.latestNodesRef.current.find(n => n.id === nodeId)
        if (!node || node.type !== "image" || node.instanceOf) return false
        // A locked or wired node shows pipeline output, not its layers.
        if ((node.params as { locked?: boolean } | undefined)?.locked) return false
        if (isImageUpstreamDriven(node, o.latestConnectionsRef.current)) return false
        const gpu = magerie.gpu
        if (!gpu) return false
        const stack = o.getLayerStack(nodeId)
        if (!stack || stack.layers.length === 0) return false
        const transform = makeNodeTransform(node, { w: stack.width, h: stack.height })
        const world = o.screenToWorld(screenX, screenY)
        const c = worldToCanvas(world.x, world.y, transform)
        const px = Math.floor(c.x)
        const py = Math.floor(c.y)
        if (px < 0 || py < 0 || px >= stack.width || py >= stack.height) return false
        const picked = pickLayerAt(stack, px, py)
        if (picked < 0) return false
        const entry = stack.layers[picked]
        const originalTextureId = gpu.copyTexture(entry.textureId)
        if (!originalTextureId) return false
        const rawShownLayerId = entry.layer?.filterNodeId ? entry.nativeLayerId : null
        if (rawShownLayerId) magerie.canvas?.get(stack.canvasId)?.setLayerDisplayTexture(rawShownLayerId, entry.textureId)
        activeRef.current = {
            nodeId,
            layerId: entry.layerId,
            canvasId: stack.canvasId,
            layerTextureId: entry.textureId,
            originalTextureId,
            rawShownLayerId,
            width: stack.width,
            height: stack.height,
            transform,
            startCanvas: c,
            dx: 0,
            dy: 0,
        }
        return true
    }, [])

    const move = useCallback((screenX: number, screenY: number): void => {
        const d = activeRef.current
        if (!d) return
        const world = optionsRef.current.screenToWorld(screenX, screenY)
        const c = worldToCanvas(world.x, world.y, d.transform)
        const dx = Math.round(c.x - d.startCanvas.x)
        const dy = Math.round(c.y - d.startCanvas.y)
        if (dx === d.dx && dy === d.dy) return
        d.dx = dx
        d.dy = dy
        writePreview(d)
    }, [writePreview])

    const end = useCallback((): boolean => {
        const d = activeRef.current
        if (!d) return false
        activeRef.current = null
        const gpu = magerie.gpu
        if (!gpu) return true
        if (d.dx !== 0 || d.dy !== 0) {
            const o = optionsRef.current
            // Restore the original (history-free) so the one history write
            // below snapshots the PRE-gesture state as its undo.
            const moved = gpu.copyTexture(d.layerTextureId)
            d.dx = 0
            d.dy = 0
            writePreview(d)
            if (moved) {
                o.setLayerTexture(d.nodeId, d.layerId, moved)
                gpu.releaseTexture(moved)
                o.actionLog.append(o.buildPaintAction(d.nodeId, [engineKey(d.nodeId, d.layerId)], "Move layer", "layer-move"))
                if (d.layerId) o.selectLayer(d.nodeId, d.layerId)
            }
        }
        // Moved: the filter's output for the moved pixels replaces the raw view
        // when the pipeline delivers it. Not moved: back to the filter now.
        else if (d.rawShownLayerId) magerie.canvas?.get(d.canvasId)?.setLayerDisplayTexture(d.rawShownLayerId, "")
        gpu.releaseTexture(d.originalTextureId)
        return true
    }, [writePreview])

    const isActive = useCallback((): boolean => activeRef.current !== null, [])

    return { begin, move, end, isActive }
}
