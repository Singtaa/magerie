// Applies every key in ONE state pass and ONE history entry: all but the last
// action ride interim and the last finalizes. handleParamChange can't: its
// final path applies only its own key, dropping a cross-key interim one.
// `size` rides along in the same entry, for a node whose size follows the
// edit (a Webpage address that is a video takes the video's aspect).

import type { MutableRefObject } from "react"
import type { GraphNode, NodeGraphAction } from "./types"
import { committedNodeHeight } from "./nodeFactory"

export function commitParamsChange(opts: {
    nodeId: string
    entries: Array<{ paramKey: string; value: unknown }>
    size?: { width: number; height: number }
    latestNodesRef: MutableRefObject<GraphNode[]>
    setNodes: (updater: (prev: GraphNode[]) => GraphNode[]) => void
    emitAction: (action: NodeGraphAction) => void
}): void {
    const { nodeId, entries, size, latestNodesRef, setNodes, emitAction } = opts
    const prevParams = latestNodesRef.current.find(n => n.id === nodeId)?.params
    // An all-no-op call must not open a gesture.
    const changed = entries.filter(e => prevParams?.[e.paramKey] !== e.value)
    if (changed.length === 0) return
    const merged: Record<string, unknown> = {}
    for (const e of changed) merged[e.paramKey] = e.value

    const applyUpdate = (nodes: GraphNode[]): GraphNode[] => nodes.map((node) => {
        if (node.id !== nodeId && node.instanceOf !== nodeId) return node
        const newParams = { ...node.params, ...merged }
        if (size && node.id === nodeId) return { ...node, params: newParams, width: size.width, height: size.height }
        const height = committedNodeHeight(node, newParams)
        return { ...node, params: newParams, height }
    })
    setNodes((prev) => {
        const next = applyUpdate(prev)
        latestNodesRef.current = next
        return next
    })

    // Interim, so the last param action closes the one entry.
    if (size) emitAction({ type: "resizeNode", nodeId, width: size.width, height: size.height, interim: true })

    changed.forEach((e, i) => {
        // Interim and FIRST, so the main action closes the gesture.
        for (const n of latestNodesRef.current) {
            if (n.instanceOf === nodeId) {
                emitAction({
                    type: "paramChange",
                    nodeId: n.id,
                    paramKey: e.paramKey,
                    value: e.value,
                    interim: true,
                    transient: false,
                })
            }
        }
        emitAction({
            type: "paramChange",
            nodeId,
            paramKey: e.paramKey,
            value: e.value,
            previousValue: prevParams?.[e.paramKey],
            interim: i < changed.length - 1,
            transient: false,
        })
    })
}
