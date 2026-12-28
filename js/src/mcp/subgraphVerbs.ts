// graph_action's two subgraph verbs over explicit node ids: convertToSubgraph
// (Cmd+G) and exportOpenPorts (Cmd+Shift+G), the app's only way to give a
// wrapper ports.
//
// The live level runs the UI's own bridge path (useGraphCommandBridge), so
// annotations, the mutation guard and the undo label match a user's command.
// A stored interior (graphPath below the user) runs the same pure functions
// here; the caller commits the interior as one undoable step.

import type { Graph } from "../graph-model"
import { convertSelectionToSubgraph, createInterfacesForOpenPorts } from "../node-graph"
import type { SubgraphEditResult } from "../node-graph"
import type { SubgraphVerbResult } from "./types"

export type SubgraphVerb = "convertToSubgraph" | "exportOpenPorts"

/** Requested ids with no node on the level the verb ran on. */
function unknownIn(graph: Graph, nodeIds: readonly string[]): string[] {
    const present = new Set(graph.nodes.map(n => n.id))
    return nodeIds.filter(id => !present.has(id))
}

function unknownNote(unknownIds: readonly string[]): string {
    return `nodeIds not found on this level: ${unknownIds.map(id => JSON.stringify(id)).join(", ")}`
}

/** The error an agent gets back, per verb and reason. */
export function subgraphVerbError(
    verb: SubgraphVerb,
    reason: "blocked" | "nothing" | "no-bridge",
    unknownIds: readonly string[] = [],
): string {
    if (reason === "no-bridge") return "No graph bridge available"
    if (reason === "blocked") {
        return "Blocked: the user has a paint tool active or is mid-gesture, and the app holds Convert to Subgraph / " +
            "Export Open Ports until they finish. Ask them to switch to the Select tool, then retry."
    }
    const nothing = verb === "convertToSubgraph"
        ? "No convertible nodes among nodeIds (check them against the graph resource)"
        : "No open ports to export on those nodes: every port is already wired, or none can be exported"
    return unknownIds.length > 0 ? `${nothing}. ${unknownNote(unknownIds)}` : nothing
}

/** A success that skipped some ids says which, first, so an agent does not
 *  read "wrapped" as "wrapped everything I sent". */
function okResult(ids: string[], warnings: string[], unknownIds: readonly string[]): SubgraphVerbResult {
    return { ok: true, ids, warnings: unknownIds.length > 0 ? [`${unknownNote(unknownIds)} (skipped)`, ...warnings] : warnings }
}

/** A live bridge outcome as graph_action reports it. */
export function fromBridgeResult(verb: SubgraphVerb, r: SubgraphEditResult): SubgraphVerbResult {
    if (r.ok) return okResult(r.ids, r.warnings, r.unknownIds)
    return { ok: false, error: subgraphVerbError(verb, r.reason, r.reason === "nothing" ? r.unknownIds : []) }
}

/** The stored-interior path: the pure function the bridge wraps, on `graph`. */
export function applySubgraphVerb(
    graph: Graph,
    verb: SubgraphVerb,
    nodeIds: readonly string[],
): { graph: Graph; result: SubgraphVerbResult } {
    const ids = new Set(nodeIds)
    const unknownIds = unknownIn(graph, [...ids])
    const nothing = { graph, result: { ok: false as const, error: subgraphVerbError(verb, "nothing", unknownIds) } }
    if (verb === "convertToSubgraph") {
        const res = convertSelectionToSubgraph(graph, ids)
        if (!res) return nothing
        return { graph: res.graph, result: okResult([res.wrapperId], res.warnings, unknownIds) }
    }
    const res = createInterfacesForOpenPorts(graph, ids)
    if (!res || res.createdIds.length === 0) return nothing
    return { graph: res.graph, result: okResult(res.createdIds, res.warnings, unknownIds) }
}
