// Subgraph Commit Tests
//
// Tests the concrete commitSubgraph helper that powers enter/exit navigation:
// given an edited internal graph, it rebuilds the source node's port manifest
// from exported primitives, writes the storage form to node.subgraph, rebuilds
// ports + size, and prunes parent connections that reference missing ports.

import { describe, test, expect } from "./framework"
import { commitSubgraph, commitFramesWithActionBars, runtimeGraphToSubgraph, getSubgraphActionBar, calculateNodeMinSize } from "../src/node-graph"
import type { SubgraphInternalGraph } from "../src/node-graph"
import type { Graph, GraphNode, Connection } from "../src/graph-model"
import { generateNodeId, generateConnectionId } from "../src/document"
import { subgraphNode } from "../src/nodes/graph"
import { getNodeRegistry } from "../src/nodes"
import { createEmptyActionBar } from "../src/action-bar"
import type { ActionBarData } from "../src/action-bar"

// Node type registration sanity

describe("subgraph node type", () => {
    test("is registered in the node registry", () => {
        const def = getNodeRegistry().get("subgraph")
        expect(def).toBeDefined()
        expect(def!.type).toBe("subgraph")
    })

    test("has empty default port + asset slots", () => {
        const params = subgraphNode.getDefaultParams()
        expect(params.portSlots).toEqual([])
        expect(params.assetSlots).toEqual([])
    })

    test("default size accommodates the empty-state placeholder", () => {
        const size = calculateNodeMinSize("subgraph", { portSlots: [], assetSlots: [] })
        // Fully-empty subgraphs reserve a port-row's worth of space for the
        // "Double-click to Enter" placeholder.
        expect(size.width).toBeGreaterThan(0)
        expect(size.height).toBeGreaterThan(30)
    })

    test("size grows with port count", () => {
        const small = calculateNodeMinSize("subgraph", { portSlots: [], assetSlots: [] })
        const large = calculateNodeMinSize("subgraph", {
            portSlots: [
                { nodeId: "a", label: "A", type: "number", direction: "input" },
                { nodeId: "b", label: "B", type: "number", direction: "input" },
                { nodeId: "c", label: "C", type: "number", direction: "input" },
                { nodeId: "d", label: "D", type: "number", direction: "output" },
            ],
            assetSlots: [],
        })
        expect(large.height).toBeGreaterThan(small.height)
    })
})

// commitSubgraph — core contract

function makeSubgraphNode(): GraphNode {
    return {
        id: generateNodeId(),
        type: "subgraph",
        x: 0,
        y: 0,
        label: "Source",
        inputs: [],
        outputs: [],
        params: { portSlots: [], assetSlots: [] },
    }
}

/**
 * Tiny internal graph with one exported Number primitive classified as an
 * INPUT: its output is wired to something inside, so reconcileSubgraphSlots sees
 * it as an input port on the parent subgraph node.
 */
function makeInternalGraphWithOneInputPrimitive(): Graph {
    const numberId = "11111111-1111-4111-8111-111111111111"
    const sinkId = "22222222-2222-4222-8222-222222222222"
    return {
        nodes: [
            {
                id: numberId,
                type: "number",
                x: 0,
                y: 0,
                label: "port-in",
                exported: true,
                inputs: [{ id: `${numberId}-in-value`, name: "value", type: "number" }],
                outputs: [{ id: `${numberId}-out-value`, name: "value", type: "number" }],
                params: { value: 0 },
            },
            {
                id: sinkId,
                type: "number",
                x: 100,
                y: 0,
                label: "sink",
                inputs: [{ id: `${sinkId}-in-value`, name: "value", type: "number" }],
                outputs: [{ id: `${sinkId}-out-value`, name: "value", type: "number" }],
                params: { value: 0 },
            },
        ],
        connections: [{
            id: generateConnectionId(),
            fromNodeId: numberId,
            fromPortId: `${numberId}-out-value`,
            toNodeId: sinkId,
            toPortId: `${sinkId}-in-value`,
        }],
    }
}

describe("commitSubgraph — core contract", () => {
    test("rebuilds port slots from the internal graph's exported primitives", () => {
        const source = makeSubgraphNode()
        const parent: Graph = { nodes: [source], connections: [] }
        const internal = makeInternalGraphWithOneInputPrimitive()

        const updated = commitSubgraph(parent, source.id, internal)
        const updatedSource = updated.nodes.find(n => n.id === source.id)!
        expect((updatedSource.params as { portSlots: unknown[] }).portSlots).toHaveLength(1)
        expect(updatedSource.inputs.length).toBe(1)
        expect(updatedSource.outputs.length).toBe(0)
    })

    test("writes storage form onto the source node's subgraph field", () => {
        const source = makeSubgraphNode()
        const parent: Graph = { nodes: [source], connections: [] }
        const internal = makeInternalGraphWithOneInputPrimitive()

        const updated = commitSubgraph(parent, source.id, internal)
        const updatedSource = updated.nodes.find(n => n.id === source.id)!
        const stored = updatedSource.subgraph as { nodes: unknown[]; layout: Record<string, unknown> }
        expect(stored).toBeDefined()
        expect(stored.nodes).toHaveLength(2)
        expect(Object.keys(stored.layout)).toHaveLength(2)
    })

    test("does not mutate the input parent graph", () => {
        const source = makeSubgraphNode()
        const parent: Graph = { nodes: [source], connections: [] }
        const internal = makeInternalGraphWithOneInputPrimitive()

        const originalParentParams = source.params
        const updated = commitSubgraph(parent, source.id, internal)
        expect(source.params).toBe(originalParentParams)
        expect(updated.nodes.find(n => n.id === source.id)).not.toBe(source)
    })
})

