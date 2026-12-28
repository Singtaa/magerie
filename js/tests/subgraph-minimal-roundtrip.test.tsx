// Subgraph storage preserves collapsed (minimal) node dimensions through
// the runtime → storage → runtime round-trip.
//
// Regression: collapsing a Noise node inside a subgraph with the X
// hotkey, exiting, and re-entering left the output port floating below
// the visible body. Root cause: subgraphToRuntimeGraph called
// createGraphNode with the stored *collapsed* dimensions, but
// createGraphNode clamps `options.width/height` up to the un-collapsed
// minSize (it doesn't accept a `minimal` arg). The node ended up
// minimal:true with un-collapsed width/height, so the side-floating
// port math (vertically centered in `node.height`) placed the port
// off the visible body.
//
// Fix: in subgraphToRuntimeGraph, when `gNode.minimal` is true, restore
// the stored dims verbatim *after* createGraphNode runs — bypassing the
// un-collapsed clamp.

import { describe, test, expect } from "./framework"
import {
    subgraphToRuntimeGraph,
    runtimeGraphToSubgraph,
    type SubgraphInternalGraph,
} from "../src/node-graph"
import { createGraphNode } from "../src/node-graph"
import { getMinimalNodeGeometry, NODE_PREVIEW_PADDING_H } from "../src/node-graph/nodePreviewLayout"
import { computePortLocalPosition } from "../src/node-graph/portPosition"
import { getNodeRegistry } from "../src/nodes"
import type { Graph, GraphNode } from "../src/node-graph/types"
import { NODE_WIDTH, HEADER_HEIGHT } from "../src/graph-model"

function makeCollapsedNoise(id = "noise-1"): GraphNode {
    // Build a Noise node and X-collapse it the same way
    // `handleToggleMinimal` does, so the test fixture matches what
    // production stores.
    const base = createGraphNode({ type: "noise", x: 100, y: 200, id })
    const fullW = base.width ?? NODE_WIDTH
    const geom = getMinimalNodeGeometry(fullW, HEADER_HEIGHT)
    return {
        ...base,
        minimal: true,
        x: base.x + geom.xShift,
        y: base.y + geom.yShift,
        width: geom.width,
        height: geom.height,
    }
}

describe("subgraph round-trip preserves minimal-node dimensions", () => {
    test("collapsed Noise survives storage → runtime intact", () => {
        const runtime: Graph = {
            nodes: [makeCollapsedNoise()],
            connections: [],
        }
        const stored = runtimeGraphToSubgraph(runtime)
        const reloaded = subgraphToRuntimeGraph(stored)

        const before = runtime.nodes[0]
        const after = reloaded.nodes[0]

        expect(after.minimal).toBe(true)
        expect(after.width).toBe(before.width)
        expect(after.height).toBe(before.height)
        expect(after.x).toBe(before.x)
        expect(after.y).toBe(before.y)
    })

    test("re-entering subgraph does NOT inflate collapsed dimensions to the un-collapsed minSize", () => {
        // The bug surfaced as: after re-entry, node.width / node.height
        // came back as the FULL un-collapsed dimensions despite
        // minimal:true. Assert directly that they're smaller than the
        // un-collapsed Noise minimum.
        const runtime: Graph = { nodes: [makeCollapsedNoise()], connections: [] }
        const stored = runtimeGraphToSubgraph(runtime)
        const reloaded = subgraphToRuntimeGraph(stored)
        const after = reloaded.nodes[0]

        // Reference: un-collapsed Noise width (NODE_WIDTH from defaults).
        const uncollapsedReference = NODE_WIDTH
        expect(after.width).toBeLessThan(uncollapsedReference)
    })

    test("output port y matches the pre-roundtrip position (within the collapsed body)", () => {
        // The end-user symptom: port floats south of the visible body
        // because port-position math centers in `node.height` while
        // the rendered collapsed body uses a smaller size. After the
        // fix, `node.height` matches what it was before the roundtrip,
        // so the port y comes back identical.
        const original = makeCollapsedNoise()
        const definition = getNodeRegistry().get("noise")

        const portBefore = original.outputs[0]
        const localBefore = computePortLocalPosition({
            port: portBefore,
            node: original,
            definition,
            isOutput: true,
            primaryPorts: original.outputs,
        })
        if (!localBefore) throw new Error("expected before-roundtrip local position")

        const stored = runtimeGraphToSubgraph({ nodes: [original], connections: [] })
        const reloaded = subgraphToRuntimeGraph(stored)
        const after = reloaded.nodes[0]

        const portAfter = after.outputs[0]
        const localAfter = computePortLocalPosition({
            port: portAfter,
            node: after,
            definition,
            isOutput: true,
            primaryPorts: after.outputs,
        })
        if (!localAfter) throw new Error("expected after-roundtrip local position")

        // Exact equality — the roundtrip must not move the port.
        expect(localAfter.y).toBe(localBefore.y)
        expect(localAfter.x).toBe(localBefore.x)
    })

    test("non-minimal nodes round-trip unchanged (no regression for the common case)", () => {
        const open = createGraphNode({ type: "noise", x: 10, y: 20, id: "open-1" })
        const runtime: Graph = { nodes: [open], connections: [] }
        const stored = runtimeGraphToSubgraph(runtime)
        const reloaded = subgraphToRuntimeGraph(stored)
        const after = reloaded.nodes[0]
        expect(after.minimal).toBe(undefined)
        expect(after.width).toBe(open.width)
        expect(after.height).toBe(open.height)
    })
})

describe("regression: visual symptom is the port-y delta, not absolute position", () => {
    test("port y differs between collapsed body and an inflated (buggy) one with the same flag set", () => {
        // Show that for the SAME node with minimal:true, an inflated
        // height moves the port y. This is what the user observed
        // before the fix — exit/re-enter inflated the height, port y
        // jumped, and the dot floated south of the visible body.
        const collapsed = makeCollapsedNoise("delta-1")
        const port = collapsed.outputs[0]
        const definition = getNodeRegistry().get("noise")
        const localCollapsed = computePortLocalPosition({
            port,
            node: collapsed,
            definition,
            isOutput: true,
            primaryPorts: collapsed.outputs,
        })
        if (!localCollapsed) throw new Error("collapsed local missing")

        const inflated: GraphNode = {
            ...collapsed,
            height: (collapsed.height ?? 0) * 2,
        }
        const localInflated = computePortLocalPosition({
            port,
            node: inflated,
            definition,
            isOutput: true,
            primaryPorts: inflated.outputs,
        })
        if (!localInflated) throw new Error("inflated local missing")

        // Doubling height ≈ doubles the centered y, so they MUST differ
        // by a wide margin. The fix's value is that after round-trip
        // the node stays at the collapsed-body y, not the inflated y.
        expect(Math.abs(localInflated.y - localCollapsed.y)).toBeGreaterThan(20)
    })
})
