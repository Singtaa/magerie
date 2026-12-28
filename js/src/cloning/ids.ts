// Port ids are `<nodeId>-<portKey>`, unique across the graph; a regenerated
// node id swaps that prefix with graph-model's `retargetPortId`.

import { retargetPortId } from "../graph-model"

/** For a whole interior re-keyed at once: `idMap` is old -> new node id. */
export function remapPortIdViaMap(
    portId: string,
    idMap: ReadonlyMap<string, string>,
): string {
    for (const [oldId, newId] of idMap) {
        const moved = retargetPortId(portId, oldId, newId)
        if (moved !== portId) return moved
    }
    return portId
}
