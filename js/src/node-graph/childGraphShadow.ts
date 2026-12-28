// Mirrors each subgraph node's interior (the JS sidecar is the editing
// authority) as a native child GraphCore the scheduler re-enters, and links
// the parent's `NodeData.subgraph` to it. A provider on the graph-model funnel
// (graph-model can't import the sidecar expansion that lives here); the
// native converters are shared, so the child push is byte-identical to the
// root's. Children are keyed by node UUID and reused (a stable GraphId), and
// released when their node leaves a push. With no child mirrored, a subgraph
// node outputs nothing. An instance (`instanceOf`, no sidecar of its own)
// links to its source's child graph, so it runs the same interior with its
// own inputs (#877). Each inside is pushed with the root's edge set
// (pipelineConnections): an image instance in there gets its source's feed,
// as on the board (#894).

import type { Graph, GraphNode } from "../graph-model"
import {
    nodeToNative,
    connectionToNative,
    pipelineConnections,
    registerAllNodeTypeSchemas,
    setChildGraphSyncProvider,
} from "../graph-model"
import type { GraphHandle } from "../magerie"
import type { PortSlot } from "../document"
import { subgraphToRuntimeGraph, type SubgraphInternalGraph } from "./graph-container"

// Subgraph node UUID, any depth.
const childHandles = new Map<string, GraphHandle>()

// So imperative runs that bind specific interiors (transition graphs) use
// the manifest's stable render order, not native's unordered ListNodeIds().
const childSlots = new Map<string, PortSlot[]>()

/** Depth-first, so nested links exist when this level is built. */
function ensureChildGraph(node: GraphNode, links: Map<string, string>, seen: Set<string>): void {
    const sidecar = node.subgraph as SubgraphInternalGraph | undefined
    if (!sidecar) return

    let handle = childHandles.get(node.id)
    if (!handle) {
        const created = magerie.graph.create()
        if (!created) return
        handle = created
        registerAllNodeTypeSchemas(handle)
        childHandles.set(node.id, handle)
    }

    const runtime = subgraphToRuntimeGraph(sidecar)
    for (const inner of runtime.nodes) {
        if (inner.subgraph) ensureChildGraph(inner, links, seen)
    }
    linkInstances(runtime.nodes, links)

    const nodes = runtime.nodes.map((inner) => nodeToNative(inner, links.get(inner.id)))
    const connections = pipelineConnections(runtime.nodes, runtime.connections, undefined).map(connectionToNative)
    if (!handle.setGraph(nodes, connections)) {
        console.warn(
            "[child-graph-shadow] native rejected child setGraph for subgraph node",
            node.id, "(", nodes.length, "nodes,", connections.length, "connections )",
        )
    }
    links.set(node.id, handle.id)
    seen.add(node.id)

    const slots = (node.params as { portSlots?: PortSlot[] } | undefined)?.portSlots
    if (slots) childSlots.set(node.id, slots)
    else childSlots.delete(node.id)
}

/** A Subgraph instance carries no sidecar: it runs its source's child graph,
 *  which this level has already linked (an instance sits beside its source).
 *  A cross-document source (`mal:`, `userLib:`) has no child graph here. */
function linkInstances(nodes: ReadonlyArray<GraphNode>, links: Map<string, string>): void {
    for (const n of nodes) {
        if (n.subgraph || !n.instanceOf || n.type !== "subgraph") continue
        const source = links.get(n.instanceOf)
        if (source) links.set(n.id, source)
    }
}

/** Returns nodeId -> childGraphId for the parent push. */
function syncChildGraphs(graph: Graph): Map<string, string> {
    const links = new Map<string, string>()
    const seen = new Set<string>()
    for (const n of graph.nodes) {
        if (n.subgraph) ensureChildGraph(n, links, seen)
    }
    linkInstances(graph.nodes, links)

    for (const [nodeId, handle] of childHandles) {
        if (!seen.has(nodeId)) {
            try { handle.release() } catch { /* test env best-effort */ }
            childHandles.delete(nodeId)
            childSlots.delete(nodeId)
        }
    }
    return links
}

let installed = false

/** Runtime-call-only, never at module load: esbuild's lazy `__esm` init can
 *  run this module before graph-model's `let childGraphSyncProvider = null`,
 *  which then wipes the registration. Called from useGraphHistory, before the
 *  first sync. */
export function installChildGraphSyncProvider(): void {
    if (installed) return
    installed = true
    setChildGraphSyncProvider(syncChildGraphs)
}

export function _resetChildGraphsForTests(): void {
    for (const [, handle] of childHandles) {
        try { handle.release() } catch { /* test env best-effort */ }
    }
    childHandles.clear()
    childSlots.clear()
}

export function getChildGraphId(subgraphNodeId: string): string | undefined {
    return childHandles.get(subgraphNodeId)?.id
}

/** As of the last sync, in stable render order. */
export function getChildGraphPortSlots(subgraphNodeId: string): readonly PortSlot[] | undefined {
    return childSlots.get(subgraphNodeId)
}
