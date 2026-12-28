// The History popover's "Timelapse": spawn, wire, select and auto-bake a
// Timelapse node, or focus the one this Image already feeds. One undo entry
// (addNodeWithConnection, as a drag-out spawn).

import { useCallback } from "react"
import { createGraphNode } from "../nodeFactory"
import { generateConnectionId } from "../../document"
import { NODE_WIDTH } from "../types"
import type { GraphNode, Connection as ConnectionData, SelectModifiers, NodeGraphAction } from "../types"

export interface UseMakeTimelapseOptions {
    latestNodesRef: React.MutableRefObject<GraphNode[]>
    latestConnectionsRef: React.MutableRefObject<ConnectionData[]>
    setNodes: React.Dispatch<React.SetStateAction<GraphNode[]>>
    setConnections: React.Dispatch<React.SetStateAction<ConnectionData[]>>
    bumpNodeZOrder: (nodeIds: string[]) => void
    emitAction: (action: NodeGraphAction) => void
    handleNodeSelect: (nodeId: string, modifiers: SelectModifiers) => void
    handleButtonPress: (nodeId: string, nodeType: string, buttonKey: string) => void
}

export interface UseMakeTimelapseResult {
    handleMakeTimelapse: (imageNodeId: string) => void
}

export function useMakeTimelapse(options: UseMakeTimelapseOptions): UseMakeTimelapseResult {
    const {
        latestNodesRef, latestConnectionsRef, setNodes, setConnections,
        bumpNodeZOrder, emitAction, handleNodeSelect, handleButtonPress,
    } = options

    const handleMakeTimelapse = useCallback((imageNodeId: string) => {
        const nodes = latestNodesRef.current
        const conns = latestConnectionsRef.current
        const imageNode = nodes.find(n => n.id === imageNodeId)
        if (!imageNode) return
        const existing = conns.find(c =>
            c.fromNodeId === imageNodeId
            && nodes.find(n => n.id === c.toNodeId)?.type === "videoTimelapse")
        if (existing) {
            handleNodeSelect(existing.toNodeId, {} as SelectModifiers)
            return
        }
        const fromPort = imageNode.outputs.find(p => p.id.includes("out-image"))
        if (!fromPort) return
        const newNode = createGraphNode({
            type: "videoTimelapse",
            x: imageNode.x + (imageNode.width ?? NODE_WIDTH) + 80,
            y: imageNode.y,
        })
        const inPort = newNode.inputs.find(p => p.id.includes("in-image"))
        if (!inPort) return
        const connection: ConnectionData = {
            id: generateConnectionId(),
            fromNodeId: imageNodeId,
            fromPortId: fromPort.id,
            toNodeId: newNode.id,
            toPortId: inPort.id,
        }
        setNodes(prev => {
            const next = [...prev, newNode]
            latestNodesRef.current = next
            return next
        })
        setConnections(prev => {
            const next = [...prev, connection]
            latestConnectionsRef.current = next
            return next
        })
        bumpNodeZOrder([newNode.id])
        emitAction({ type: "addNodeWithConnection", node: newNode, connection })
        handleNodeSelect(newNode.id, {} as SelectModifiers)
        // graphRef is already synced; the tick lets the pipeline register.
        setTimeout(() => handleButtonPress(newNode.id, "videoTimelapse", "renderButton"), 0)
    }, [latestNodesRef, latestConnectionsRef, setNodes, setConnections,
        bumpNodeZOrder, emitAction, handleNodeSelect, handleButtonPress])

    return { handleMakeTimelapse }
}
