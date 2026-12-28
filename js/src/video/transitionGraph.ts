import type { TransitionGraphInterface } from "./types"
// Transition graphs (#456 / #419 V3b) — the subgraph-shape contract for
// custom junction transitions, shared by the drag machinery (validity at
// alt-drag begin), the wedge menu (board scan), and the live frame
// provider (interior-id resolution at serve time).
//
// Purely structural over a portSlots-like manifest (nodeId + type +
// direction, in the wrapper's stable render order — interior Y position),
// so this stays a LEAF module like the rest of video/.

/** Resolve a subgraph's transition interface from its port manifest, or
 *  null when the shape doesn't qualify: exactly 2 image inputs, exactly
 *  1 image output, and at least 1 number input (the progress port). */
export function transitionGraphInterface(
    portManifest: ReadonlyArray<{ nodeId: string; type: string; direction: string }>,
): TransitionGraphInterface | null {
    const imageInputs = portManifest.filter(p => p.direction === "input" && p.type === "image")
    if (imageInputs.length !== 2) return null
    const imageOutputs = portManifest.filter(p => p.direction === "output" && p.type === "image")
    if (imageOutputs.length !== 1) return null
    const numberInputs = portManifest.filter(p => p.direction === "input" && p.type === "number")
    if (numberInputs.length < 1) return null
    return {
        outNodeId: imageInputs[0].nodeId,
        inNodeId: imageInputs[1].nodeId,
        progressNodeId: numberInputs[0].nodeId,
    }
}

/** True when the manifest qualifies as a transition graph (2 image in +
 *  1 number in + 1 image out). The junction alt-drop / wedge-menu
 *  counterpart of isValidFilterSubgraph. */
export function isValidTransitionSubgraph(
    portManifest: ReadonlyArray<{ nodeId: string; type: string; direction: string }>,
): boolean {
    return transitionGraphInterface(portManifest) !== null
}

/** Scan board nodes for transition-graph subgraphs (the wedge-menu
 *  registry). Canonical sources only — instances mirror their source.
 *  Structural over the graph-model node shape so this module stays leaf. */
export function listTransitionGraphsFromNodes(
    nodes: Iterable<{ id: string; type: string; label?: string; instanceOf?: string; params?: unknown }>,
): Array<{ ref: string; label: string }> {
    const out: Array<{ ref: string; label: string }> = []
    for (const n of nodes) {
        if (n.type !== "subgraph" || n.instanceOf) continue
        const slots = (n.params as { portSlots?: Array<{ nodeId: string; type: string; direction: string }> } | undefined)?.portSlots
        if (!slots || !isValidTransitionSubgraph(slots)) continue
        out.push({ ref: n.id, label: n.label || "Transition" })
    }
    return out
}
