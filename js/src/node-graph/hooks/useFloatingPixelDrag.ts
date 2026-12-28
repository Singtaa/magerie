// The V-key (Move tool) pixel drag: lift, drag, commit or cancel.
//   tryStartDrag: inside the selection, lift per-node pieces and cut the
//     sources; true means the caller consumes the pointer event.
//   endDrag: commit onto every Image node the pieces overlap; returns the
//     changes for the undo entry.
//   cancelDrag (Esc): restore the source layers.
// A cut is balanced by commit or cancel, both of which free the sources. The
// caller decides whether the V tool is active.

import { useState, useRef, useMemo, useCallback } from "react"
import {
    buildPerNodeMasks,
    makeNodeTransform,
    snapDragDeltaToCanvas,
    liftFromNodes,
    cutFromSources,
    restoreSources,
    releaseLiftedSources,
    commitFloatingBuffer,
    isInsideSelectionMask,
    isLassoPixelNodeType,
    type Selection,
    type SelectionMask,
    type LiftedSource,
    type FloatingOverlay,
    type GetActiveLayerTexture,
    type SetActiveLayerTexture,
    type CommitChange,
} from "../../lasso"
import type { GetNodeCanvasDims } from "../../lasso"
import type { GraphNode } from "../types"
import type { FloatingPixelDragCommitResult, FloatingPixelDragState, UseFloatingPixelDragDeps, UseFloatingPixelDragResult } from "./types"

export interface TryStartDragOpts {
    /** Alt at drag start: the source is not cut. */
    cloneMode?: boolean
}

