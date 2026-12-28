// NodeGraph is the source of truth for current state; this hook records
// actions for undo/redo.

import { useCallback, useRef } from "react"
import type { Graph, GraphNode, Connection, NodeGraphAction } from "../types"
import { isUndoableAction, getActionLabel, moveSelectionItemCount } from "../actionPolicy"
import { isPortVisibleForParams, NODE_WIDTH, HEADER_HEIGHT, renameNodeAndInstances } from "../../graph-model"
import { calculateNodeMinSize, rebuildSubgraphPorts } from "../nodeFactory"
import { getNodeRegistry, keepsRotation } from "../../nodes"
import { applyFrameAction } from "../frame"
import { imagePaintScope } from "../imageNodeMode"
import { getMinimalNodeGeometry, getMinimalBrushGeometry, NODE_PREVIEW_PADDING_H } from "../nodePreviewLayout"
import type { NodeType } from "../../document"
import { useGraphHistory } from "./useGraphHistory"
import { applyGraphAction } from "../applyGraphAction"
import type { ActionLog, Scope } from "../../actions"
import type { UseGraphHistoryOptions, UseGraphHistoryResult } from "./types"
import type { UseGraphActionsResult } from "./types/editing"

/**
 * Layer edits on Image nodes (paramChange on `layers` / `activeLayerId`) are
 * scoped `node:<id>` so they show in that node's HistoryPopover scrubber;
 * everything else is `graph`. The special case goes once every layer-op
 * call site emits `layerOp`.
 */
function deriveActionScope(graph: Graph, action: NodeGraphAction): Scope {
    if (action.type !== "paramChange") return "graph"
    if (action.paramKey !== "layers" && action.paramKey !== "activeLayerId") return "graph"
    const node = graph.nodes.find(n => n.id === action.nodeId)
    if (!node || node.type !== "image") return "graph"
    return imagePaintScope(node)
}

export interface UseGraphActionsOptions extends UseGraphHistoryOptions {
    onActionApplied?: (action: NodeGraphAction, newGraph: Graph) => void

    /**
     * Runs after apply, before history recording, so its side effects (e.g.
     * resetting Image layers when an upstream connection is added) share the
     * action's undo step.
     */
    postApply?: (action: NodeGraphAction, graph: Graph, priorGraph: Graph) => Graph
}

function actionChangesGraph(graph: Graph, action: NodeGraphAction): boolean {
    switch (action.type) {
        case "paramChange": {
            const node = graph.nodes.find(n => n.id === action.nodeId)
            if (!node) return false
            const currentValue = node.params?.[action.paramKey]
            return currentValue !== action.value
        }

        case "layerOp": {
            // Always a real native mutation (the caller only fires it then).
            // The ActionLog's buildLayerOpAction owns its history, and
            // isUndoableAction returns false for it.
            return true
        }

        case "flipbookOp": {
            // As layerOp: always a real mutation.
            return true
        }

        case "moveNodes": {
            return action.dx !== 0 || action.dy !== 0
        }

        case "moveStrokes": {
            return action.dx !== 0 || action.dy !== 0
        }

        case "arrangeNodes": {
            const ids = new Set(graph.nodes.map(n => n.id))
            return action.moves.some(m => ids.has(m.nodeId) && (m.dx !== 0 || m.dy !== 0))
        }

        case "moveSelection": {
            if (action.dx === 0 && action.dy === 0) return false
            return moveSelectionItemCount(action) > 0 || (action.groupIds?.length ?? 0) > 0
        }

        case "resizeNode": {
            const node = graph.nodes.find(n => n.id === action.nodeId)
            if (!node) return false
            const posChanged =
                (action.x !== undefined && action.x !== node.x) ||
                (action.y !== undefined && action.y !== node.y)
            return node.width !== action.width || node.height !== action.height || posChanged
        }

        case "resizeNodes": {
            const byId = new Map(graph.nodes.map(n => [n.id, n]))
            return action.resizes.some(r => {
                const node = byId.get(r.nodeId)
                if (!node) return false
                return node.width !== r.width || node.height !== r.height
                    || (r.x !== undefined && r.x !== node.x) || (r.y !== undefined && r.y !== node.y)
            }) || (action.scales ?? []).some(s => applyFrameAction(graph, { type: "scaleVectorFrame", ...s }) !== graph)
        }

        case "rotateNode": {
            const node = graph.nodes.find(n => n.id === action.nodeId)
            if (!node || !keepsRotation(node.type)) return false
            return (node.rotation ?? 0) !== action.rotation
        }

        case "selectNodes":
        case "selectConnections":
        case "clearSelection":
            return false

        // A repeat (an Alt-drag's close) finds its ids taken.
        case "duplicateFrameMembers":
            return applyFrameAction(graph, action) !== graph

        default:
            return true
    }
}