// Action Bar — per-graph persistence through the subgraph sidecar

describe("subgraph Action Bar persistence", () => {
    test("runtimeGraphToSubgraph omits actionBar when none is given", () => {
        const internal = makeInternalGraphWithOneInputPrimitive()
        const stored = runtimeGraphToSubgraph(internal)
        expect(stored.actionBar).toBeUndefined()
    })

    test("runtimeGraphToSubgraph writes the given actionBar into the sidecar", () => {
        const internal = makeInternalGraphWithOneInputPrimitive()
        const bar = createEmptyActionBar()
        bar.slots[0] = { kind: "color", color: { r: 1, g: 0, b: 0 } }
        const stored = runtimeGraphToSubgraph(internal, bar)
        expect(stored.actionBar).toEqual(bar)
    })

    test("commitSubgraph round-trips the actionBar onto the source node", () => {
        const source = makeSubgraphNode()
        const parent: Graph = { nodes: [source], connections: [] }
        const internal = makeInternalGraphWithOneInputPrimitive()
        const bar = createEmptyActionBar()
        bar.slots[2] = { kind: "nodeGroup", nodeIds: ["x"], connectionIds: [], strokeIds: [] }
        bar.slots[9] = { kind: "brush", presetId: "builtin:ink" }

        const updated = commitSubgraph(parent, source.id, internal, bar)
        const updatedSource = updated.nodes.find(n => n.id === source.id)!
        // getSubgraphActionBar reads the bar back out of node.subgraph.
        expect(getSubgraphActionBar(updatedSource)).toEqual(bar)
        // The graph still committed normally alongside the bar.
        const stored = updatedSource.subgraph as { nodes: unknown[] }
        expect(stored.nodes).toHaveLength(2)
    })

    test("commitSubgraph without an actionBar leaves the sidecar bar-less", () => {
        const source = makeSubgraphNode()
        const parent: Graph = { nodes: [source], connections: [] }
        const internal = makeInternalGraphWithOneInputPrimitive()

        const updated = commitSubgraph(parent, source.id, internal)
        const updatedSource = updated.nodes.find(n => n.id === source.id)!
        expect(getSubgraphActionBar(updatedSource)).toBeUndefined()
    })
})

// commitFramesWithActionBars — multi-level commit indexing
//
// This is the load-bearing bit of Phase 1 step 2 (#256). It folds a whole
// subgraph navigation stack back into the root graph, writing each level's bar
// into the correct sidecar. The off-by-one to guard against: the bar written
// for frame j's node is the (j+1)-th level's bar, NOT frame j's own bar
// (frame j's bar belongs to the next-shallower frame, or to the workspace at
// the root).

