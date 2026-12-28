// The smallest document with one subgraph boundary in each direction, for
// isolating subgraph bugs the 44-node health globe is too big for:
//
//   Source (SDF circle)  ->  [ Inner: Flip (invert) ]  ->  Soften (blur)
//
// The middle node is wrapped by the SAME shipped convert flow the globe uses
// (convertSelectionToSubgraph), with the same stable-id renaming, so a
// failure here is in the subgraph tech, not the globe.

import type { DocumentGraph } from "../document"
import type { Graph, GraphNode } from "../graph-model"
import { retargetPortId } from "../graph-model"
import type { FixtureSpec } from "./runner"
import { FixtureBuilder } from "./helpers"
import { createGraphNode, convertSelectionToSubgraph } from "../node-graph"

export function buildSubgraphMinFlat(): DocumentGraph {
    const g = new FixtureBuilder()

    const source = g.addNode({
        type: "sdfShape",
        x: 100, y: 200,
        label: "Source",
        params: {
            shape: "circle", size: 1.0,
            fillColor: "#ffffff", edgeColor: "#ffffff", backgroundColor: "#000000",
            width: 512, height: 512,
        },
    })

    const flip = g.addNode({
        type: "invert",
        x: 460, y: 200,
        label: "Flip",
        params: {},
    })

    const soften = g.addNode({
        type: "blur",
        x: 820, y: 200,
        label: "Soften",
        params: { radius: 6 },
    })

    g.connect(source, "out-image", flip, "in-image")
    g.connect(flip, "out-image", soften, "in-image")

    return g.build()
}

export function buildSubgraphMin(): DocumentGraph {
    const flat = buildSubgraphMinFlat()
    let g: Graph = {
        nodes: flat.nodes.map(n => createGraphNode({ type: n.type, x: n.x, y: n.y, label: n.label, id: n.id, params: n.params as never })),
        connections: flat.connections.map(c => ({ ...c })),
    }
    const renameWrapper = (graph: Graph, oldId: string, newId: string): Graph => ({
        nodes: graph.nodes.map(n => n.id !== oldId ? n : {
            ...n, id: newId,
            inputs: n.inputs.map(p => ({ ...p, id: retargetPortId(p.id, oldId, newId) })),
            outputs: n.outputs.map(p => ({ ...p, id: retargetPortId(p.id, oldId, newId) })),
        }),
        connections: graph.connections.map(c => ({
            ...c,
            fromNodeId: c.fromNodeId === oldId ? newId : c.fromNodeId,
            toNodeId: c.toNodeId === oldId ? newId : c.toNodeId,
            fromPortId: retargetPortId(c.fromPortId, oldId, newId),
            toPortId: retargetPortId(c.toPortId, oldId, newId),
        })),
    })

    const flipId = g.nodes.find(n => n.label === "Flip")!.id
    const res = convertSelectionToSubgraph(g, new Set([flipId]))
    if (!res) throw new Error("subgraph-min: convertSelectionToSubgraph returned null")
    g = renameWrapper(res.graph, res.wrapperId, "sg-inner")

    const nodes = g.nodes.map((n: GraphNode) => {
        const dn: Record<string, unknown> = { id: n.id, type: n.type, x: n.x, y: n.y, label: n.label, params: n.params }
        if (n.subgraph) dn.subgraph = n.subgraph
        return dn
    })
    const connections = g.connections.map((c, i) => ({ ...c, id: `sgmin-c-${i}` }))
    return { nodes: nodes as unknown as DocumentGraph["nodes"], connections }
}

export const subgraphMinSpec: FixtureSpec = {
    name: "Subgraph Minimal Repro",
    description: "Smallest document exercising one subgraph boundary each way: SDF circle -> [subgraph: invert] -> blur. Built with the same convert flow as the health globe. Debug the subgraph tech here.",
    outputPath: "fixtures/subgraph-min.mage",
    build: buildSubgraphMin,
}
