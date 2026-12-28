// Omni Menu -> board: the click path (spawn position or viewport centre) and
// the drag-to-board fallback drop zone share instantiateOmniAction.

import { useCallback, useEffect, useRef } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, NodeGraphAction, ConnectionDragState, OmniMenuAction } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import { buildSignalPreset } from "../signalPresets"
import { createGraphNode } from "../nodeFactory"
import { askToStartIfAdded } from "../startAsks"
import { firstFreeSpot, groupClearOffset, boundsOf, spotBeside } from "../spawnPlacement"
import type { AddAssetPlacement } from "./useGraphFileDrop"
import type { AddMalAssetAction } from "../addMalAsset"
import { useInternalDragOptional } from "../../context"
import type { InternalDragPayload } from "../../context"
import type { UseOmniInstantiateOptions, UseOmniInstantiateResult, OmniMenuState } from "./types"

export interface InstantiateOptions {
    /** Off for a drop: the user chose the spot. */
    avoidOverlap?: boolean
    /** A keyboard add: right of the selected nodes when there are any. */
    besideSelection?: boolean
}

export function useOmniInstantiate(options: UseOmniInstantiateOptions): UseOmniInstantiateResult {
    const {
        omniState,
        closeOmni,
        selectedNodeIdsRef,
        latestNodesRef,
        measuredNodeHeights,
        containerSize,
        containerBounds,
        updateContainerBounds,
        getViewport,
        screenToWorld,
        handleAddMalAssetRef,
        setNodes,
        bumpNodeZOrder,
        selectNodes,
        emitAction,
        trySpawnNodeTypeForDrag,
    } = options

    const handleOmniSelect = useCallback((action: OmniMenuAction) => {
        if (!omniState) return

        if (omniState.wire && action.type === "addNode" && trySpawnNodeTypeForDrag(omniState.wire, action.nodeType)) {
            closeOmni()
            return
        }

        let worldX: number, worldY: number
        if (omniState.spawnPosition) {
            worldX = omniState.spawnPosition.x
            worldY = omniState.spawnPosition.y
        } else {
            const { width: cw, height: ch } = containerSize.current
            const vp = getViewport()
            worldX = (cw / 2 - vp.x) / vp.scale
            worldY = (ch / 2 - vp.y) / vp.scale
        }

        // Via the ref, so this stable callback runs the latest one. A point
        // the user chose keeps its spot; a keyboard add goes beside the
        // selection, or steps clear (F17).
        const keyboard = !omniState.spawnPosition?.chosen
        instantiateOmniActionRef.current(action, worldX, worldY, { avoidOverlap: keyboard, besideSelection: keyboard })
        closeOmni()
    }, [omniState, closeOmni, containerSize, getViewport, trySpawnNodeTypeForDrag])

    // The board the user sees, in world px: a step clear stays on it.
    const visibleRect = useCallback(() => {
        const { width: cw, height: ch } = containerSize.current
        const vp = getViewport()
        return { x: -vp.x / vp.scale, y: -vp.y / vp.scale, width: cw / vp.scale, height: ch / vp.scale }
    }, [containerSize, getViewport])

    // World rects, for stepping new nodes clear.
    const rectOf = useCallback((n: GraphNode) => ({
        x: n.x,
        y: n.y,
        width: n.width ?? NODE_WIDTH,
        height: n.height ?? measuredNodeHeights.current.get(n.id) ?? NODE_HEIGHT,
    }), [measuredNodeHeights])
    const occupiedRects = useCallback(() => latestNodesRef.current.map(rectOf), [latestNodesRef, rectOf])
    const selectionRect = useCallback(() => boundsOf(latestNodesRef.current
        .filter(n => selectedNodeIdsRef.current.has(n.id)).map(rectOf)), [latestNodesRef, selectedNodeIdsRef, rectOf])

    /** The caller closes the menu. */
    const instantiateOmniAction = useCallback((action: OmniMenuAction, worldX: number, worldY: number, opts?: InstantiateOptions) => {
        if (action.type === "addAsset") {
            if (opts?.avoidOverlap) {
                // A brush lands with its Shape / Grain nodes: they step clear
                // together.
                handleAddMalAssetRef.current(action, worldX, worldY, {
                    placeGroup: nodes => {
                        const { dx, dy } = groupClearOffset(
                            nodes.map(n => ({ x: n.x, y: n.y, width: n.width ?? NODE_WIDTH, height: n.height ?? NODE_HEIGHT })),
                            occupiedRects(),
                            visibleRect(),
                        )
                        for (const n of nodes) { n.x += dx; n.y += dy }
                    },
                })
                return
            }
            // Via the ref: a direct call captures a stale registry.
            handleAddMalAssetRef.current(action, worldX, worldY)
            return
        }

        // A preset spawns a wrapper with a prebuilt interior, then the same add.
        const presetNode = action.type === "addPreset"
            ? buildSignalPreset(action.presetId, worldX, worldY)
            : null
        if (action.type === "addPreset" && !presetNode) return

        // Default size: auto-sizing Image nodes to their canvas made them
        // dominate the board. Shift+Alt+F gives the real size.
        const newNode = presetNode ?? createGraphNode({
            type: action.type === "addNode" ? action.nodeType : "subgraph",
            x: worldX,
            y: worldY,
        })

        // The factory sets a top-left; a preset centres itself.
        if (!presetNode) {
            newNode.x -= (newNode.width ?? NODE_WIDTH) / 2
            newNode.y -= (newNode.height ?? NODE_HEIGHT) / 2
        }

        const size = { width: newNode.width ?? NODE_WIDTH, height: newNode.height ?? NODE_HEIGHT }
        const selection = opts?.besideSelection ? selectionRect() : undefined
        const beside = selection ? spotBeside(selection, size, occupiedRects(), visibleRect()) : null
        if (beside) {
            newNode.x = beside.x
            newNode.y = beside.y
        } else if (opts?.avoidOverlap) {
            const free = firstFreeSpot({ x: newNode.x, y: newNode.y, ...size }, occupiedRects(), visibleRect())
            newNode.x = free.x
            newNode.y = free.y
        }

        // The person's add: a Terminal starts its shell as it mounts (#1384).
        if (!presetNode) askToStartIfAdded(newNode)
        setNodes((prev) => {
            const next = [...prev, newNode]
            latestNodesRef.current = next
            return next
        })
        selectNodes([newNode.id])

        bumpNodeZOrder([newNode.id])

        emitAction({
            type: "addNode",
            node: newNode,
        })
    }, [selectNodes, emitAction, handleAddMalAssetRef,
        latestNodesRef, setNodes, bumpNodeZOrder, occupiedRects, selectionRect, visibleRect])

    const instantiateOmniActionRef = useRef(instantiateOmniAction)
    instantiateOmniActionRef.current = instantiateOmniAction

    // The board registers WITHOUT bounds, so it is the fallback: bounded zones
    // (the Action Bar) try first. A brush dropped on the bar fills a slot;
    // anywhere else, it becomes a node.
    const internalDrag = useInternalDragOptional()
    const registerDropZone = internalDrag?.registerDropZone
    const unregisterDropZone = internalDrag?.unregisterDropZone
    useEffect(() => {
        if (!registerDropZone || !unregisterDropZone) return
        const handler = (payload: InternalDragPayload, screenX: number, screenY: number): boolean => {
            let action: OmniMenuAction | null = null
            if (payload.kind === "omni") {
                action = payload.action as OmniMenuAction
            } else if (payload.kind === "brush" && payload.assetRef) {
                action = { type: "addAsset", assetType: "brush", ref: payload.assetRef }
            }
            if (!action) return false   // a colour or a preset-only brush
            updateContainerBounds()
            const world = screenToWorld(screenX - containerBounds.current.x, screenY - containerBounds.current.y)
            instantiateOmniActionRef.current(action, world.x, world.y)
            return true
        }
        // Assumes ONE NodeGraph under the provider; with several, key this by
        // documentKey.
        registerDropZone("board", handler)   // no getBounds: the fallback
        return () => unregisterDropZone("board")
    }, [registerDropZone, unregisterDropZone, screenToWorld, updateContainerBounds, containerBounds])

    return { handleOmniSelect, instantiateOmniActionRef }
}
