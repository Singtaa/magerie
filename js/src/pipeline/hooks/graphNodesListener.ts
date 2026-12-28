import type { GraphNodesListener, GraphNodesTarget } from "./types"
// Called by usePipeline's setGraph and addNode once the engine has the nodes,
// before the debounced execute. The eviction persister uses it to stage the
// saved layers of a deleted Image node that undo brings back after its paint
// session was persisted and released, when the native instance-state LRU has
// dropped everything the node had.

let listener: GraphNodesListener | null = null

export function setGraphNodesListener(next: GraphNodesListener | null): void {
    listener = next
}

export function notifyGraphNodes(nodeIds: readonly string[], target: GraphNodesTarget): void {
    listener?.(nodeIds, target)
}
