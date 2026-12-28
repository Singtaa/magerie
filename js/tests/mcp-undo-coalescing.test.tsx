// MCP undo coalescing — a multi-key setParams / multi-node moveNodes must
// dispatch interim:true on all-but-last and interim:false on the last, so the
// history hook merges the run into a single undo entry (per useGraphActions ->
// useGraphHistory gesture-merge). Here we assert the dispatched action stream;
// the actual merge behaviour is covered by the useGraphHistory suite.

import { describe, test, expect } from "./framework"
import { createMCPContext } from "../src/mcp"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import type { MCPAppRefs } from "../src/mcp/types"

function makeRefs(graph: Graph, dispatched: NodeGraphAction[]): MCPAppRefs {
    return {
        getGraph: () => graph,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (a) => dispatched.push(a),
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
}

function interimFlags(dispatched: NodeGraphAction[], type: string): boolean[] {
    return dispatched
        .filter(a => a.type === type)
        .map(a => (a as { interim: boolean }).interim)
}

describe("MCP setNodeParams — undo coalescing", () => {
    // setNodeParams now fails loudly on unknown node ids (P0 silent-success
    // fix), so the coalescing graph must actually contain the target node.
    const paramGraph: Graph = {
        nodes: [{ id: "n1", type: "Image", label: "n1", x: 0, y: 0, inputs: [], outputs: [], params: {} }],
        connections: [],
    }

    test("multi-key change: interim true on all but the last", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs(paramGraph, dispatched))
        ctx.applyGraphVerb("main", { action: "setParams", nodeId: "n1", params: { a: 1, b: 2, c: 3 } })
        expect(dispatched.length).toBe(3)
        expect(interimFlags(dispatched, "paramChange")).toEqual([true, true, false])
    })

    test("single-key change: a single final action", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs(paramGraph, dispatched))
        ctx.applyGraphVerb("main", { action: "setParams", nodeId: "n1", params: { only: 42 } })
        expect(interimFlags(dispatched, "paramChange")).toEqual([false])
    })

    test("unknown node id fails instead of dispatching blind (P0)", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs({ nodes: [], connections: [] }, dispatched))
        expect(ctx.applyGraphVerb("main", { action: "setParams", nodeId: "ghost", params: { a: 1 } })).toEqual({ action: "setParams", success: false, error: "Node not found: ghost" })
        expect(dispatched.length).toBe(0)
    })
})

describe("MCP moveNodes — undo coalescing", () => {
    const graph: Graph = {
        nodes: [
            { id: "a", type: "Image", label: "a", x: 0, y: 0, inputs: [], outputs: [], params: {} },
            { id: "b", type: "Image", label: "b", x: 10, y: 10, inputs: [], outputs: [], params: {} },
        ],
        connections: [],
    }

    test("multi-node move: interim true on all but the last", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs(graph, dispatched))
        ctx.applyGraphVerb("main", { action: "moveNodes", positions: [{ nodeId: "a", x: 100, y: 0 }, { nodeId: "b", x: 200, y: 0 }] })
        expect(interimFlags(dispatched, "moveNodes")).toEqual([true, false])
    })

    test("unknown nodes are dropped; the last valid move is final", () => {
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs(graph, dispatched))
        ctx.applyGraphVerb("main", { action: "moveNodes", positions: [
            { nodeId: "a", x: 100, y: 0 },
            { nodeId: "ghost", x: 9, y: 9 },
            { nodeId: "b", x: 200, y: 0 },
        ] })
        // ghost dropped -> two dispatches, last one final.
        expect(interimFlags(dispatched, "moveNodes")).toEqual([true, false])
    })
})