describe("commitFramesWithActionBars — frame indexing", () => {
    const subgraphNodeWithId = (id: string): GraphNode => ({
        id, type: "subgraph", x: 0, y: 0, label: id,
        inputs: [], outputs: [], params: { portSlots: [], assetSlots: [] },
    })
    const nodeGroupBar = (tag: string): ActionBarData => {
        const bar = createEmptyActionBar()
        bar.slots[0] = { kind: "nodeGroup", nodeIds: [tag], connectionIds: [], strokeIds: [] }
        return bar
    }

    test("empty frames returns the deepest graph unchanged", () => {
        const deepest: Graph = { nodes: [], connections: [] }
        const result = commitFramesWithActionBars([], deepest, createEmptyActionBar())
        expect(result).toBe(deepest)
    })

    test("single frame writes the deepest bar into that frame's sidecar", () => {
        const rootGraph: Graph = { nodes: [subgraphNodeWithId("A")], connections: [] }
        const deepest = makeInternalGraphWithOneInputPrimitive()
        const aBar = nodeGroupBar("a")

        const result = commitFramesWithActionBars(
            [{ nodeId: "A", graph: rootGraph, actionBar: nodeGroupBar("root") }],
            deepest,
            aBar,
        )
        const committedA = result.nodes.find(n => n.id === "A")!
        expect(getSubgraphActionBar(committedA)).toEqual(aBar)
    })

    test("nested frames route each level's bar into the right sidecar (no off-by-one)", () => {
        const rootGraph: Graph = { nodes: [subgraphNodeWithId("A")], connections: [] }
        const aGraph: Graph = { nodes: [subgraphNodeWithId("B")], connections: [] }
        const bGraph = makeInternalGraphWithOneInputPrimitive()  // currently open (deepest)

        const aBar = nodeGroupBar("a")
        const bBar = nodeGroupBar("b")
        const frames = [
            // frame.actionBar = bar of frame.graph (the parent level).
            { nodeId: "A", graph: rootGraph, actionBar: nodeGroupBar("root") },
            { nodeId: "B", graph: aGraph, actionBar: aBar },
        ]

        const root = commitFramesWithActionBars(frames, bGraph, bBar)

        // A's sidecar (in root) holds A's bar — NOT the deepest (b) bar.
        const committedA = root.nodes.find(n => n.id === "A")!
        expect(getSubgraphActionBar(committedA)).toEqual(aBar)

        // B's sidecar (nested inside A's stored graph) holds the deepest (b) bar.
        const storedA = committedA.subgraph as SubgraphInternalGraph
        const storedB = storedA.nodes.find(n => n.id === "B")!
        expect((storedB as { subgraph?: SubgraphInternalGraph }).subgraph?.actionBar).toEqual(bBar)
    })

    test("partial exit commits only the leaving frames (deepest bar into its sidecar)", () => {
        // Exiting depth 2 → depth 1 passes only the deepest frame. The frame's
        // own actionBar ("a", the level we're returning to) is restored live by
        // the caller, NOT written here — only the deepest (b) bar is committed.
        const aGraph: Graph = { nodes: [subgraphNodeWithId("B")], connections: [] }
        const bGraph = makeInternalGraphWithOneInputPrimitive()
        const bBar = nodeGroupBar("b")

        const result = commitFramesWithActionBars(
            [{ nodeId: "B", graph: aGraph, actionBar: nodeGroupBar("a") }],
            bGraph,
            bBar,
        )
        const committedB = result.nodes.find(n => n.id === "B")!
        expect(getSubgraphActionBar(committedB)).toEqual(bBar)
    })
})

describe("commitSubgraph — connection pruning", () => {
    test("prunes parent connections referencing ports that no longer exist", () => {
        const source = makeSubgraphNode()
        source.inputs = [{ id: `${source.id}-in-old`, name: "Old", type: "number" }]
        const upstream: GraphNode = {
            id: generateNodeId(),
            type: "number",
            x: -200,
            y: 0,
            label: "Upstream",
            inputs: [],
            outputs: [{ id: "upstream-out", name: "Value", type: "number" }],
            params: {},
        }
        const existingConn: Connection = {
            id: generateConnectionId(),
            fromNodeId: upstream.id,
            fromPortId: "upstream-out",
            toNodeId: source.id,
            toPortId: `${source.id}-in-old`,
        }
        const parent: Graph = { nodes: [source, upstream], connections: [existingConn] }
        const internal = makeInternalGraphWithOneInputPrimitive()

        const updated = commitSubgraph(parent, source.id, internal)
        // The old port was replaced by the rebuilt manifest, so the connection
        // to it is pruned.
        expect(updated.connections).toHaveLength(0)
    })
})

describe("commitSubgraph — instance propagation", () => {
    test("manifest + port rebuild propagate to instances (node.instanceOf === sourceId)", () => {
        const source = makeSubgraphNode()
        const instance: GraphNode = { ...makeSubgraphNode(), instanceOf: source.id }
        const unrelated = makeSubgraphNode()
        const parent: Graph = { nodes: [source, instance, unrelated], connections: [] }
        const internal = makeInternalGraphWithOneInputPrimitive()

        const updated = commitSubgraph(parent, source.id, internal)
        const updatedSource = updated.nodes.find(n => n.id === source.id)!
        const updatedInstance = updated.nodes.find(n => n.id === instance.id)!
        const unchangedUnrelated = updated.nodes.find(n => n.id === unrelated.id)!

        expect(updatedSource.inputs).toHaveLength(1)
        expect(updatedInstance.inputs).toHaveLength(1)
        // Unrelated subgraph node stays untouched.
        expect(unchangedUnrelated).toBe(unrelated)
    })

    test("only the source node gets the storage write; instances do not", () => {
        const source = makeSubgraphNode()
        const instance: GraphNode = { ...makeSubgraphNode(), instanceOf: source.id }
        const parent: Graph = { nodes: [source, instance], connections: [] }
        const internal = makeInternalGraphWithOneInputPrimitive()

        const updated = commitSubgraph(parent, source.id, internal)
        const updatedSource = updated.nodes.find(n => n.id === source.id)!
        const updatedInstance = updated.nodes.find(n => n.id === instance.id)!

        expect(updatedSource.subgraph).toBeDefined()
        expect(updatedInstance.subgraph).toBeUndefined()
    })
})
