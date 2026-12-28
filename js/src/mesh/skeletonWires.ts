// Which Mesh nodes wear which Skeleton, read from the board
// (docs/design/3d-skeleton-wiring.md): a Mesh node's output wired into a
// Skeleton node's Mesh input (in-mesh-1 to in-mesh-16). A Mesh wears one
// Skeleton: a wire into a second one moves it.

import { forEachLevel, toLocalPortId } from "../graph-model"
import type { Connection, DeepNode } from "../graph-model"

type WireEnds = Pick<Connection, "fromNodeId" | "fromPortId" | "toNodeId" | "toPortId">

/** The Mesh input's number a wire ends on (in-mesh-n), or 0 for another
 *  port. Only the Skeleton node has numbered Mesh inputs (the Bake node's
 *  is the bare in-mesh). */
function meshInputNumber(c: WireEnds): number {
    if (toLocalPortId(c.fromNodeId, c.fromPortId) !== "out-mesh") return 0
    const m = /^in-mesh-(\d+)$/.exec(toLocalPortId(c.toNodeId, c.toPortId))
    return m ? Number(m[1]) : 0
}

/** True when a Mesh node is wired into `skeletonNodeId`'s Mesh 1: it then
 *  stands in for the node's own mesh (docs/design/3d-skeleton-mesh-ports.md 4). */
export function skeletonMeshOneWired(connections: readonly WireEnds[], skeletonNodeId: string): boolean {
    return connections.some(c => c.toNodeId === skeletonNodeId && meshInputNumber(c) === 1)
}

/** The Mesh nodes wired into `skeletonNodeId`, by input number (Mesh 1
 *  first), each once. */
export function skeletonWearers(connections: readonly WireEnds[], skeletonNodeId: string): string[] {
    const wired = connections
        .filter(c => c.toNodeId === skeletonNodeId)
        .map(c => ({ n: meshInputNumber(c), mesh: c.fromNodeId }))
        .filter(w => w.n > 0)
        .sort((a, b) => a.n - b.n)
    return [...new Set(wired.map(w => w.mesh))]
}

/** Each Mesh node's Skeleton, by mesh node id, every level. */
export function skeletonWires<L extends { nodes: ReadonlyArray<DeepNode & { id: string }>; connections?: readonly WireEnds[] }>(graph: L): Map<string, string> {
    const out = new Map<string, string>()
    forEachLevel(graph, level => {
        for (const c of level.connections ?? []) {
            if (meshInputNumber(c) > 0) out.set(c.fromNodeId, c.toNodeId)
        }
    })
    return out
}

/** The wires a new one moves out: a Mesh wired into a Skeleton's Mesh input
 *  leaves the Skeleton input it had (on another Skeleton or this one), in
 *  the same step. Its other wires (a Scene's, a Bake's) stay. */
export function skeletonWiresMoved<C extends WireEnds>(connections: readonly C[], wire: WireEnds): C[] {
    if (meshInputNumber(wire) === 0) return []
    return connections.filter(c => c.fromNodeId === wire.fromNodeId && meshInputNumber(c) > 0
        && !(c.toNodeId === wire.toNodeId && toLocalPortId(c.toNodeId, c.toPortId) === toLocalPortId(wire.toNodeId, wire.toPortId)))
}
