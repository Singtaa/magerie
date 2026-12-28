// Cmd+C / Cmd+X / Cmd+V for the pixels under a lasso, on Image and Flipbook
// nodes.
//
// The CLIPBOARD decides what paste does, never the selection: after Cmd+C on
// nodes they are still selected, and Cmd+V must duplicate them.
//
//   copy/cut - a lasso selection wins over node copy.
//   paste    - a non-empty pixel clipboard pastes floating; otherwise
//              usePasteNodes' ladder runs.
//
// Paste enters Transform with a synthetic lifted source, so it gets Cmd+T's
// handles, Enter and Esc, with no parallel commit path.
//
// Target: an explicit id (node-menu Paste), else the one selected pixel node,
// else a new Image node.
// Within the chosen node the piece lands in place when the copied region
// still overlaps it, centred on it otherwise.
//
// Size is kept in WORLD space (resampled across canvas resolutions), as
// V-drag and Transform do; not Photoshop's pixel-preserving paste.

import { useCallback, useRef } from "react"
import type { MutableRefObject } from "react"
import type { GraphNode } from "../../graph-model"
import {
    copySelectionPixels,
    deleteSelectionContents,
    getPixelClipboard,
    makeNodeTransform,
    pastedBbox,
    pastedSelectionFromEntry,
    pastedSourceFromEntry,
    publishTextureToOSClipboard,
    resolvePastePosition,
    setPixelClipboard,
    hasSelection,
    isLassoPixelNodeType,
} from "../../lasso"
import type {
    GetActiveLayerTexture,
    GetNodeCanvasDims,
    LiftedSource,
    OpsBbox,
    PixelClipboardEntry,
    Selection,
    SetActiveLayerTexture,
} from "../../lasso"
import type { UseLassoPixelClipboardOptions, UseLassoPixelClipboardResult } from "./types"

export function useLassoPixelClipboard(
    options: UseLassoPixelClipboardOptions,
): UseLassoPixelClipboardResult {
    const optionsRef = useRef(options)
    optionsRef.current = options

    // A paste and a Cmd+T undo differently.
    const pendingPasteRef = useRef(false)
    const pendingPasteSelectionBeforeRef = useRef<Selection | null>(null)

    const opsBlocked = useCallback((): boolean => {
        const o = optionsRef.current
        return o.lassoTransformRef.current.isActive || o.floatingPixelDragRef.current.isDragging
    }, [])

    const inPixelContext = useCallback((): boolean => {
        const sel = optionsRef.current.lassoSelectionRef.current
        return !!sel && hasSelection(sel)
    }, [])

    const canPastePixels = useCallback((): boolean => getPixelClipboard() !== null, [])

    const copyLassoPixels = useCallback((): boolean => {
        if (!inPixelContext()) return false
        // CONSUME it: node copy writes "" to the OS clipboard and so discards
        // the pixel clipboard, typically mid floating paste.
        if (opsBlocked()) return true
        const o = optionsRef.current
        const entry = copySelectionPixels(
            o.lassoSelectionRef.current,
            o.latestNodesRef.current,
            o.getNodeCanvasDims,
            o.getActiveLayerTexture,
        )
        if (!entry) return false
        // FIRST: setPixelClipboard records the bumped change count, so our own
        // publish does not look like an external copy.
        publishTextureToOSClipboard(entry.textureId)
        setPixelClipboard(entry)
        return true
    }, [inPixelContext, opsBlocked])

    const cutLassoPixels = useCallback((): boolean => {
        const o = optionsRef.current
        const selectionBefore = o.lassoSelectionRef.current
        if (opsBlocked()) return copyLassoPixels()
        if (!copyLassoPixels()) return false
        // Backspace's action, so a cut undoes like a delete.
        const result = deleteSelectionContents(
            selectionBefore,
            o.latestNodesRef.current,
            o.getNodeCanvasDims,
            o.getActiveLayerTexture,
            o.setActiveLayerTexture,
        )
        if (result.swapCountsByNodeId.size > 0) {
            o.recordVDragUndo(result.swapCountsByNodeId, selectionBefore)
        }
        return true
    }, [copyLassoPixels, opsBlocked])

    const pastePixels = useCallback((targetNodeId?: string): boolean => {
        const entry = getPixelClipboard()
        if (!entry) return false
        const o = optionsRef.current
        // Consumed, not passed on: the ladder would re-import the PNG this
        // copy published as a new Image node.
        if (opsBlocked()) return true

        const selectedIds = o.selectedNodeIdsRef.current
        const candidateId = targetNodeId
            ?? (selectedIds.size === 1 ? selectedIds.values().next().value as string : undefined)
        let target: GraphNode | null = null
        if (candidateId) {
            const node = o.latestNodesRef.current.find(n => n.id === candidateId) ?? null
            if (node && isLassoPixelNodeType(node.type) && !node.instanceOf && !node.hidden) {
                target = node
            }
        }
        if (!target) return o.pasteAsNewImageNode(entry)

        const dims = o.getNodeCanvasDims(target)
        if (!dims) return o.pasteAsNewImageNode(entry)
        const targetTransform = makeNodeTransform(target, dims)
        const at = resolvePastePosition(entry, targetTransform, dims)

        const source = pastedSourceFromEntry(entry, at.x, at.y)
        if (!source) return false

        // Pieces BEFORE the flag, so the rising-edge enter() finds state and
        // does not re-lift the selection.
        const selectionBefore = o.lassoSelectionRef.current
        if (!o.lassoTransformRef.current.enterWithSources([source], pastedBbox(entry, at.x, at.y))) {
            magerie.gpu?.releaseTexture(source.liftedTextureId)
            return false
        }
        if (!o.requestFloatingPaste()) {
            o.lassoTransformRef.current.cancel()
            return o.pasteAsNewImageNode(entry)
        }
        pendingPasteRef.current = true
        pendingPasteSelectionBeforeRef.current = selectionBefore
        o.setLassoSelection(pastedSelectionFromEntry(
            entry, at.x, at.y, selectionBefore?.version ?? 0,
        ))
        return true
    }, [opsBlocked])

    const consumePendingPaste = useCallback(() => {
        const pending = pendingPasteRef.current
        const selectionBefore = pendingPasteSelectionBeforeRef.current
        pendingPasteRef.current = false
        pendingPasteSelectionBeforeRef.current = null
        return { pending, selectionBefore }
    }, [])

    return {
        copyLassoPixels,
        cutLassoPixels,
        pastePixels,
        canPastePixels,
        consumePendingPaste,
    }
}
