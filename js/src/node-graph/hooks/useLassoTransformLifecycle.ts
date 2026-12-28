// Drives the lasso Transform sub-mode from the App's `lassoTransformActive`:
// the rising edge lifts the pixels; the falling edge cancels or commits by the
// exit intent the App sets BEFORE flipping (default cancel). A commit also
// moves the lasso polygon with the pixels and pushes one undo entry (V-drag's).
//
// A paste installs its pieces first, so the rising-edge enter() no-ops; its
// undo boundary and cancel differ (below).

import { useCallback, useEffect, useRef } from "react"
import type { MutableRefObject } from "react"
import { useScope } from "../../keybindings"
import { useMemberKey } from "../nodeKeys"
import { useCursorClaim } from "../../utils"
import { applyTransformation, isIdentityTransformation, releaseCommitChanges, transformSelection } from "../../lasso"
import type { Selection } from "../../lasso"
import type { UseLassoTransformLifecycleOptions, UseLassoTransformResult } from "./types"

export function useLassoTransformLifecycle(options: UseLassoTransformLifecycleOptions): void {
    const {
        lassoTransformActive,
        getLassoTransformExitIntent,
        lassoTransformRef,
        lassoSelectionRef,
        setLassoSelection,
        recordVDragUndo,
        recordLassoChangeRef,
    } = options

    // A ref mirror keeps the deps minimal: a wider list re-runs the whole
    // lift/commit cycle on unrelated renders.
    const optionsRef = useRef(options)
    optionsRef.current = options

    useEffect(() => {
        if (lassoTransformActive) {
            // A no-op after a paste: its pixels are what gets transformed.
            lassoTransformRef.current.enter()
            return
        }
        const intent = getLassoTransformExitIntent?.() ?? "cancel"
        if (intent !== "commit") {
            lassoTransformRef.current.cancel()
            // A cancelled paste restores the selection, or the ants outline
            // nothing.
            const cancelled = optionsRef.current.consumePendingPaste()
            if (cancelled.pending) setLassoSelection(cancelled.selectionBefore)
            return
        }
        // For a paste, the on-screen selection (the pasted shape the ants
        // follow) differs from what Cmd+Z restores (the selection before the
        // paste), so one undo removes the pixels AND their ants.
        const pasted = optionsRef.current.consumePendingPaste()
        const liveSelection = lassoSelectionRef.current
        const undoSelectionBefore = pasted.pending ? pasted.selectionBefore : liveSelection
        const result = lassoTransformRef.current.commit()
        if (!result) return
        const t = result.transformation
        const after = (liveSelection && !isIdentityTransformation(t))
            ? transformSelection(liveSelection, p => applyTransformation(t, p))
            : liveSelection
        if (after !== liveSelection) setLassoSelection(after)
        // Pixel swaps and the selection change go in one v-drag entry; with no
        // swaps (marquee only) it is a graph-scope lasso-change, as the
        // marquee-only V-move.
        if (result.changes.length > 0 || result.swapCountsByNodeId.size > 0) {
            recordVDragUndo(result.swapCountsByNodeId, undoSelectionBefore)
        } else if (undoSelectionBefore !== after) {
            recordLassoChangeRef.current(
                undoSelectionBefore, after,
                pasted.pending ? "Paste" : "Transform selection",
            )
        }
        // The canvas history owns the snapshots; these textures have no
        // consumer left (unreleased, a commit leaked up to 3 per node).
        releaseCommitChanges(result.changes)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [lassoTransformActive, getLassoTransformExitIntent, recordVDragUndo])

    // The arrow, not the lasso crosshair, while the transform lasts: a mode's
    // claim over the tool's (docs/cursor-states.md).
    const transformCursor = useCursorClaim("mode")
    useEffect(() => {
        if (!lassoTransformActive) return
        transformCursor.set("default")
        return () => transformCursor.release()
    }, [lassoTransformActive, transformCursor])

    // The transform is the edit:lasso scope: its keys rank over every node
    // and member key on the same chord, and any callback beats GRAPH_CANCEL.
    useScope("edit:lasso", lassoTransformActive)
    const handleCancelKey = useCallback(() => { optionsRef.current.onLassoTransformCancel?.() }, [])
    const handleCommitKey = useCallback(() => { optionsRef.current.onLassoTransformCommit?.() }, [])
    useMemberKey("lassoTransform.cancel", handleCancelKey, { enabled: lassoTransformActive })
    useMemberKey("lassoTransform.commit", handleCommitKey, { enabled: lassoTransformActive })

    // Mid-transform, Cmd+Z / Cmd+Shift+Z step the handle gestures. A callback
    // beats GRAPH_UNDO/REDO, which would corrupt the transform; the callbacks
    // always consume, so an empty stack no-ops.
    const handleUndoKey = useCallback(() => { optionsRef.current.lassoTransformRef.current.undoTransform() }, [])
    const handleRedoKey = useCallback(() => { optionsRef.current.lassoTransformRef.current.redoTransform() }, [])
    useMemberKey("lassoTransform.undo", handleUndoKey, { enabled: lassoTransformActive })
    useMemberKey("lassoTransform.redo", handleRedoKey, { enabled: lassoTransformActive })
}
