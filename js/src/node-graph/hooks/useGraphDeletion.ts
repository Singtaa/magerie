// deleteSelectedNodes filters managed satellites and defers to the instance
// confirm dialog when sources still have instances.

import { useCallback } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, Connection, NodeGraphAction } from "../types"
import { deletableNodeIds, removableConnections } from "../editRules"
import type { UseGraphDeletionOptions, UseGraphDeletionResult } from "./types"

export function useGraphDeletion(options: UseGraphDeletionOptions): UseGraphDeletionResult {
    const {
        selectedNodeIdsRef,
        selectedConnectionIds,
        selectedStrokeIdsRef,
        latestNodesRef,
        latestConnectionsRef,
        measuredNodeHeights,
        disposeBrushEngines,
        releaseHistoryPlayer,
        maybeConfirmInstanceDelete,
        setNodes,
        setConnections,
        bumpNodeZOrder,
        removeNodeZOrder,
        setPenStrokes,
        setSelectedConnectionIds,
        setSelectedStrokeIds,
        clearSelection,
        emitAction,
    } = options

    const performDeleteNodes = useCallback((nodeIdsToDelete: string[]) => {
        if (nodeIdsToDelete.length === 0) return

        disposeBrushEngines(nodeIdsToDelete)

        for (const id of nodeIdsToDelete) {
            releaseHistoryPlayer(id)
            // The buffered op log dies with the recorder.
        }

        const deleteSet = new Set(nodeIdsToDelete)

        setNodes(prev => {
            const next = prev.filter(n => !deleteSet.has(n.id))
            latestNodesRef.current = next
            return next
        })

        for (const id of deleteSet) {
            measuredNodeHeights.current.delete(id)
        }
        removeNodeZOrder(deleteSet)

        setConnections(prev => {
            const next = prev.filter(
                c => !deleteSet.has(c.fromNodeId) && !deleteSet.has(c.toNodeId)
            )
            latestConnectionsRef.current = next
            return next
        })

        emitAction({
            type: "removeNodes",
            nodeIds: nodeIdsToDelete,
        })

        clearSelection()
    }, [clearSelection, emitAction, disposeBrushEngines, releaseHistoryPlayer,
        latestNodesRef, latestConnectionsRef, measuredNodeHeights, setNodes, setConnections, removeNodeZOrder])

    const deleteSelectedNodes = useCallback(() => {
        const selectedNodeIds = selectedNodeIdsRef.current
        if (selectedNodeIds.size === 0) return

        // Managed satellites go only with their managing node.
        const nodeIdsToDelete = deletableNodeIds(latestNodesRef.current, Array.from(selectedNodeIds))

        if (nodeIdsToDelete.length === 0) return

        // Release vs delete-all needs the user's choice first.
        if (maybeConfirmInstanceDelete(nodeIdsToDelete)) return

        performDeleteNodes(nodeIdsToDelete)
    }, [selectedNodeIdsRef, maybeConfirmInstanceDelete, performDeleteNodes, latestNodesRef])

    // Managed wires are protected, except in-video wires into a Video
    // Timeline: deleting one also removes the source's clips (the inverse of
    // the auto-prune). Undo restores wire, then clips.
    const deleteSelectedConnections = useCallback(() => {
        if (selectedConnectionIds.size === 0) return

        const { connectionIds: connectionIdsToDelete, clipStrips } = removableConnections(
            latestNodesRef.current, latestConnectionsRef.current, Array.from(selectedConnectionIds))

        if (connectionIdsToDelete.length === 0) return

        // Clips first, one paramChange per timeline, so undo replays
        // wire-then-clips.
        for (const { timelineId, tracks, previousTracks } of clipStrips) {
            setNodes(prev => {
                const next = prev.map(n => n.id === timelineId ? { ...n, params: { ...(n.params as object), tracks } } : n)
                latestNodesRef.current = next
                return next
            })
            emitAction({ type: "paramChange", nodeId: timelineId, paramKey: "tracks", value: tracks, previousValue: previousTracks, interim: false })
        }

        setConnections(prev => {
            const deleteSet = new Set(connectionIdsToDelete)
            const next = prev.filter(c => !deleteSet.has(c.id))
            latestConnectionsRef.current = next
            return next
        })

        emitAction({
            type: "removeConnections",
            connectionIds: connectionIdsToDelete,
        })

        setSelectedConnectionIds(new Set())
    }, [selectedConnectionIds, emitAction, latestConnectionsRef, setConnections, setSelectedConnectionIds])

    // Independent of node deletion, so one Delete clears a mixed box-select.
    const deleteSelectedStrokes = useCallback(() => {
        const ids = selectedStrokeIdsRef.current
        if (ids.size === 0) return
        const strokeIds = Array.from(ids)
        setPenStrokes(prev => {
            const set = new Set(strokeIds)
            return prev.filter(s => !set.has(s.id))
        })
        emitAction({ type: "removeStrokes", strokeIds })
        setSelectedStrokeIds(new Set())
    }, [emitAction, selectedStrokeIdsRef, setPenStrokes, setSelectedStrokeIds])

    const reorderNodes = useCallback((nodeIds: string[], direction: "front" | "back") => {
        const idSet = new Set(nodeIds)
        setNodes(prev => {
            const target = prev.filter(n => idSet.has(n.id))
            const rest = prev.filter(n => !idSet.has(n.id))
            const next = direction === "front"
                ? [...rest, ...target]
                : [...target, ...rest]
            latestNodesRef.current = next
            return next
        })
        if (direction === "front") {
            bumpNodeZOrder(idSet)
        } else {
            removeNodeZOrder(idSet)
        }
        emitAction({ type: "reorderNodes", nodeIds, direction })
    }, [emitAction, latestNodesRef, setNodes, bumpNodeZOrder, removeNodeZOrder])

    return {
        performDeleteNodes,
        deleteSelectedNodes,
        deleteSelectedConnections,
        deleteSelectedStrokes,
        reorderNodes,
    }
}
