// DragConnectionsLayer: the wires touching dragging nodes, re-rendered alone
// per pointer frame (NodeGraph calls `bumpRef.current?.()`), so a drag never
// re-renders NodeGraph. StaticConnectionsLayer: every other wire. Both read
// the dragging set from the NodeInteractionStore, so promotion and release
// re-render just these two layers.

import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Connection } from "./Connection"
import { isPortVisibleForParams, videoFedNodeIds } from "../graph-model"
import type { Port as PortData } from "../graph-model"
import { followsInput } from "../nodes"
import { NodeInteractionStore, useDraggingSet } from "./interactionStore"
import type { GraphNode, Connection as ConnectionData, SelectModifiers } from "./types"

export interface DragConnectionsLayerProps {
    store: NodeInteractionStore
    /** Visible connections (already filtered for hidden-node visibility). */
    visibleConnections: ConnectionData[]
    nodeMap: Map<string, GraphNode>
    /** The same resolver NodeGraph uses. */
    getPortContainerPosition: (nodeId: string, portId: string, isOutput: boolean) => { x: number; y: number } | null
    selectedConnectionIds: Set<string>
    /** When true, connections to/from hidden nodes render dimmed instead of skipped. */
    showHiddenNodes: boolean
    onConnectionSelect: (connectionId: string, modifiers: SelectModifiers) => void
    onConnectionContextMenu: (connectionId: string, position: { x: number; y: number }) => void
    /** Resize / rotate / an animated fit: owns wires like a drag, but React
     *  state (rendered at gesture edges), not the store's dragging set, so the
     *  node doesn't take on isDragging visuals. */
    wireGestureNodeIds?: ReadonlySet<string> | null
    /** Brush/eraser/smudge mode: wires are pointer-transparent so a stroke
     *  through a pointerEvents:none brush node reaches the paint surface. */
    pointerDisabled?: boolean
    /** The layer writes its bump function here for handleNodeMove. */
    bumpRef: React.MutableRefObject<(() => void) | null>
}

/** The followers a video feeds (#1060), over the wires drawn. */
function useVideoFed(nodeMap: Map<string, GraphNode>, visibleConnections: ConnectionData[]): ReadonlySet<string> {
    return useMemo(() => videoFedNodeIds([...nodeMap.values()], visibleConnections, followsInput), [nodeMap, visibleConnections])
}

/** A wire's colour is what its source carries: a follower fed a video
 *  sends video out of its image ports. */
function wireType(fromNodeId: string, fromPort: PortData | undefined, videoFed: ReadonlySet<string>): PortData["type"] | undefined {
    return fromPort?.type === "image" && videoFed.has(fromNodeId) ? "video" : fromPort?.type
}

/** Dragging set extended by the wire-gesture nodes (resize/rotate/fit). */
function effectiveGestureSet(
    draggingNodeIds: ReadonlySet<string>,
    wireGestureNodeIds: ReadonlySet<string> | null | undefined,
): ReadonlySet<string> {
    if (!wireGestureNodeIds || wireGestureNodeIds.size === 0) return draggingNodeIds
    let missing = false
    for (const id of wireGestureNodeIds) {
        if (!draggingNodeIds.has(id)) { missing = true; break }
    }
    if (!missing) return draggingNodeIds
    const union = new Set(draggingNodeIds)
    for (const id of wireGestureNodeIds) union.add(id)
    return union
}

export function DragConnectionsLayer({
    store,
    visibleConnections,
    nodeMap,
    getPortContainerPosition,
    selectedConnectionIds,
    showHiddenNodes,
    onConnectionSelect,
    onConnectionContextMenu,
    wireGestureNodeIds,
    pointerDisabled,
    bumpRef,
}: DragConnectionsLayerProps) {
    // Drag promotion / release re-renders this layer via the store; the
    // wire-gesture node arrives as a prop (state render at gesture edges).
    const draggingNodeIds = effectiveGestureSet(useDraggingSet(store), wireGestureNodeIds)
    const videoFed = useVideoFed(nodeMap, visibleConnections)

    // Local tick — incrementing this is the only thing that re-renders the layer.
    const [, setTick] = useState(0)
    const bump = useCallback(() => setTick(t => t + 1), [])

    // Hand the bump function to NodeGraph via the shared ref. Assigning during
    // render is safe because `bump` is stable (useCallback with []), and the
    // ref holds whatever the most recent render placed there.
    bumpRef.current = bump
    useEffect(() => {
        return () => { bumpRef.current = null }
    }, [bumpRef])

    if (draggingNodeIds.size === 0) return null

    const affected = visibleConnections.filter(
        c => draggingNodeIds.has(c.fromNodeId) || draggingNodeIds.has(c.toNodeId)
    )
    if (affected.length === 0) return null

    return (
        <>
            {affected.map((conn) => {
                const fromNode = nodeMap.get(conn.fromNodeId)
                const fromPort = fromNode?.outputs.find(p => p.id === conn.fromPortId)
                const toNode = nodeMap.get(conn.toNodeId)
                const toPort = toNode?.inputs.find(p => p.id === conn.toPortId)
                    ?? toNode?.outputs.find(p => p.id === conn.toPortId)

                // Skip connections whose endpoint port is hidden by visibleWhen
                // (matches the static connection map behaviour).
                const fromParams = fromNode?.params as Record<string, unknown> | undefined
                const toParams = toNode?.params as Record<string, unknown> | undefined
                if (fromPort && !isPortVisibleForParams(fromPort, fromParams)) return null
                if (toPort && !isPortVisibleForParams(toPort, toParams)) return null

                const fromPos = getPortContainerPosition(conn.fromNodeId, conn.fromPortId, true)
                const toPos = getPortContainerPosition(conn.toNodeId, conn.toPortId, false)
                if (!fromPos || !toPos) return null

                const isHiddenConnection = showHiddenNodes && (fromNode?.hidden || toNode?.hidden)

                return (
                    <Connection
                        key={conn.id}
                        testID={`connection-${conn.id}`}
                        connectionId={conn.id}
                        onConnectionSelect={onConnectionSelect}
                        onContextMenu={onConnectionContextMenu}
                        fromX={fromPos.x}
                        fromY={fromPos.y}
                        toX={toPos.x}
                        toY={toPos.y}
                        fromSide={fromPort?.side ?? "right"}
                        toSide={toPort?.side ?? "left"}
                        portType={wireType(conn.fromNodeId, fromPort, videoFed)}
                        strokeWidth={2}
                        isSelected={selectedConnectionIds.has(conn.id)}
                        managed={conn.managed}
                        opacity={isHiddenConnection ? 0.4 : undefined}
                        pointerDisabled={pointerDisabled}
                    />
                )
            })}
        </>
    )
}

