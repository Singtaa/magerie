// Subgraph-organization dogfood (#436 v3): group the real health-globe graph into
// named subgraphs (Frame / Glass Dome / Liquid / Finish) via the shipped convert flow,
// and probe it as a user would. Findings are asserted where they're stable.
//
// Finding #1 (confirmed by inspection, pinned here): FixtureBuilder builds a FLAT
// DocumentGraph and cannot express subgraph nodes/sidecars - so a nested .mage has to be
// produced by scripting the convert flow on a runtime Graph, which is what this does.

import { describe, test, expect } from "./framework"
import { buildHealthGlobe, SUBGRAPH_GROUPS as GROUPS } from "../src/fixtures/health-globe"
import { createGraphNode, convertSelectionToSubgraph, runtimeGraphToSubgraph, subgraphToRuntimeGraph } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"
import "../src/nodes"   // trigger node registration (createGraphNode needs the registry)

// DocumentGraph -> runtime Graph: FixtureBuilder already prefixes ports as
// `${nodeId}-${port}`, exactly what createGraphNode produces when given the id, so the
// connections map across unchanged.
function toRuntimeGraph(): Graph {
    const doc = buildHealthGlobe()
    const nodes: GraphNode[] = doc.nodes.map(n =>
        createGraphNode({ type: n.type, x: n.x, y: n.y, label: n.label, id: n.id, params: n.params as never }))
    return { nodes, connections: doc.connections.map(c => ({ ...c })) }
}
// GROUPS is the fixture's single source of truth (Liquid / Frame / Glass Dome / Finish).

function idsFor(graph: Graph, labels: string[]): Set<string> {
    const byLabel = new Map(graph.nodes.map(n => [n.label, n.id]))
    const ids = new Set<string>()
    for (const l of labels) { const id = byLabel.get(l); if (id) ids.add(id) }
    return ids
}

describe("health-globe subgraph organization (#436 v3 dogfood)", () => {
    test("Finding #1: FixtureBuilder cannot express subgraph nodes (flat DocumentGraph only)", () => {
        const doc = buildHealthGlobe()
        // No node is a subgraph; no sidecar carrier exists on the builder output.
        expect(doc.nodes.every(n => n.type !== "subgraph")).toBe(true)
        expect("subgraphs" in doc).toBe(false)
    })

    test("convert groups into named subgraphs; boundary connections become ports; number port survives", () => {
        let graph = toRuntimeGraph()
        const flatNodeCount = graph.nodes.length
        const wrappers: { name: string; id: string; inPorts: number; outPorts: number; warnings: string[] }[] = []

        for (const [name, labels] of Object.entries(GROUPS)) {
            const ids = idsFor(graph, labels)
            const res = convertSelectionToSubgraph(graph, ids)
            expect(res).not.toBeNull()
            if (!res) return
            graph = res.graph
            const w = graph.nodes.find(n => n.id === res.wrapperId)!
            expect(w.type).toBe("subgraph")
            wrappers.push({ name, id: res.wrapperId, inPorts: w.inputs.length, outPorts: w.outputs.length, warnings: res.warnings })
        }

        // 4 wrappers replaced their groups; only the Health Globe drop-shadow (the labeled
        // output) remains flat at the top level.
        const subgraphNodes = graph.nodes.filter(n => n.type === "subgraph")
        expect(subgraphNodes.length).toBe(4)

        // Each wrapper exposes its cross-boundary ports (the globe mask fans out of Glass
        // Dome; the liquid hands off to Finish; the frame outputs its lit RGB); Finish
        // converges all three source groups into the composite.
        const glass = wrappers.find(w => w.name === "Glass Dome")!
        const liquid = wrappers.find(w => w.name === "Liquid")!
        const frame = wrappers.find(w => w.name === "Frame")!
        const finish = wrappers.find(w => w.name === "Finish")!
        expect(glass.outPorts).toBeGreaterThanOrEqual(1)    // globe mask + glass-lit + glint fan out
        expect(liquid.outPorts).toBeGreaterThanOrEqual(1)   // glowing liquid -> Finish
        expect(frame.outPorts).toBeGreaterThanOrEqual(1)    // frame cut -> Finish
        expect(finish.inPorts).toBeGreaterThanOrEqual(3)    // draws from Glass Dome + Liquid + Frame
        expect(finish.outPorts).toBeGreaterThanOrEqual(1)   // composite -> Health Globe output
        // Liquid clips the fill to the globe circle, so the globe mask (external, an
        // IMAGE) correctly surfaces as a Liquid INPUT port - the convert exposes the
        // cross-group dependency. (Observation, not a bug.)
        expect(liquid.inPorts).toBeGreaterThanOrEqual(1)

        // THE NUMBER-PORT QUESTION: Health is a Math constant (a source) fully inside the
        // Liquid group, so the number NEVER crosses a boundary - no number-typed port is
        // exposed on any wrapper. Clean. (If the number source had been left outside the
        // group, it would surface as a numeric input port instead.)
        const wrapperNodes = graph.nodes.filter(n => n.type === "subgraph")
        const numberPorts = wrapperNodes.flatMap(n => [...n.inputs, ...n.outputs]).filter(p => p.type === "number")
        expect(numberPorts.length).toBe(0)

        // No boundary connections were silently dropped (would show as warnings).
        const dropped = wrappers.flatMap(w => w.warnings).filter(x => /drop|unsupported/i.test(x))
        expect(dropped.length).toBe(0)

        // The nested graph is materially smaller at the top level than the flat one.
        expect(graph.nodes.length).toBeLessThan(flatNodeCount)

        // Liquid-tracks-number THROUGH the boundary: the whole number-driven level chain
        // (Health const -> Level remap -> Fill Box.in-param-offsetY) lives INSIDE the Liquid
        // subgraph, so the health number still drives the fill after grouping.
        const liquidWrapper = graph.nodes.find(n => n.id === wrappers.find(w => w.name === "Liquid")!.id)!
        const interior = (liquidWrapper.subgraph ?? { nodes: [] }) as { nodes: { label?: string }[] }
        const labels = new Set(interior.nodes.map(n => n.label))
        for (const need of ["Health", "Level", "Fill Box"]) expect(labels.has(need)).toBe(true)
    })

    test(".mage-level round-trip preserves each subgraph interior (sidecar serialize/deserialize)", () => {
        let graph = toRuntimeGraph()
        for (const [, labels] of Object.entries(GROUPS)) {
            const res = convertSelectionToSubgraph(graph, idsFor(graph, labels))
            if (res) graph = res.graph
        }
        for (const w of graph.nodes.filter(n => n.type === "subgraph")) {
            const interior = (w.subgraph ?? { nodes: [], connections: [] }) as Parameters<typeof subgraphToRuntimeGraph>[0]
            expect(interior.nodes.length).toBeGreaterThan(0)
            const stored = runtimeGraphToSubgraph(subgraphToRuntimeGraph(interior))
            expect(stored.nodes.length).toBe(interior.nodes.length)
            expect(stored.connections.length).toBe(interior.connections.length)
        }
    })
})
