// Whether a subgraph can be a layer's filter (its `filterNodeId`).

/**
 * Exactly 1 image output and at most 1 image input. Without an input the
 * subgraph acts as a generator, replacing the layer's image. Other ports are
 * ignored (exported primitives use their own param defaults).
 */
export function isValidFilterSubgraph(portManifest: ReadonlyArray<{ type: string; direction: string }>): boolean {
    const imageOutputs = portManifest.filter(p => p.direction === "output" && p.type === "image")
    if (imageOutputs.length !== 1) return false
    const imageInputs = portManifest.filter(p => p.direction === "input" && p.type === "image")
    return imageInputs.length <= 1
}