export type StaticConnectionsLayerProps = Omit<DragConnectionsLayerProps, "bumpRef"> & {
    paramLayoutBumpRef: React.MutableRefObject<((nodeId: string) => void) | null>
}

/**
 * At drag promotion it re-renders to hand the dragged wires to
 * DragConnectionsLayer (and back at release); per-connection elements are
 * cached so those renders recompute only the affected wires. The cache resets
 * on any structural render outside a drag.
 */
export const StaticConnectionsLayer = memo(function StaticConnectionsLayer({
    store,
    paramLayoutBumpRef,
    visibleConnections,
    nodeMap,
    getPortContainerPosition,
    selectedConnectionIds,
    showHiddenNodes,
    onConnectionSelect,
    onConnectionContextMenu,
    wireGestureNodeIds,
    pointerDisabled,
}: StaticConnectionsLayerProps) {
    const draggingNodeIds = effectiveGestureSet(useDraggingSet(store), wireGestureNodeIds)
    const videoFed = useVideoFed(nodeMap, visibleConnections)
    const cache = useRef(new Map<string, React.ReactNode>())
    const [, setLayoutVersion] = useState(0)
    const wiredNodes = useMemo(() => {
        const ids = new Set<string>()
        for (const connection of visibleConnections) {
            ids.add(connection.fromNodeId)
            ids.add(connection.toNodeId)
        }
        return ids
    }, [visibleConnections])

    useLayoutEffect(() => {
        paramLayoutBumpRef.current = nodeId => {
            if (!wiredNodes.has(nodeId)) return
            cache.current.clear()
            setLayoutVersion(version => version + 1)
        }
        return () => { paramLayoutBumpRef.current = null }
    }, [paramLayoutBumpRef, wiredNodes])

    if (draggingNodeIds.size === 0) {
        cache.current.clear()
    }

    return (
        <>
            {visibleConnections.map((conn) => {
                // Owned by DragConnectionsLayer.
                if (draggingNodeIds.size > 0
                    && (draggingNodeIds.has(conn.fromNodeId)
                        || draggingNodeIds.has(conn.toNodeId))) {
                    return null
                }
                // Cached: skips getPortWorldPosition() per frame.
                if (draggingNodeIds.size > 0
                    && !draggingNodeIds.has(conn.fromNodeId)
                    && !draggingNodeIds.has(conn.toNodeId)) {
                    if (cache.current.has(conn.id))
                        return cache.current.get(conn.id)
                }

                const fromNode = nodeMap.get(conn.fromNodeId)
                const fromPort = fromNode?.outputs.find((p) => p.id === conn.fromPortId)
                const toNode = nodeMap.get(conn.toNodeId)
                const toPort = toNode?.inputs.find((p) => p.id === conn.toPortId)
                    ?? toNode?.outputs.find((p) => p.id === conn.toPortId)

                // Hidden by visibleWhen: render suppressed, data kept for undo.
                const fromParams = fromNode?.params as Record<string, unknown> | undefined
                const toParams = toNode?.params as Record<string, unknown> | undefined
                if (fromPort && !isPortVisibleForParams(fromPort, fromParams)) {
                    cache.current.set(conn.id, null)
                    return null
                }
                if (toPort && !isPortVisibleForParams(toPort, toParams)) {
                    cache.current.set(conn.id, null)
                    return null
                }

                const fromPos = getPortContainerPosition(conn.fromNodeId, conn.fromPortId, true)
                const toPos = getPortContainerPosition(conn.toNodeId, conn.toPortId, false)

                if (!fromPos || !toPos) {
                    cache.current.set(conn.id, null)
                    return null
                }

                const isHiddenConnection = showHiddenNodes && (fromNode?.hidden || toNode?.hidden)

                const connEl = (
                    <Connection
                        key={conn.id}
                        testID={`connection-${conn.id}`}
                        connectionId={conn.id}
                        onConnectionSelect={onConnectionSelect}
                        onContextMenu={onConnectionContextMenu}
                        fromX={fromPos.x}
                        fromY={fromPos.y}
                        toX={toPos.x}
                        toY={toPos.y}
                        fromSide={fromPort?.side ?? "right"}
                        toSide={toPort?.side ?? "left"}
                        portType={wireType(conn.fromNodeId, fromPort, videoFed)}
                        strokeWidth={2}
                        isSelected={selectedConnectionIds.has(conn.id)}
                        managed={conn.managed}
                        opacity={isHiddenConnection ? 0.4 : undefined}
                        pointerDisabled={pointerDisabled}
                    />
                )
                cache.current.set(conn.id, connEl)
                return connEl
            })}
        </>
    )
})
