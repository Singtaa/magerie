// Resize / rotate gestures bypass React per move: native element writes,
// nodeMapRef for port math, and only DragConnectionsLayer bumped. The *End
// handlers commit to React state and emit the undoable action.

import { useCallback } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, NodeGraphAction } from "../types"
import type { NodeInteractionStore } from "../interactionStore"
import type { UseNodeResizeRotateOptions, UseNodeResizeRotateResult } from "./types"

export function useNodeResizeRotate(options: UseNodeResizeRotateOptions): UseNodeResizeRotateResult {
    const {
        interimGestureActiveRef,
        resizingNodeIdRef,
        wireGestureNodeIdsRef,
        setWireGestureNodeIds,
        nodeMapRef,
        dragLayerBumpRef,
        latestNodesRef,
        setNodes,
        emitAction,
        store,
    } = options

    const beginWireGesture = useCallback((nodeId: string) => {
        if (wireGestureNodeIdsRef.current?.has(nodeId)) return
        const ids = new Set([nodeId])
        wireGestureNodeIdsRef.current = ids
        setWireGestureNodeIds(ids)
    }, [wireGestureNodeIdsRef, setWireGestureNodeIds])
    const endWireGesture = useCallback((nodeId: string) => {
        if (!wireGestureNodeIdsRef.current?.has(nodeId)) return
        wireGestureNodeIdsRef.current = null
        setWireGestureNodeIds(null)
    }, [wireGestureNodeIdsRef, setWireGestureNodeIds])

    const handleNodeResize = useCallback((nodeId: string, width: number, height: number, x?: number, y?: number) => {
        // Suppresses external graph sync, as drag start does.
        interimGestureActiveRef.current = true
        resizingNodeIdRef.current = nodeId
        // Mounts DragConnectionsLayer once; later moves only bump it.
        beginWireGesture(nodeId)

        const existing = nodeMapRef.current.get(nodeId)
        if (existing) {
            nodeMapRef.current.set(nodeId, {
                ...existing,
                width,
                height,
                ...(x !== undefined ? { x } : {}),
                ...(y !== undefined ? { y } : {}),
            })
        }

        // Yoga relayouts the children (border, handle, image).
        const el = magerie.findElementByTestId(`node-${nodeId}`) as
            {
                setWidth?: (w: number) => void
                setHeight?: (h: number) => void
                setPositionValue?: (edge: number, value: number) => void
            } | undefined
        if (el?.setWidth && el?.setHeight) {
            el.setWidth(width)
            el.setHeight(height)
        }
        if (el?.setPositionValue) {
            if (x !== undefined) el.setPositionValue(magerie.Edge.Left, x)
            if (y !== undefined) el.setPositionValue(magerie.Edge.Top, y)
        }

        dragLayerBumpRef.current?.()

        store.nudgeNode(nodeId)
    }, [interimGestureActiveRef, resizingNodeIdRef, beginWireGesture, nodeMapRef, dragLayerBumpRef, store])

    const handleNodeResizeEnd = useCallback((nodeId: string, width: number, height: number, x?: number, y?: number) => {
        resizingNodeIdRef.current = null
        endWireGesture(nodeId)
        setNodes((prev) => {
            const next = prev.map((node) => {
                if (node.id === nodeId) {
                    return {
                        ...node,
                        width,
                        height,
                        ...(x !== undefined ? { x } : {}),
                        ...(y !== undefined ? { y } : {}),
                    }
                }
                return node
            })
            latestNodesRef.current = next
            return next
        })

        emitAction({
            type: "resizeNode",
            nodeId,
            width,
            height,
            x,
            y,
            interim: false,
        })
    }, [emitAction, resizingNodeIdRef, endWireGesture, setNodes, latestNodesRef])

    const handleNodeRotate = useCallback((nodeId: string, rotation: number) => {
        interimGestureActiveRef.current = true
        beginWireGesture(nodeId)

        const existing = nodeMapRef.current.get(nodeId)
        if (existing) {
            nodeMapRef.current.set(nodeId, { ...existing, rotation })
        }

        // Radians, about the centre.
        const el = magerie.findElementByTestId(`node-${nodeId}`) as
            { setTransform?: (...args: number[]) => void } | undefined
        if (el?.setTransform) {
            el.setTransform(0, 0, 1, 1, rotation, 0, 0, 0.5, 0.5)
        }

        dragLayerBumpRef.current?.()
    }, [interimGestureActiveRef, beginWireGesture, nodeMapRef, dragLayerBumpRef])

    const handleNodeRotateEnd = useCallback((nodeId: string, rotation: number) => {
        endWireGesture(nodeId)
        setNodes((prev) => {
            const next = prev.map((node) => {
                if (node.id === nodeId) {
                    return { ...node, rotation }
                }
                return node
            })
            latestNodesRef.current = next
            return next
        })

        emitAction({
            type: "rotateNode",
            nodeId,
            rotation,
            interim: false,
        })
    }, [emitAction, endWireGesture, setNodes, latestNodesRef])

    return { handleNodeResize, handleNodeResizeEnd, handleNodeRotate, handleNodeRotateEnd }
}
