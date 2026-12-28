// Child-graph native shadow — AGR P5.1.1 (#321) acceptance.
//
// `js/src/node-graph/childGraphShadow.ts` registers a provider with
// the graph-model funnel so that on every `syncGraphToNativeShadow`
// push, each subgraph node's JS sidecar interior is mirrored into a
// native child GraphCore, and the parent node's native `subgraph`
// field links to that child's id.
//
// This pins the invariants P5.1.2 (native re-entry execution) will
// build on:
//
//   1. A subgraph node's parent gets its `subgraph` field set to a
//      live child GraphCore id.
//   2. The child GraphCore reflects the interior's nodes, connections,
//      and topology.
//   3. Nested subgraphs link recursively (grandchild ids resolved
//      before the parent push).
//   4. Removing the subgraph node releases its child GraphCore.
//   5. A node with no subgraph sidecar gets no `subgraph` link (the JS
//      executeSubgraph fallback still owns execution this phase).

import { describe, test, expect, beforeEach } from "./framework"
import {
    getRootGraphHandle,
    syncGraphToNativeShadow,
} from "../src/graph-model"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { _resetChildGraphsForTests } from "../src/node-graph/testing"
import {
    installChildGraphSyncProvider,
    getChildGraphId,
} from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"
import type { SubgraphInternalGraph } from "../src/node-graph"

// A stored interior: noise -> invert.
function makeInterior(): SubgraphInternalGraph {
    return {
        nodes: [
            { id: "inner-noise", type: "noise", label: "Noise", params: {} },
            { id: "inner-invert", type: "invert", label: "Invert", params: {} },
        ] as unknown as SubgraphInternalGraph["nodes"],
        connections: [
            { fromNodeId: "inner-noise", fromPortId: "out", toNodeId: "inner-invert", toPortId: "in" },
        ],
        layout: {
            "inner-noise": { x: 0, y: 0 },
            "inner-invert": { x: 200, y: 0 },
        },
    }
}

// A subgraph container node carrying a stored interior sidecar.
function subgraphNode(id: string, interior: SubgraphInternalGraph): GraphNode {
    return {
        id, type: "subgraph", x: 0, y: 0,
        inputs:  [{ id: "in",  name: "In",  type: "image" }],
        outputs: [{ id: "out", name: "Out", type: "image" }],
        params: {},
        subgraph: interior,
    } as GraphNode
}

const plainNode = (id: string, type = "noise"): GraphNode => ({
    id, type, x: 0, y: 0,
    inputs:  [{ id: "in",  name: "In",  type: "image" }],
    outputs: [{ id: "out", name: "Out", type: "image" }],
    params: {},
})

describe("child-graph native shadow (AGR P5.1.1) — linkage", () => {
    beforeEach(() => {
        // Production registers this from `useGraphHistory`'s render path;
        // these tests drive `syncGraphToNativeShadow` directly, so install
        // the provider explicitly. Idempotent.
        installChildGraphSyncProvider()
        _resetChildGraphsForTests()
        _resetRootGraphHandleForTests()
    })

    test("subgraph node's native `subgraph` field links to a live child GraphCore", () => {
        const root = getRootGraphHandle()
        if (!root || !magerie.graph) throw new Error("no native graph binding")

        const graph: Graph = { nodes: [subgraphNode("sg", makeInterior())], connections: [] }
        expect(syncGraphToNativeShadow(graph)).toBe(true)

        const childId = getChildGraphId("sg")
        expect(typeof childId).toBe("string")

        const parent = root.getNode("sg")
        expect(parent).not.toBeNull()
        expect(parent!.subgraph).toBe(childId)

        // The child id resolves to a real GraphCore.
        expect(magerie.graph.get(childId!)).not.toBeNull()
    })

    test("child GraphCore reflects interior nodes, connections, and topology", () => {
        const root = getRootGraphHandle()
        if (!root || !magerie.graph) throw new Error("no native graph binding")

        const graph: Graph = { nodes: [subgraphNode("sg", makeInterior())], connections: [] }
        syncGraphToNativeShadow(graph)

        const child = magerie.graph.get(getChildGraphId("sg")!)
        expect(child).not.toBeNull()

        const ids = child!.listNodeIds().sort()
        expect(ids).toEqual(["inner-invert", "inner-noise"])
        expect(child!.connectionCount()).toBe(1)

        // Topology: noise upstream of invert.
        const order = child!.topologicalOrder()
        expect(order.indexOf("inner-noise")).toBeLessThan(order.indexOf("inner-invert"))
        expect(child!.upstreamNodes("inner-invert")).toContain("inner-noise")
    })

    test("nested subgraphs link recursively (grandchild resolved first)", () => {
        const root = getRootGraphHandle()
        if (!root || !magerie.graph) throw new Error("no native graph binding")

        // Inner interior holds another subgraph node ("mid") whose own
        // interior is a plain noise->invert graph ("deep").
        const deep = makeInterior()
        const midInterior: SubgraphInternalGraph = {
            nodes: [
                { id: "mid-sub", type: "subgraph", label: "Sub", params: {}, subgraph: deep },
                { id: "mid-blur", type: "blur", label: "Blur", params: {} },
            ] as unknown as SubgraphInternalGraph["nodes"],
            connections: [
                { fromNodeId: "mid-sub", fromPortId: "out", toNodeId: "mid-blur", toPortId: "in" },
            ],
            layout: { "mid-sub": { x: 0, y: 0 }, "mid-blur": { x: 200, y: 0 } },
        }

        const graph: Graph = { nodes: [subgraphNode("top", midInterior)], connections: [] }
        syncGraphToNativeShadow(graph)

        // top -> child graph -> contains "mid-sub" with a subgraph link
        const topChild = magerie.graph.get(getChildGraphId("top")!)
        expect(topChild).not.toBeNull()
        const midSub = topChild!.getNode("mid-sub")
        expect(midSub).not.toBeNull()

        // The grandchild link is recorded and matches a live GraphCore.
        const grandId = getChildGraphId("mid-sub")
        expect(typeof grandId).toBe("string")
        expect(midSub!.subgraph).toBe(grandId)

        const grand = magerie.graph.get(grandId!)
        expect(grand).not.toBeNull()
        expect(grand!.listNodeIds().sort()).toEqual(["inner-invert", "inner-noise"])
    })

    test("removing the subgraph node releases its child GraphCore", () => {
        const root = getRootGraphHandle()
        if (!root || !magerie.graph) throw new Error("no native graph binding")

        const graph: Graph = { nodes: [subgraphNode("sg", makeInterior())], connections: [] }
        syncGraphToNativeShadow(graph)
        const childId = getChildGraphId("sg")!
        expect(magerie.graph.get(childId)).not.toBeNull()

        // Push a graph without the subgraph node — the child is orphaned.
        syncGraphToNativeShadow({ nodes: [plainNode("other")], connections: [] })

        expect(getChildGraphId("sg")).toBeUndefined()
        expect(magerie.graph.get(childId)).toBeNull()
    })

    test("a node without a subgraph sidecar gets no `subgraph` link", () => {
        const root = getRootGraphHandle()
        if (!root || !magerie.graph) throw new Error("no native graph binding")

        syncGraphToNativeShadow({ nodes: [plainNode("plain")], connections: [] })
        const node = root.getNode("plain")
        expect(node).not.toBeNull()
        // Empty / undefined — never a dangling link.
        expect(node!.subgraph === undefined || node!.subgraph === "").toBe(true)
        expect(getChildGraphId("plain")).toBeUndefined()
    })
})
