// V-drag undo bookkeeping: the per-drag "selection before" snapshot and
// recordVDragUndo, which pushes layer-swap counts + the lasso selection onto
// the ActionLog. One instance is shared by every recordVDragUndo caller
// (pointer-up commit, lasso-transform exit, lasso erase) and NodeGraph's
// Escape cancel.

import { useCallback, useRef } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { ActionLog, Scope } from "../../actions"
import type { Selection } from "../../lasso"
import { getFlipbookSessions, requestFlipbookFrameActivation } from "../../canvas"
import type { UseVDragUndoOptions, UseVDragUndoResult } from "./types"

// Module-level so ids stay unique across NodeGraph remounts: the ActionLog
// ledger expects non-colliding entry ids.
let nextVDragActionId = 1

export function useVDragUndo(options: UseVDragUndoOptions): UseVDragUndoResult {
    const {
        actionLog,
        lassoSelectionRef,
        revertLayerSwaps,
        redoLayerSwaps,
        discardOldestLayerSwaps,
        setLassoSelection,
        paintScopeForNode,
    } = options

    const vDragSelectionBeforeRef = useRef<Selection | null>(null)

    const recordVDragUndo = useCallback((
        swapCountsByNodeId: ReadonlyMap<string, number>,
        selectionBefore: Selection | null,
    ) => {
        if (swapCountsByNodeId.size === 0) return
        const captured = new Map(swapCountsByNodeId)
        const anchorNodeId = captured.keys().next().value as string
        const selectionAfter = lassoSelectionRef.current
        // Flipbook swaps landed on the frame ACTIVE at commit, and the user may
        // flip away before undoing. Capture each touched flipbook's frame id now;
        // apply/revert flip back to it first (buildPaintAction's frame-capture
        // contract) so the swap walk hits that frame's canvas: the activation
        // synchronously re-registers its session under the node id.
        const flipbookFrameByNodeId = new Map<string, string>()
        for (const nodeId of captured.keys()) {
            const frameId = getFlipbookSessions(nodeId)?.activeFrameId
            if (frameId) flipbookFrameByNodeId.set(nodeId, frameId)
        }
        const activateCapturedFrames = () => {
            for (const [nodeId, frameId] of flipbookFrameByNodeId) {
                requestFlipbookFrameActivation(nodeId, frameId)
            }
        }
        let wasReverted = false
        actionLog.append({
            id: `vdrag-${Date.now()}-${nextVDragActionId++}`,
            scope: paintScopeForNode(anchorNodeId),
            kind: "v-drag",
            label: "Move selection",
            timestamp: Date.now(),
            // Canvas entries consumed on the ANCHOR node's canvas — the one
            // whose scope (and scrubber) this action lands in. Swaps on other
            // nodes' canvases aren't visible to that scrubber.
            canvasHistoryCost: captured.get(anchorNodeId) ?? 0,
            apply() {
                activateCapturedFrames()
                for (const [nodeId, count] of captured) {
                    redoLayerSwaps(nodeId, count)
                }
                setLassoSelection(selectionAfter)
                wasReverted = false
            },
            revert() {
                activateCapturedFrames()
                for (const [nodeId, count] of captured) {
                    revertLayerSwaps(nodeId, count)
                }
                setLassoSelection(selectionBefore)
                wasReverted = true
            },
            onEvict() {
                // Drop the matching snapshots from each engine's stack
                // (whichever holds them) so per-engine retention stays
                // aligned with the cross-engine ActionLog.
                for (const [nodeId, count] of captured) {
                    discardOldestLayerSwaps(nodeId, count, wasReverted ? "redo" : "undo")
                }
            },
        })
    }, [
        actionLog,
        lassoSelectionRef,
        revertLayerSwaps,
        redoLayerSwaps,
        discardOldestLayerSwaps,
        setLassoSelection,
        paintScopeForNode,
    ])

    return { vDragSelectionBeforeRef, recordVDragUndo }
}
