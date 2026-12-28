// Frame States P0 (#536): the `_members` save-leak regression pins.
//
// `toExecutableNode` aliases the graph node's params object by reference. The
// pipeline push used to write `_members` in place on that alias, so the
// engine-only frame-local member copy leaked into every saved `.mage` with a
// Vector Frame (the text serializer strips `_` keys; the JSON manifest path
// did not). Two independent guards, both pinned here:
//   1. injectFrameMembers REASSIGNS params on the pushed node, never mutates
//      the graph-model object.
//   2. graphToDocumentGraph strips `_`-prefixed params (JSON path now agrees
//      with the text serializer).

import { describe, test, expect } from "./framework"
import { injectFrameMembers, graphToDocumentGraph } from "../src/node-graph"
import { toExecutableNodes } from "../src/pipeline"
import type { Graph, GraphNode } from "../src/node-graph/types"
import type { VectorPath } from "../src/graph-model"

function frame(id: string, x: number, y: number, w: number, h: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: w, height: h,
        params: { width: w, height: h },
    }
}

function memberPath(id: string, frameId: string, cx: number, cy: number): VectorPath {
    return {
        id,
        anchors: [{ x: cx, y: cy, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }],
        closed: false,
        style: { fill: "none", stroke: "#fff", strokeWidth: 1 },
        frameId,
    }
}

describe("vectorFrame _members save leak (#536)", () => {
    test("injectFrameMembers puts _members on the pushed node only, never on the graph node", () => {
        const graphNode = frame("f1", 100, 100, 200, 150)
        const originalParams = graphNode.params as Record<string, unknown>
        const paths = [memberPath("p1", "f1", 150, 150)]

        const pushed = toExecutableNodes([graphNode])
        injectFrameMembers(pushed, paths)

        // Pushed node carries the members for the executor...
        const pushedParams = pushed[0].params as Record<string, unknown>
        expect(Array.isArray(pushedParams._members)).toBe(true)
        expect((pushedParams._members as unknown[]).length).toBe(1)
        // ...and kept the ordinary params.
        expect(pushedParams.width).toBe(200)

        // The graph-model params object was NOT mutated (the leak vector).
        expect("_members" in originalParams).toBe(false)
        expect(graphNode.params === originalParams).toBe(true)
        // The pushed node got a FRESH params object.
        expect(pushedParams === originalParams).toBe(false)
    })

    test("injectFrameMembers skips non-frame nodes entirely", () => {
        const other: GraphNode = {
            id: "img", type: "image", x: 0, y: 0, label: "img",
            inputs: [], outputs: [], params: { width: 64 },
        }
        const beforeParams = other.params
        injectFrameMembers([other], [memberPath("p1", "f-elsewhere", 5, 5)])
        expect(other.params === beforeParams).toBe(true)
        expect("_members" in (other.params as Record<string, unknown>)).toBe(false)
    })

    test("graphToDocumentGraph strips _-prefixed params from the persisted doc", () => {
        const node = frame("f1", 0, 0, 100, 100)
        // Simulate a params object that (pre-fix) had been polluted.
        node.params = { width: 100, height: 100, _members: [{ anchors: [], closed: false }], _scratch: 1 }
        const graph: Graph = { nodes: [node], connections: [] }

        const doc = graphToDocumentGraph(graph)
        const docParams = (doc.nodes[0] as { params: Record<string, unknown> }).params
        expect("_members" in docParams).toBe(false)
        expect("_scratch" in docParams).toBe(false)
        expect(docParams.width).toBe(100)
        expect(docParams.height).toBe(100)
    })

    test("graphToDocumentGraph leaves clean params objects untouched (fast path)", () => {
        const node = frame("f1", 0, 0, 100, 100)
        const graph: Graph = { nodes: [node], connections: [] }
        const doc = graphToDocumentGraph(graph)
        const docParams = (doc.nodes[0] as { params: Record<string, unknown> }).params
        expect(docParams === node.params).toBe(true)
    })
})
