// In document/, not node-graph/: nodePackage serializes interiors through it,
// and in node-graph it made the two modules import each other. The inverse,
// subgraphToRuntimeGraph, is in node-graph/graph-container.ts (it needs
// createGraphNode).

import type { Graph } from "../graph-model"
import type { MageGraph } from "./mage-format/types"
import type { ActionBarData, SubgraphInternalGraph } from "./types"
import { getNodeRegistry } from "../nodes"

/** Pass the open frame's `actionBar` on commit, or navigating in and out
 *  wipes it. */
export function runtimeGraphToSubgraph(graph: Graph, actionBar?: ActionBarData): SubgraphInternalGraph {
    const layout: Record<string, { x: number; y: number; width?: number; height?: number; rotation?: number }> = {}
    for (const n of graph.nodes) {
        layout[n.id] = {
            x: n.x,
            y: n.y,
            ...(n.width ? { width: n.width } : {}),
            ...(n.height ? { height: n.height } : {}),
            ...(n.rotation ? { rotation: n.rotation } : {}),
        }
    }
    return {
        nodes: graph.nodes.map(n => {
            const def = getNodeRegistry().get(n.type)
            const stored: Record<string, unknown> = {
                id: n.id,
                type: n.type,
                label: n.label,
                params: (n.params ?? {}) as Record<string, unknown>,
            }
            // So open migrates interiors like top-level nodes. An unknown type
            // stays unversioned: convert.ts then leaves its params alone.
            if (def) stored.paramsVersion = def.paramsVersion ?? 1
            if (n.subgraph) stored.subgraph = n.subgraph
            if (n.exported) stored.exported = true
            // Mirrors subgraphToRuntimeGraph; without these, commit drops
            // instance links and visibility flags.
            if (n.hidden) stored.hidden = true
            if (n.minimal) stored.minimal = true
            if (n.managedBy) stored.managedBy = n.managedBy
            if (n.instanceOf) stored.instanceOf = n.instanceOf
            return stored as unknown as MageGraph["nodes"][number]
        }),
        connections: graph.connections.map(c => ({
            fromNodeId: c.fromNodeId,
            fromPortId: c.fromPortId,
            toNodeId: c.toNodeId,
            toPortId: c.toPortId,
            ...(c.managed ? { managed: true } : {}),
        })),
        layout,
        ...(actionBar ? { actionBar } : {}),
    }
}