export function useFloatingPixelDrag(deps: UseFloatingPixelDragDeps): UseFloatingPixelDragResult {
    // A ref for the [] handlers; the tick only re-renders the overlays.
    const stateRef = useRef<FloatingPixelDragState | null>(null)
    const [tick, setTick] = useState(0)
    const bumpTick = useCallback(() => setTick(t => t + 1), [])

    const depsRef = useRef(deps)
    depsRef.current = deps

    // HISTORY-CARRYING swaps only (the cut and commit's original restore push
    // no canvas entry), so the count is exactly the undo calls needed.
    const swapCountsRef = useRef<Map<string, number>>(new Map())
    const wrappedSetActiveLayerTexture = useCallback<SetActiveLayerTexture>((nodeId, newId, opts) => {
        if (opts?.history !== false) {
            swapCountsRef.current.set(nodeId, (swapCountsRef.current.get(nodeId) ?? 0) + 1)
        } else if (!swapCountsRef.current.has(nodeId)) {
            // Cut sources first in map order: the undo entry's scope follows
            // the first key (as in useLassoTransform).
            swapCountsRef.current.set(nodeId, 0)
        }
        depsRef.current.setActiveLayerTexture(nodeId, newId, opts)
    }, [])

    const tryStartDrag = useCallback((worldX: number, worldY: number, opts?: TryStartDragOpts): boolean => {
        if (stateRef.current) return false
        const d = depsRef.current
        const selection = d.getSelection()
        if (!selection) return false
        const mask = d.getSelectionMask()
        if (!mask || !isInsideSelectionMask(mask, worldX, worldY)) return false

        // A selection over no Image node is a MARQUEE-ONLY move: the ants
        // follow and commit translates the selection.
        const nodes = d.getNodes()
        const perNodeMasks = buildPerNodeMasks(selection, nodes, d.getNodeCanvasDims)
        let sources: LiftedSource[] = []
        if (perNodeMasks.length > 0) {
            const transforms = new Map<string, ReturnType<typeof makeNodeTransform>>()
            for (const m of perNodeMasks) {
                const node = nodes.find(n => n.id === m.nodeId)
                if (!node) continue
                const dims = d.getNodeCanvasDims(node)
                if (!dims) continue
                transforms.set(m.nodeId, makeNodeTransform(node, dims))
            }
            sources = liftFromNodes(perNodeMasks, transforms, d.getActiveLayerTexture)
        }

        // The cut is HISTORY-FREE (no entry, no redo clear): commit's install
        // records the gesture. Clone and marquee-only skip it.
        swapCountsRef.current = new Map()
        const cloneMode = opts?.cloneMode === true
        if (!cloneMode && sources.length > 0) {
            cutFromSources(sources, wrappedSetActiveLayerTexture)
        }

        stateRef.current = {
            sources,
            startWorld: { x: worldX, y: worldY },
            dragWorldDelta: { x: 0, y: 0 },
            cloneMode,
        }
        bumpTick()
        return true
    }, [bumpTick, wrappedSetActiveLayerTexture])

    const updateDrag = useCallback((worldX: number, worldY: number) => {
        const s = stateRef.current
        if (!s) return
        // Floor each canvas position, then subtract (Aseprite / Krita), not
        // round the difference: the delta depends only on the cursor's pixel,
        // wherever the drag began.
        const rawDelta = { x: worldX - s.startWorld.x, y: worldY - s.startWorld.y }
        const firstSource = s.sources[0]
        s.dragWorldDelta = firstSource
            ? snapDragDeltaToCanvas(rawDelta, firstSource.sourceTransform, s.startWorld)
            : { x: Math.round(rawDelta.x), y: Math.round(rawDelta.y) }
        bumpTick()
    }, [bumpTick])

    const endDrag = useCallback((_worldX: number, _worldY: number): FloatingPixelDragCommitResult | null => {
        const s = stateRef.current
        if (!s) return null
        // updateDrag's snapped delta, not the pointer-up coords: a sub-pixel
        // move before the up could snap elsewhere and jump the preview.
        // worldX/Y are ignored.

        const d = depsRef.current
        const changes = commitFloatingBuffer(
            s.sources,
            s.dragWorldDelta,
            d.getNodes(),
            d.getNodeCanvasDims,
            d.getActiveLayerTexture,
            wrappedSetActiveLayerTexture,
        )
        releaseLiftedSources(s.sources)
        stateRef.current = null
        bumpTick()
        const swapCountsByNodeId: ReadonlyMap<string, number> = swapCountsRef.current
        swapCountsRef.current = new Map()
        return { changes, swapCountsByNodeId }
    }, [bumpTick, wrappedSetActiveLayerTexture])

    const cancelDrag = useCallback(() => {
        const s = stateRef.current
        if (!s) return
        const d = depsRef.current
        // Cut and restore are both history-free, so the canvas stacks leave
        // a cancelled drag exactly as they came. Clone mode cut nothing.
        if (!s.cloneMode) {
            restoreSources(s.sources, d.setActiveLayerTexture)
        }
        releaseLiftedSources(s.sources)
        stateRef.current = null
        swapCountsRef.current = new Map()
        bumpTick()
    }, [bumpTick])

    // Every overlay goes to every pixel-target node, whose overflow:hidden
    // clips it: cheaper than per-tick AABB tests.
    const floatingOverlaysByNodeId = useMemo<ReadonlyMap<string, FloatingOverlay[]>>(() => {
        const map = new Map<string, FloatingOverlay[]>()
        const s = stateRef.current
        if (!s) return map
        const overlays: FloatingOverlay[] = s.sources.map(src => ({
            liftedTextureId: src.liftedTextureId,
            canvasW: src.canvasW,
            canvasH: src.canvasH,
            sourceTransform: src.sourceTransform,
            dragWorldDelta: s.dragWorldDelta,
        }))
        for (const node of depsRef.current.getNodes()) {
            if (!isLassoPixelNodeType(node.type)) continue
            if (node.instanceOf) continue
            if (node.hidden) continue
            map.set(node.id, overlays)
        }
        return map
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tick])

    const isDragging = stateRef.current !== null
    const dragWorldDelta = stateRef.current?.dragWorldDelta ?? ZERO_DELTA
    const cloneMode = stateRef.current?.cloneMode ?? false

    return {
        isDragging,
        dragWorldDelta,
        floatingOverlaysByNodeId,
        tryStartDrag,
        updateDrag,
        endDrag,
        cancelDrag,
        debugState: {
            isDragging,
            sourceCount: stateRef.current?.sources.length ?? 0,
            dragDeltaX: dragWorldDelta.x,
            dragDeltaY: dragWorldDelta.y,
            cloneMode,
        },
    }
}

const ZERO_DELTA = { x: 0, y: 0 }
