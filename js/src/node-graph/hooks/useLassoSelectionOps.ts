// Invert, Delete-pixels and the selection context menu. The menu builder is
// used by both the root right-click and handleNodeContextMenu, so the
// selection menu wins wherever the click lands inside the ants.

import { useCallback, useMemo, useRef } from "react"
import type { MutableRefObject } from "react"
import type { GraphNode } from "../../graph-model"
import type { ContextMenuItem, ImageAction } from "../types"
import {
    buildInvertedOps,
    canInvertSelection,
    deleteSelectionContents,
    getClipPolygonsForSelection,
    hasSelection,
    isInsideSelectionMask,
} from "../../lasso"
import type {
    GetActiveLayerTexture,
    GetNodeCanvasDims,
    Selection,
    SelectionMask,
    SetActiveLayerTexture,
    Transformation,
} from "../../lasso"
import { flipTransformation, getPixelClipboard, rotateTransformation } from "../../lasso"
import { isInpaintAvailable } from "../../nodes"
import {
    selectionFillTargetNodeIds,
    selectionMenuItems,
    selectionPixelTargetNodeIds,
    transformMenuItems,
} from "../selectionContextMenu"
import type { UseLassoSelectionOpsOptions, UseLassoSelectionOpsResult } from "./types"

export function useLassoSelectionOps(options: UseLassoSelectionOpsOptions): UseLassoSelectionOpsResult {
    const optionsRef = useRef(options)
    optionsRef.current = options

    // Invert BAKES the complement as a fixed world-space shape: the overlapped
    // node canvas extent with the drawn region as a hole. No `inverted` flag:
    // it would re-resolve against LIVE node positions, so moving the node
    // dragged the outer boundary along.
    //
    // Reversal is Cmd+Z, not a second invert: the baked outer edge sits on the
    // node boundary, so canInvertSelection blocks a re-invert. Each invert
    // bakes once from the pristine drawn ops, so quantization drift can't
    // accumulate.
    const handleInvertLassoKey = useCallback(() => {
        const opts = optionsRef.current
        if (opts.lassoTransformRef.current.isActive) return
        if (opts.floatingPixelDragRef.current.isDragging) return
        const prev = opts.lassoSelectionRef.current
        if (!prev) return
        // Over empty board there's no region to complement.
        if (!canInvertSelection(prev, opts.latestNodesRef.current, opts.getNodeCanvasDims)) return
        // buildInvertedOps embeds the clip polygons as ops: self-contained and
        // exact, no marching-squares round-trip.
        const clipPolys = getClipPolygonsForSelection(prev, opts.latestNodesRef.current, opts.getNodeCanvasDims)
        const bakedOps = buildInvertedOps(prev.ops.filter(op => op.polygon.length >= 3), clipPolys)
        const baked: Selection | null = bakedOps.length > 0 ? { version: prev.version + 1, ops: bakedOps } : null
        opts.setLassoSelection(baked)
        opts.recordLassoChangeRef.current(prev, baked, "Invert selection")
    }, [])

    // One undo entry on the V-drag stack.
    const deleteLassoSelection = useCallback((): boolean => {
        const opts = optionsRef.current
        const sel = opts.lassoSelectionRef.current
        if (!sel) return false
        if (opts.lassoTransformRef.current.isActive) return false
        if (opts.floatingPixelDragRef.current.isDragging) return false
        const result = deleteSelectionContents(
            sel,
            opts.latestNodesRef.current,
            opts.getNodeCanvasDims,
            opts.getActiveLayerTexture,
            opts.setActiveLayerTexture,
        )
        if (result.swapCountsByNodeId.size === 0) return false
        // The selection is unchanged; recorded for symmetry with V-drag undo.
        opts.recordVDragUndo(result.swapCountsByNodeId, sel)
        return true
    }, [])

    const getSelectionMenuItems = useCallback((screenPos: { x: number; y: number }): ContextMenuItem[] | null => {
        const opts = optionsRef.current
        const sel = opts.lassoSelectionRef.current
        // Free Transform gets its own menu anywhere, like Photoshop: the piece
        // is modal, so a right-click can only mean it. Each item is one
        // transform-local undo step.
        const transform = opts.lassoTransformRef.current
        if (transform.isActive) {
            const step = (edit: (t: Transformation) => Transformation) => () => {
                const lt = optionsRef.current.lassoTransformRef.current
                const before = lt.transformation
                if (!lt.isActive || !before) return
                lt.setTransformation(edit(before))
                lt.commitGesture(before)
            }
            return transformMenuItems({
                flipHorizontal: step(t => flipTransformation(t, "horizontal")),
                flipVertical: step(t => flipTransformation(t, "vertical")),
                rotate90: step(t => rotateTransformation(t, Math.PI / 2)),
            })
        }
        if (!sel || !hasSelection(sel)) return null
        // The async fill has no self-gate against V-drag's commit, so the menu
        // stays closed mid-drag.
        if (opts.floatingPixelDragRef.current.isDragging) return null
        const mask = opts.lassoSelectionMaskRef.current
        if (!mask) return null
        // Through the NodeGraph element's screen rect, as NodeGraph's V-drag
        // yield predicate does.
        const rect = magerie.findElementByTestId("node-graph")?.getScreenRect?.()
        if (!rect) return null
        const wp = opts.screenToWorld(screenPos.x - rect.x, screenPos.y - rect.y)
        if (!isInsideSelectionMask(mask, wp.x, wp.y)) return null

        const nodes = opts.latestNodesRef.current
        return selectionMenuItems({
            inpaintAvailable: isInpaintAvailable(),
            fillTargetNodeIds: selectionFillTargetNodeIds(sel, nodes, opts.getNodeCanvasDims),
            pixelTargetNodeIds: selectionPixelTargetNodeIds(sel, nodes, opts.getNodeCanvasDims),
            canPastePixels: getPixelClipboard() !== null,
            canInvert: canInvertSelection(sel, nodes, opts.getNodeCanvasDims),
            copyPixels: () => { optionsRef.current.copyLassoPixels() },
            cutPixels: () => { optionsRef.current.cutLassoPixels() },
            pastePixels: () => { optionsRef.current.pastePixels() },
            // Fills every overlapped Image node, as Delete / V-drag do. Each
            // fill is its own paint action (independent async predictions), so
            // Cmd+Z steps per node.
            runContentAwareFill: ids => {
                for (const id of ids) {
                    optionsRef.current.handleImageAction(id, { type: "contentAwareFill" })
                }
            },
            invertSelection: handleInvertLassoKey,
            deletePixels: () => { deleteLassoSelection() },
            deselect: () => {
                const o = optionsRef.current
                const prev = o.lassoSelectionRef.current
                if (!prev) return
                o.setLassoSelection(null)
                // Undoable, as NodeGraph's Cmd+D.
                o.recordLassoChangeRef.current(prev, null, "Deselect")
            },
        })
    }, [handleInvertLassoKey, deleteLassoSelection])

    return useMemo(
        () => ({ handleInvertLassoKey, deleteLassoSelection, getSelectionMenuItems }),
        [handleInvertLassoKey, deleteLassoSelection, getSelectionMenuItems],
    )
}
