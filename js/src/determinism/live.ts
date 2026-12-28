// Nodes whose content is live:
// a Webpage renders a page as it is now, a Terminal runs a shell. A replay's
// check counts their own way as expected, not drift, and the same for every
// node their output reaches.

import type { LiveGraph } from "./types"

/** The node types whose content is live. */
const LIVE_NODE_TYPES: readonly string[] = ["webpage", "terminal"]

export function isLiveNodeType(type: string): boolean {
    return LIVE_NODE_TYPES.includes(type)
}

function holdsLive(graph: LiveGraph | undefined, seen: Set<LiveGraph>): boolean {
    if (!graph || seen.has(graph)) return false
    seen.add(graph)
    return graph.nodes.some(n => isLiveNodeType(n.type) || holdsLive(n.subgraph, seen))
}

/** The ids, at this level, of every node a live node reaches: a live node, a
 *  Subgraph holding one at any depth (and its instances), and every node
 *  wired after one of those. */
export function liveReach(graph: LiveGraph): Set<string> {
    const live = new Set<string>()
    for (const n of graph.nodes) {
        if (isLiveNodeType(n.type) || holdsLive(n.subgraph, new Set())) live.add(n.id)
    }
    for (const n of graph.nodes) {
        if (n.instanceOf && live.has(n.instanceOf)) live.add(n.id)
    }
    const after = new Map<string, string[]>()
    for (const c of graph.connections) {
        const list = after.get(c.fromNodeId)
        if (list) list.push(c.toNodeId)
        else after.set(c.fromNodeId, [c.toNodeId])
    }
    const queue = [...live]
    while (queue.length > 0) {
        for (const next of after.get(queue.pop()!) ?? []) {
            if (!live.has(next)) {
                live.add(next)
                queue.push(next)
            }
        }
    }
    return live
}
