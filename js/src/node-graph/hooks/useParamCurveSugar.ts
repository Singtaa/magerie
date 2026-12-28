// Alt-click on an aligned-port param: the After Effects stopwatch as a visible
// node. Spawns a Curve seeded at the playhead, wired into the param, and
// selects it; a curve-driven param selects its Curve instead. One undo entry
// (addNodeWithConnection, as useDefaultNodeSpawn).

import { useCallback } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, Connection as ConnectionData, NodeGraphAction } from "../types"
import { isSamePortId } from "../../graph-model"
import { createGraphNode } from "../nodeFactory"
import { generateConnectionId } from "../../document"
import { nodeRegistry } from "../../nodes"
import type { NumberParameterSchema, SliderParameterSchema } from "../../nodes"
import type { PlaybackStore } from "../../pipeline"

export interface UseParamCurveSugarOptions {
    latestNodesRef: MutableRefObject<GraphNode[]>
    latestConnectionsRef: MutableRefObject<ConnectionData[]>
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    setConnections: Dispatch<SetStateAction<ConnectionData[]>>
    bumpNodeZOrder: (ids: Iterable<string>) => void
    emitAction: (action: NodeGraphAction) => void
    selectNodes: (ids: string[]) => void
    playbackStore?: PlaybackStore
}

const CURVE_NODE_GAP = 60

export function useParamCurveSugar(options: UseParamCurveSugarOptions): {
    altClickParam: (nodeId: string, paramKey: string) => void
} {
    const {
        latestNodesRef, latestConnectionsRef, setNodes, setConnections,
        bumpNodeZOrder, emitAction, selectNodes, playbackStore,
    } = options

    const altClickParam = useCallback((nodeId: string, paramKey: string) => {
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        if (!node) return
        const alignedPort = node.inputs.find(p => p.alignWithParam === paramKey)
        if (!alignedPort) return

        // A non-curve driver is left alone: an alt-click must not replace
        // a deliberate wire.
        const existing = latestConnectionsRef.current.find(c =>
            c.toNodeId === nodeId && isSamePortId(nodeId, c.toPortId, alignedPort.id))
        if (existing) {
            const driver = latestNodesRef.current.find(n => n.id === existing.fromNodeId)
            if (driver?.type === "curve") {
                bumpNodeZOrder([driver.id])
                selectNodes([driver.id])
            }
            return
        }

        const def = nodeRegistry.get(node.type)
        const schema = def?.parameters?.[paramKey] as SliderParameterSchema | NumberParameterSchema | undefined
        if (!schema || (schema.type !== "slider" && schema.type !== "number")) return
        const raw = (node.params as Record<string, unknown> | undefined)?.[paramKey]
        const currentValue = typeof raw === "number" && Number.isFinite(raw) ? raw : schema.default
        const playhead = playbackStore?.getSnapshot().currentTime ?? 0

        // The param's range; unbounded params get a window around the value.
        const vMin = schema.min ?? Math.min(0, currentValue)
        const vMax = schema.max ?? Math.max(1, Math.abs(currentValue) * 2 || 1)
        const curveNode = createGraphNode({
            type: "curve",
            x: 0,
            y: 0,
            params: {
                points: [{ t: playhead, v: currentValue }],
                duration: Math.max(5, Math.ceil(playhead + 1)),
                vMin,
                vMax,
            },
        })
        curveNode.x = node.x - (curveNode.width ?? 260) - CURVE_NODE_GAP
        curveNode.y = node.y

        const connection: ConnectionData = {
            id: generateConnectionId(),
            fromNodeId: curveNode.id,
            fromPortId: `${curveNode.id}-out-value`,
            toNodeId: nodeId,
            toPortId: alignedPort.id,
        }

        setNodes(prev => {
            const next = [...prev, curveNode]
            latestNodesRef.current = next
            return next
        })
        setConnections(prev => {
            const next = [...prev, connection]
            latestConnectionsRef.current = next
            return next
        })
        bumpNodeZOrder([curveNode.id])
        emitAction({ type: "addNodeWithConnection", node: curveNode, connection })
        selectNodes([curveNode.id])
    }, [latestNodesRef, latestConnectionsRef, setNodes, setConnections, bumpNodeZOrder, emitAction, selectNodes, playbackStore])

    return { altClickParam }
}
