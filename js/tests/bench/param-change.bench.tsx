// Param-change ("slider drag tick") performance vs graph size.
//
// Measures PERF_AUDIT #1 / #266. Pre-#266, every param tick went
// through NativePipelineEngine.updateNodeParams -> syncGraph() ->
// syncGraphToNativeShadow(graph) -> handle.setGraph(allNodes, allConns),
// which serializes EVERY node's params+ports, rebuilds all native topology
// maps, and runs GraphCore::InvalidateCaches - O(nodes + connections) work
// on every pointer-move frame of a slider drag.
//
// #266 landed (AGR P1.1): updateNodeParams now takes the targeted O(1)
// handle.setNodeParams path in production, made safe by the phantom-
// connection registry in nativeShadow.ts. Both curves stay benched:
//   - "full-repush Nn": the pre-#266 path, kept as regression reference
//     and as the live cost of structural paths that legitimately
//     full-push (topology changes, undo/redo, document open).
//   - "targeted Nn":    the live slider hot path (handle.setNodeParams).
//
// It measures the NATIVE re-marshal cost only (param-resync's target), not
// React re-render or executor cost (which both the old and new path share and
// which a slider's interim updates largely bypass). The gap between the two
// curves at each N is param-resync's ceiling.
//
// fn loop counts differ so each lands in measurable Date.now() ms range:
//   full-repush = FULL_TICKS ticks/fn ; targeted = TGT_TICKS ticks/fn.
// Per-tick microseconds = median_ms * 1000 / ticks.

import { bench, benchSuite } from "./runner"
import { createGraphNode } from "../../src/node-graph"
import { getRootGraphHandle, syncGraphToNativeShadow } from "../../src/graph-model"
import type { Graph, GraphNode, Connection } from "../../src/graph-model"
import type { NodeType } from "../../src/document/nodeParams"
import "../../src/nodes"

const FULL_TICKS = 100    // expensive op: 100 full re-pushes per measured fn
const TGT_TICKS = 5000    // cheap op: 5000 targeted updates per measured fn

// A representative mixed graph: a chain of filters fed by generators, the
// shape a user actually builds and tunes sliders on.
function buildChain(nodeCount: number): Graph {
    const nodeTypes: NodeType[] = ["blur", "colorAdjust", "noise", "gradient", "blend"]
    const nodes: GraphNode[] = []
    const connections: Connection[] = []
    for (let i = 0; i < nodeCount; i++) {
        const node = createGraphNode({
            type: nodeTypes[i % nodeTypes.length],
            x: (i % 20) * 250,
            y: Math.floor(i / 20) * 200,
            id: `bench-pt-${i}`,
        })
        nodes.push(node)
        if (i > 0 && nodes[i - 1].outputs.length > 0 && node.inputs.length > 0) {
            connections.push({
                id: `bench-pt-conn-${i}`,
                fromNodeId: nodes[i - 1].id, fromPortId: nodes[i - 1].outputs[0].id,
                toNodeId: node.id, toPortId: node.inputs[0].id,
            })
        }
    }
    return { nodes, connections }
}

// Shared state primed by setup() (not timed), consumed by the measured fn().
let benchGraph: Graph
let benchTarget: GraphNode

// The upstream-most node: the worst case for the full re-push (its change must
// still re-serialize the entire downstream graph) and the typical place a user
// tunes a generator/filter slider.
function primeChain(nodeCount: number): void {
    benchGraph = buildChain(nodeCount)
    const ok = syncGraphToNativeShadow(benchGraph)
    if (!ok) throw new Error("param-change.bench: native graph unavailable (magerie.graph not bound)")
    benchTarget = benchGraph.nodes[0]
}

// CURRENT path: mutate one node's params, then re-push the WHOLE graph.
function runFullRepush(): void {
    for (let t = 0; t < FULL_TICKS; t++) {
        benchTarget.params = { ...benchTarget.params, benchTick: t }
        syncGraphToNativeShadow(benchGraph)
    }
}

// #266 path: update only the changed node, O(1) on the native side.
function runTargeted(): void {
    const handle = getRootGraphHandle()
    if (!handle) throw new Error("param-change.bench: root graph handle unavailable")
    for (let t = 0; t < TGT_TICKS; t++) {
        handle.setNodeParams(benchTarget.id, { ...benchTarget.params, benchTick: t })
    }
}

// Full re-push (today's updateNodeParams per-tick cost) vs graph size.
// median_ms / FULL_TICKS = per-tick cost. Look for ~linear growth in N.

benchSuite("param-resync full-repush", () => {
    for (const n of [10, 30, 100, 200, 400]) {
        bench(`${n}n`, runFullRepush, { setup: () => primeChain(n) })
    }
})

// Targeted setNodeParams (the #266 floor). median_ms / TGT_TICKS = per-tick.
// Expected ~flat and tiny vs N. The full-vs-targeted gap is the win.

benchSuite("param-resync targeted", () => {
    for (const n of [10, 200]) {
        bench(`${n}n`, runTargeted, { setup: () => primeChain(n) })
    }
})
