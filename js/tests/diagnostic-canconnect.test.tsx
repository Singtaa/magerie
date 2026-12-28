// Diagnostic test for #156 useConnectionDrag routing.
// Verifies that the native shadow can answer canConnect for the
// test-fixture node types used by node-graph-connections.test.tsx.

import { describe, test, expect, beforeEach } from "./framework"
import type { Graph, GraphNode, Connection } from "../src/graph-model"
import {
    getRootGraphHandle,
    syncGraphToNativeShadow,
} from "../src/graph-model"
import { _resetRootGraphHandleForTests } from "../src/graph-model/testing"

function graph(): Graph {
    return {
        nodes: [
            {
                id: "gen", type: "generator", x: 0, y: 0,
                inputs: [],
                outputs: [{ id: "out-image", name: "Image", type: "image" }],
            },
            {
                id: "filter", type: "filter", x: 100, y: 0,
                inputs: [
                    { id: "in-image",  name: "Input",  type: "image"  },
                    { id: "in-amount", name: "Amount", type: "number" },
                ],
                outputs: [{ id: "out-image", name: "Output", type: "image" }],
            },
        ] as GraphNode[],
        connections: [] as Connection[],
    }
}

describe("diagnostic: native canConnect for unregistered types", () => {
    beforeEach(() => {
        _resetRootGraphHandleForTests()
    })

    test("after sync, handle reports both nodes present", () => {
        const g = graph()
        syncGraphToNativeShadow(g)
        const handle = getRootGraphHandle()!
        expect(handle.hasNode("gen")).toBe(true)
        expect(handle.hasNode("filter")).toBe(true)
    })

    test("canConnect gen.out-image → filter.in-image", () => {
        const g = graph()
        syncGraphToNativeShadow(g)
        const handle = getRootGraphHandle()!
        const r = handle.canConnect("gen", "out-image", "filter", "in-image")
        // Native should accept: ports resolve to Any (no schema), Any-Any is compatible, no cycle, no existing input.
        // If this fails, the diagnostic shows where the routing breaks.
        if (!r.ok) {
            throw new Error(`Expected ok=true, got ok=false, reason="${r.reason}"`)
        }
        expect(r.ok).toBe(true)
    })

    test("canConnect gen.out-image → filter.in-amount", () => {
        const g = graph()
        syncGraphToNativeShadow(g)
        const handle = getRootGraphHandle()!
        const r = handle.canConnect("gen", "out-image", "filter", "in-amount")
        // Without registered schemas, native treats both ports as Any → ok.
        // The JS-side check would reject this (image ≠ number), but JS-side
        // arePortTypesCompatible is the responsibility of the caller; the
        // native layer is conservative.
        expect(r.ok).toBe(true)
    })

    test("shadow snapshotNodes returns the synced nodes with their ports", () => {
        const g = graph()
        syncGraphToNativeShadow(g)
        const handle = getRootGraphHandle()!
        const nodes = handle.snapshotNodes()
        expect(nodes.length).toBe(2)
        // We can't directly read portsJson, but the existence verifies the push happened.
        const ids = nodes.map(n => n.id).sort()
        expect(ids[0]).toBe("filter")
        expect(ids[1]).toBe("gen")
    })
})

// `<NodeGraph initialGraph={…} />` mounted directly does **not** push
// to the native shadow — only `useGraphActions` / `useGraphHistory`
// (which a parent wraps NodeGraph in) do that via
// `syncGraphToNativeShadow`. The `useConnectionDrag` routing for
// #156 detects that case via `handle.hasNode(sourceNodeId)` and
// falls back to the pure-JS validators. This test pins the contract
// so a future change that accidentally makes NodeGraph push to the
// shadow directly is flagged.
import { mountTestHarness } from "./framework"
import { NodeGraph } from "../src/node-graph"

describe("native shadow stays empty when NodeGraph mounts without a parent useGraphActions", () => {
    beforeEach(() => {
        _resetRootGraphHandleForTests()
    })

    test("mountTestHarness(<NodeGraph .../>) leaves the shadow without the test fixture nodes", () => {
        const g = graph()
        mountTestHarness(<NodeGraph initialGraph={g} />)
        magerie.flushLayout()
        const handle = getRootGraphHandle()
        expect(handle).not.toBe(null)
        if (!handle) throw new Error("no handle")
        // The hook layer that pushes to the shadow lives in
        // useGraphActions / useGraphHistory — neither runs here.
        expect(handle.hasNode("gen")).toBe(false)
        expect(handle.hasNode("filter")).toBe(false)
    })

    test("explicitly seeding the shadow before mount populates it for the routing", () => {
        // Simulate what production does: parent calls syncGraphToNativeShadow
        // via useGraphActions/useGraphHistory before/around the render.
        // After this, useConnectionDrag's `handle.hasNode(sourceNodeId)`
        // gate passes and the native path is exercised.
        const g = graph()
        syncGraphToNativeShadow(g)
        mountTestHarness(<NodeGraph initialGraph={g} />)
        magerie.flushLayout()
        const handle = getRootGraphHandle()!
        expect(handle.hasNode("gen")).toBe(true)
        // canConnect agrees with what the routing would produce.
        const r = handle.canConnect("gen", "out-image", "filter", "in-image")
        expect(r.ok).toBe(true)
    })
})
