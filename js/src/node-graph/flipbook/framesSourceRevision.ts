// The Import Frames cue hides while the flipbook holds the wired source's
// current frames. A Frame Baker's marker is `lastBakeAt` (its descriptor
// revision too). Producers without a marker return undefined and the cue
// stays: an offer costs a click, a missing one looks like a broken wire.

import type { GraphNode, Connection } from "../types"

/** Undefined with no wire or no marker. */
export function framesSourceRevision(
    nodeId: string,
    connections: Connection[],
    nodeMap: Map<string, GraphNode>,
): number | undefined {
    const srcId = connections.find(c => c.toNodeId === nodeId && c.toPortId.includes("in-frames"))?.fromNodeId
    const src = srcId ? nodeMap.get(srcId) : undefined
    const at = src?.type === "frameBaker" ? (src.params as Record<string, unknown> | undefined)?.lastBakeAt : undefined
    return typeof at === "number" && at > 0 ? at : undefined
}