export function useGraphActions(
    initialGraph: Graph,
    options: UseGraphActionsOptions = {}
): UseGraphActionsResult {
    const { onActionApplied, postApply, ...historyOptions } = options

    const history = useGraphHistory(initialGraph, historyOptions)

    // Assigned INLINE during render, not in an effect: after a setGraph (e.g.
    // subgraph navigation) a stale native event in the pre-effect window (a
    // trailing pointer-up) would otherwise re-apply against the previous
    // level's nodes and poison managedGraph.
    const latestGraphRef = useRef(history.graph)
    latestGraphRef.current = history.graph

    // `history` is a new object every render; depending on it would cascade
    // re-renders through handleNodeGraphAction during gestures.
    const historyUpdateGraphRef = useRef(history.updateGraph)
    historyUpdateGraphRef.current = history.updateGraph
    const setGraphQuietlyRef = useRef(history.setGraphQuietly)
    setGraphQuietlyRef.current = history.setGraphQuietly

    const onActionAppliedRef = useRef(onActionApplied)
    onActionAppliedRef.current = onActionApplied

    const postApplyRef = useRef(postApply)
    postApplyRef.current = postApply

    // Also used by the MCP stored-graph editor, so subgraph edits outside a
    // live NodeGraph share the semantics. A module function: stable deps.
    const applyAction = applyGraphAction

    // STABLE across renders (refs): an unstable one re-renders
    // GraphContentArea -> NodeGraph during gestures.
    const handleAction = useCallback((action: NodeGraphAction) => {
        if (
            action.type === "selectNodes" ||
            action.type === "selectConnections" ||
            action.type === "clearSelection"
        ) {
            return
        }

        // Transient (e.g. active-layer selection, a quiet bake written into
        // a stored inside): update managed state, but no history entry, no
        // gesture merge, no Cmd+Z stop.
        if ((action.type === "paramChange" || action.type === "setGraph") && action.transient) {
            const priorGraph = latestGraphRef.current
            const newGraph = applyAction(priorGraph, action)
            const finalGraph = postApplyRef.current
                ? postApplyRef.current(action, newGraph, priorGraph)
                : newGraph
            latestGraphRef.current = finalGraph
            setGraphQuietlyRef.current(finalGraph, action.dirties ? { preserveSavePoint: false } : undefined)
            onActionAppliedRef.current?.(action, finalGraph)
            return
        }

        // layerOp / flipbookOp carry their own history (buildLayerOpAction on
        // the node's ActionLog scope). Going through updateGraph would add a
        // parallel snapshot entry, and every scrubber replay would append one,
        // moving the cursor target out from under the scrubber.
        if (action.type === "layerOp" || action.type === "flipbookOp") {
            const priorGraph = latestGraphRef.current
            const newGraph = applyAction(priorGraph, action)
            const finalGraph = postApplyRef.current
                ? postApplyRef.current(action, newGraph, priorGraph)
                : newGraph
            latestGraphRef.current = finalGraph
            setGraphQuietlyRef.current(finalGraph)
            onActionAppliedRef.current?.(action, finalGraph)
            return
        }

        const isInterim = "interim" in action && action.interim
        const changesGraph = actionChangesGraph(latestGraphRef.current, action)

        // Final no-op actions still pass: they may close pending history.
        if (isInterim && !changesGraph) {
            return
        }

        // updateGraph finalizes any pending gesture. When it returns false
        // (nothing pending, nothing changed: a click on a resize handle, a
        // select's current value), onActionApplied MUST NOT fire: subscribers
        // mark the document dirty from it.
        if (!isInterim && !changesGraph) {
            const label = getActionLabel(action)
            const scope = deriveActionScope(latestGraphRef.current, action)
            const committed = historyUpdateGraphRef.current(latestGraphRef.current, label, false, scope)
            if (committed) {
                onActionAppliedRef.current?.(action, latestGraphRef.current)
            }
            return
        }

        const priorGraph = latestGraphRef.current
        let newGraph = applyAction(priorGraph, action)

        // `priorGraph` shows what the action removed (removeConnections only
        // names ids).
        if (postApplyRef.current) {
            newGraph = postApplyRef.current(action, newGraph, priorGraph)
        }

        // Later actions in the same frame see this state.
        latestGraphRef.current = newGraph

        // Interim actions merge into the current entry.
        const shouldMerge = isInterim
        const label = getActionLabel(action)
        const scope = deriveActionScope(latestGraphRef.current, action)
        historyUpdateGraphRef.current(newGraph, label, shouldMerge, scope)

        onActionAppliedRef.current?.(action, newGraph)
    }, [applyAction])

    return {
        graph: history.graph,
        handleAction,
        undo: history.undo,
        redo: history.redo,
        getGraph: history.getGraph,
        clearHistory: history.clearHistory,
        setGraph: history.setGraph,
        markSaved: history.markSaved,
        actionLog: history.actionLog,
    }
}
