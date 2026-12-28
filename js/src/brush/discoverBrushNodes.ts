import type { Connection } from "../graph-model"
import type { NodeLike } from "./types"

interface StoredSubgraph {
    nodes?: unknown
    connections?: unknown
}

/** Every brush's `in-shape` texture, nested subgraphs included, as
 *  `node:${brushId}` in `out`. All of them, ahead of time: a brush inside a
 *  subgraph resolved lazily on navigating in would miss a frame. */
export function resolveBrushShapeTextures(
    nodes: readonly NodeLike[],
    connections: readonly Connection[],
    nodeOutputTextures: Map<string, string>,
    out: Map<string, string>,
): void {
    for (const n of nodes) {
        if (n.type === "brush") {
            const conn = connections.find(c =>
                c.toNodeId === n.id && (c.toPortId === "in-shape" || c.toPortId === `${n.id}-in-shape`)
            )
            if (conn) {
                const texId = nodeOutputTextures.get(conn.fromNodeId)
                if (texId) out.set(`node:${n.id}`, texId)
            }
        }
        const inner = n.subgraph as StoredSubgraph | undefined
        if (inner && Array.isArray(inner.nodes)) {
            const innerConnections = (Array.isArray(inner.connections) ? inner.connections : []) as Connection[]
            resolveBrushShapeTextures(inner.nodes as NodeLike[], innerConnections, nodeOutputTextures, out)
        }
    }
}
