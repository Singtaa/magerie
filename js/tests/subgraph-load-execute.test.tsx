// #438 finding #0: subgraph interiors did not execute on document LOAD - the child-graph
// mirror (which the pipeline binds to via the root shadow) was armed only on the
// useGraphHistory MOUNT, so a load whose pipeline setGraph raced ahead pushed subgraph
// nodes with no child link and the interior never ran until a manual enter/exit re-synced.
//
// The fix arms the mirror in setPipelineGraph (every pipeline push). These tests exercise
// the production sync path (syncGraphToNativeShadow, which the pipeline's syncGraph calls)
// and assert the child GraphCore is mirrored at load - no entry - plus nesting, teardown,
// and no-leak on repeated sync. Re-entry EXECUTION of an armed mirror is covered by
// native-subgraph-reentry.test.tsx; this file covers the arming that was missing.

import { describeIf, test, expect, beforeEach } from "./framework"
import {
    createGraphNode,
    convertSelectionToSubgraph,
    installChildGraphSyncProvider,
    getChildGraphId,
} from "../src/node-graph"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"
import { _resetChildGraphsForTests } from "../src/node-graph/testing"
import { getRootGraphHandle, syncGraphToNativeShadow } from "../src/graph-model"
import type { Graph, GraphNode } from "../src/graph-model"
import { buildSubgraphMin } from "../src/fixtures/subgraph-min"
import { buildHealthGlobeNested } from "../src/fixtures/health-globe"
import type { DocumentGraph } from "../src/document"
import "../src/nodes"

const HAS_GRAPH = typeof magerie !== "undefined" && !!magerie.graph

// DocumentGraph -> runtime Graph, preserving subgraph sidecars (createGraphNode drops
// them, so re-attach). Ports already prefixed ${id}-${port} match createGraphNode.
function toRuntime(doc: DocumentGraph): Graph {
    return {
        nodes: doc.nodes.map(n => {
            const g = createGraphNode({ type: n.type, x: n.x, y: n.y, label: n.label, id: n.id, params: (n as { params?: unknown }).params as never })
            const sg = (n as { subgraph?: unknown }).subgraph
            if (sg) (g as GraphNode & { subgraph?: unknown }).subgraph = sg
            return g
        }),
        connections: doc.connections.map(c => ({ ...c })),
    }
}

describeIf(HAS_GRAPH, "subgraph mirror arms on load (#438 finding #0)", () => {
    beforeEach(() => {
        _resetRootGraphHandleForTests()
        _resetChildGraphsForTests()
        installChildGraphSyncProvider()
        getRootGraphHandle()   // ensure the root shadow exists
    })

    test("fresh load arms the child mirror WITHOUT entry (the user's repro)", () => {
        const doc = buildSubgraphMin()   // Source -> [subgraph: Flip] -> Soften
        const wrapper = doc.nodes.find(n => (n as { subgraph?: unknown }).subgraph)
        expect(wrapper).toBeTruthy()
        // Before any sync, no mirror exists for this (fresh-id) wrapper.
        expect(getChildGraphId(wrapper!.id)).toBeUndefined()
        // A single load-time sync (what the pipeline's syncGraph does) must arm it.
        expect(syncGraphToNativeShadow(toRuntime(doc))).toBe(true)
        expect(getChildGraphId(wrapper!.id)).toBeTruthy()
    })

    test("nested-in-nested: both boundary levels arm on load", () => {
        // Flat A->B->C->D; wrap {B} -> W1; then wrap {W1,C} -> W2 (W2 interior contains W1).
        const mk = (id: string, type: string, x: number) => createGraphNode({ type, x, y: 0, label: id, id })
        let g: Graph = {
            nodes: [mk("a", "sdfShape", 0), mk("b", "invert", 100), mk("c", "blur", 200), mk("d", "invert", 300)],
            connections: [
                { id: "c1", fromNodeId: "a", fromPortId: "a-out-image", toNodeId: "b", toPortId: "b-in-image" },
                { id: "c2", fromNodeId: "b", fromPortId: "b-out-image", toNodeId: "c", toPortId: "c-in-image" },
                { id: "c3", fromNodeId: "c", fromPortId: "c-out-image", toNodeId: "d", toPortId: "d-in-image" },
            ],
        }
        const r1 = convertSelectionToSubgraph(g, new Set(["b"]))!
        g = r1.graph
        const r2 = convertSelectionToSubgraph(g, new Set([r1.wrapperId, "c"]))!
        g = r2.graph
        expect(syncGraphToNativeShadow(g)).toBe(true)
        // Outer wrapper armed at the top level...
        expect(getChildGraphId(r2.wrapperId)).toBeTruthy()
        // ...and the inner wrapper (W1) armed too (recursive walk into the sidecar).
        expect(getChildGraphId(r1.wrapperId)).toBeTruthy()
    })

    test("repeated load sync reuses the mirror (no double-install / leak)", () => {
        const doc = toRuntime(buildSubgraphMin())
        const wrapper = doc.nodes.find(n => (n as GraphNode & { subgraph?: unknown }).subgraph)!
        syncGraphToNativeShadow(doc)
        const first = getChildGraphId(wrapper.id)
        syncGraphToNativeShadow(doc)
        const second = getChildGraphId(wrapper.id)
        expect(first).toBeTruthy()
        expect(second).toBe(first)   // same child GraphCore reused, not re-created
    })

    test("health-globe nested fixture arms all 4 subgraph mirrors on fresh load", () => {
        const doc = toRuntime(buildHealthGlobeNested())
        const wrappers = doc.nodes.filter(n => (n as GraphNode & { subgraph?: unknown }).subgraph)
        expect(wrappers.length).toBe(4)   // Frame / Glass Dome / Liquid / Finish
        for (const w of wrappers) expect(getChildGraphId(w.id)).toBeUndefined()
        expect(syncGraphToNativeShadow(doc)).toBe(true)
        for (const w of wrappers) expect(getChildGraphId(w.id)).toBeTruthy()
    })

    test("deleting the subgraph node tears down its child mirror", () => {
        const doc = toRuntime(buildSubgraphMin())
        const wrapper = doc.nodes.find(n => (n as GraphNode & { subgraph?: unknown }).subgraph)!
        syncGraphToNativeShadow(doc)
        expect(getChildGraphId(wrapper.id)).toBeTruthy()
        // Re-sync a graph WITHOUT the subgraph node -> its mirror is released.
        syncGraphToNativeShadow({ nodes: doc.nodes.filter(n => n.id !== wrapper.id), connections: [] })
        expect(getChildGraphId(wrapper.id)).toBeUndefined()
    })
})
