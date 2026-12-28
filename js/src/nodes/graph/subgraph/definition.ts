// External ports come from `params.portSlots` — reconciled against exported
// primitive nodes inside the subgraph by `commitSubgraph`. The wrapper also
// carries `params.assetSlots` (Brush / Subgraph / non-IO Image) which are
// rendered as rows below the ports and can be re-exported one layer up.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { SubgraphParams, PortSlot } from "../../../node-types"

export const subgraphNode: NodeDefinition<"subgraph"> = {
    type: "subgraph",
    displayName: "Subgraph",
    searchAliases: ["group", "nest"],
    description: "A group of nodes packed into one. Double-click to open it.",
    category: "FILTERS",
    width: 200,
    capabilities: {
        sizing: { kind: "portSlots" },
        suppressAutoHeader: true,
        // Its image slots follow their input, as a filter's do (#1060): wired
        // from a video, it gives a video, its inside run on each frame.
        followsInput: true,
    },

    ports: {
        inputs: [],
        outputs: [],
    },

    parameters: {},

    getDefaultParams(): SubgraphParams {
        return {
            portSlots: [],
            assetSlots: [],
        }
    },

    async execute(
        params: SubgraphParams,
        _context: ExecutionContext,
    ): Promise<PortOutput[]> {
        // Interiors run natively (Pipeline::ExecuteSubgraphReentrantly), never
        // through this executor. It is reached only without the child-graph
        // provider (production installs it on `useGraphHistory` mount), and
        // with no JS scheduler left to fall back on, it outputs empty.
        const outputManifest = params.portSlots.filter((p: PortSlot) => p.direction === "output")
        return outputManifest.map(p => ({
            portId: `out-${p.nodeId}`,
            output: { type: "empty" as const },
        }))
    },

    getInstanceSharedState(sourceNode) {
        // The graph is a sidecar on the source node, not in params.
        const sg = (sourceNode as typeof sourceNode & { subgraph?: unknown }).subgraph
        return sg !== undefined ? { internalGraph: sg } : {}
    },

    getInlineSummary(node, params) {
        // The generic params dump would miss the nested nodes (a sidecar).
        const sg = node.subgraph as { nodes?: unknown[] } | undefined
        const nestedCount = Array.isArray(sg?.nodes) ? sg.nodes.length : 0
        const ports = Array.isArray(params.portSlots) ? params.portSlots.length : 0
        const assets = Array.isArray(params.assetSlots) ? params.assetSlots.length : 0
        const nestedLabel = nestedCount === 1 ? "1 nested node" : `${nestedCount} nested nodes`
        if (ports === 0 && assets === 0) return nestedLabel
        const extras: string[] = []
        if (ports > 0) extras.push(`${ports} port${ports === 1 ? "" : "s"}`)
        if (assets > 0) extras.push(`${assets} asset slot${assets === 1 ? "" : "s"}`)
        return `${nestedLabel}, ${extras.join(", ")}`
    },
}
