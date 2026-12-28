// A filtered Image layer carries the filter's interior in instance state
// (`filterGraph:<layer>`, `filterGraphId:<layer>`), outside the cache key, so
// an edit inside the filter must invalidate the node.
// Compared by value: every read of instance state is a new object.

import { getChildGraphId } from "../node-graph"
import type { FilterGraphState } from "./types"

/** Returns whether a filter graph changed (and `invalidate` ran). */
export function mirrorLayerFilterGraphs(
    imageNodeId: string,
    layers: ReadonlyArray<{ id: string; filterNodeId?: string }> | undefined,
    findNode: (id: string) => { subgraph?: unknown } | undefined,
    state: FilterGraphState,
    invalidate?: ((nodeId: string) => void) | null,
): boolean {
    let changed = false
    for (const layer of layers ?? []) {
        const sg = layer.filterNodeId ? findNode(layer.filterNodeId)?.subgraph : undefined
        const key = `filterGraph:${layer.id}`
        if (JSON.stringify(state.get(imageNodeId, key) ?? null) !== JSON.stringify(sg ?? null)) changed = true
        state.set(imageNodeId, key, sg ?? undefined)
        state.set(imageNodeId, `filterGraphId:${layer.id}`,
            sg && layer.filterNodeId ? (getChildGraphId(layer.filterNodeId) ?? undefined) : undefined)
    }
    if (changed && invalidate) invalidate(imageNodeId)
    return changed
}
