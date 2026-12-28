// Pushes each definition's `getInstanceSharedState` onto its instances, and
// onto the sources too, since executors read instance state, not the node.
// Shared with the e2e harnesses on purpose: a harness that skips these calls
// misses every bug living in getInstanceSharedState.
// `syncInstanceSharedState` after every full setPipelineGraph,
// `syncSingleNodeSharedState` after every incremental addNode.

import type { GraphNode } from "../graph-model"
import type { ExecutableNode, SyncInstanceStateOptions } from "./types"
import { getNodeRegistry } from "../nodes"

/** Sources first, so instances copy their now-current state. */
export function syncInstanceSharedState(
    nodes: ExecutableNode[],
    getNodeInstanceState: <T = unknown>(nodeId: string, key: string) => T | undefined,
    setNodeInstanceState: (nodeId: string, key: string, value: unknown) => void,
    options?: SyncInstanceStateOptions,
): void {
    const registry = getNodeRegistry()
    // Structurally a GraphNode; only the narrowed params/type block assignment.
    const asGraphNode = (n: ExecutableNode): GraphNode => n as unknown as GraphNode

    for (const node of nodes) {
        if (node.instanceOf) continue
        const def = registry.get(node.type)
        if (!def?.getInstanceSharedState) continue
        const getOwnState = <T,>(key: string) => getNodeInstanceState<T>(node.id, key)
        const shared = def.getInstanceSharedState(asGraphNode(node), getOwnState)
        for (const [key, value] of Object.entries(shared)) {
            setNodeInstanceState(node.id, key, value)
        }
    }

    // A cross-doc source gets an empty state reader: its library is read-only,
    // so it has no live paint state.
    for (const node of nodes) {
        if (!node.instanceOf) continue
        const local = nodes.find(n => n.id === node.instanceOf)
        if (local) {
            const def = registry.get(local.type)
            if (!def?.getInstanceSharedState) continue
            const getSourceState = <T,>(key: string) => getNodeInstanceState<T>(local.id, key)
            const shared = def.getInstanceSharedState(asGraphNode(local), getSourceState)
            for (const [key, value] of Object.entries(shared)) {
                setNodeInstanceState(node.id, key, value)
            }
            continue
        }
        const cross = options?.resolveCrossDocSource?.(node.instanceOf)
        if (!cross) continue
        const def = registry.get(cross.type)
        if (!def?.getInstanceSharedState) continue
        const noState = <T,>(_key: string): T | undefined => undefined
        const shared = def.getInstanceSharedState(cross, noState)
        for (const [key, value] of Object.entries(shared)) {
            setNodeInstanceState(node.id, key, value)
        }
    }
}

/** From the addNode handler, so the node executes before the next full
 *  rebuild. A source (e.g. a pasted one) writes its own state. */
export function syncSingleNodeSharedState(
    addedNode: GraphNode,
    allNodes: GraphNode[],
    getNodeInstanceState: <T = unknown>(nodeId: string, key: string) => T | undefined,
    setNodeInstanceState: (nodeId: string, key: string, value: unknown) => void,
    options?: SyncInstanceStateOptions,
): void {
    const registry = getNodeRegistry()
    let sourceNode: GraphNode | undefined
    let getSourceState: <T>(key: string) => T | undefined
    if (addedNode.instanceOf) {
        const local = allNodes.find(n => n.id === addedNode.instanceOf)
        if (local) {
            sourceNode = local
            getSourceState = <T,>(key: string) => getNodeInstanceState<T>(local.id, key)
        } else {
            const cross = options?.resolveCrossDocSource?.(addedNode.instanceOf)
            if (!cross) return
            sourceNode = cross
            getSourceState = <T,>(_key: string): T | undefined => undefined
        }
    } else {
        sourceNode = addedNode
        getSourceState = <T,>(key: string) => getNodeInstanceState<T>(addedNode.id, key)
    }
    const def = registry.get(sourceNode.type)
    if (!def?.getInstanceSharedState) return
    const shared = def.getInstanceSharedState(sourceNode, getSourceState)
    for (const [key, value] of Object.entries(shared)) {
        setNodeInstanceState(addedNode.id, key, value)
    }
}
