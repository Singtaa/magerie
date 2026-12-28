// MCP graph addressing (P4 of the full-board MCP work).
// Pins root-anchored reads + stored-graph (subgraph interior) editing:
//   - getGraph defaults to the ROOT board no matter where the user has
//     navigated (the original race: MCP silently retargeting to whatever
//     level the user was viewing);
//   - graphPath resolves subgraph interiors, with DETERMINISTIC connection
//     ids across reads (loadSubgraphInternalGraph mints fresh ids per load);
//   - getNodeSnapshot finds interior nodes and reports their graphPath;
//   - applyStoredGraphActions edits an interior through the pure reducer
//     (applyGraphAction) + commitSubgraph fold, dispatched as ONE undoable
//     setGraph — including directive code-sync for interior script nodes;
//   - mutations to non-live targets are BLOCKED while the user is navigated;
//   - the graph_action tool routes by graphPath vs the user's location.

import { describe, test, expect } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { NodeGraphAction } from "../src/node-graph"
import { createGraphNode, runtimeGraphToSubgraph, loadSubgraphInternalGraph } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"
import type { MCPAppRefs } from "../src/mcp/types"

// Fixtures

function noiseNode(id: string): GraphNode {
    const n = createGraphNode({ type: "noise", x: 0, y: 0, id })
    return n
}

function makeSubgraphNode(id: string, interior: Graph): GraphNode {
    const node = createGraphNode({ type: "subgraph", x: 500, y: 0, id })
    node.subgraph = runtimeGraphToSubgraph(interior)
    return node
}

/** Root graph containing one subgraph node "sg1" whose interior holds a
 *  noise node "inner-noise". */
function fixtureRoot(): Graph {
    const interior: Graph = { nodes: [noiseNode("inner-noise")], connections: [] }
    return {
        nodes: [noiseNode("root-noise"), makeSubgraphNode("sg1", interior)],
        connections: [],
    }
}

interface PathRefOptions {
    userGraphPath?: string[]
    rootGraph?: Graph
}

function makeRefs(viewedGraph: Graph, dispatched: NodeGraphAction[], opts: PathRefOptions = {}): MCPAppRefs {
    return {
        getGraph: () => viewedGraph,
        getUserGraphPath: opts.userGraphPath ? () => opts.userGraphPath! : undefined,
        getRootGraph: opts.rootGraph ? () => opts.rootGraph! : undefined,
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

// Root-anchored reads

describe("MCP graph addressing — root-anchored reads", () => {
    test("getGraph defaults to the ROOT even while the user is inside a subgraph", () => {
        const root = fixtureRoot()
        const liveInterior: Graph = { nodes: [noiseNode("inner-noise")], connections: [] }
        // Simulate the user navigated into sg1: the viewed graph is the interior.
        const ctx = createMCPContext(makeRefs(liveInterior, [], { userGraphPath: ["sg1"], rootGraph: root }))
        const snap = ctx.getGraph("main")
        expect(snap?.graphPath).toEqual([])
        expect(snap?.isUserLevel).toBe(false)
        expect(snap?.nodes.map(n => n.id)).toContain("sg1")
        expect(snap?.nodes.map(n => n.id)).toContain("root-noise")
    })

    test("graphPath equal to the user's location returns the LIVE interior", () => {
        const root = fixtureRoot()
        const liveInterior: Graph = { nodes: [noiseNode("live-only-node")], connections: [] }
        const ctx = createMCPContext(makeRefs(liveInterior, [], { userGraphPath: ["sg1"], rootGraph: root }))
        const snap = ctx.getGraph("main", ["sg1"])
        expect(snap?.isUserLevel).toBe(true)
        expect(snap?.nodes.map(n => n.id)).toEqual(["live-only-node"])
    })

    test("graphPath resolves a stored interior while the user is at root", () => {
        const root = fixtureRoot()
        const ctx = createMCPContext(makeRefs(root, []))
        const snap = ctx.getGraph("main", ["sg1"])
        expect(snap?.isUserLevel).toBe(false)
        expect(snap?.graphPath).toEqual(["sg1"])
        expect(snap?.nodes.map(n => n.id)).toEqual(["inner-noise"])
        expect(ctx.getGraph("main", ["ghost"])).toBe(null)
    })

    test("stored interior connection ids are deterministic across reads", () => {
        const interior: Graph = {
            nodes: [noiseNode("a"), createGraphNode({ type: "blur", x: 200, y: 0, id: "b" })],
            connections: [{ id: "whatever", fromNodeId: "a", fromPortId: "a-out-image", toNodeId: "b", toPortId: "b-in-image" }],
        }
        const root: Graph = { nodes: [makeSubgraphNode("sg1", interior)], connections: [] }
        const ctx = createMCPContext(makeRefs(root, []))
        const read1 = ctx.getGraph("main", ["sg1"])!.connections[0].id
        const read2 = ctx.getGraph("main", ["sg1"])!.connections[0].id
        expect(read1).toBe(read2)
        expect(read1.startsWith("sconn-")).toBe(true)
    })

    test("getNodeSnapshot finds interior nodes and reports graphPath; windows expose userGraphPath", () => {
        const root = fixtureRoot()
        const ctx = createMCPContext(makeRefs(root, []))
        const snap = ctx.getNodeSnapshot("main", "inner-noise")
        expect(snap?.graphPath).toEqual(["sg1"])
        expect(ctx.getNodeSnapshot("main", "root-noise")?.graphPath).toEqual([])
        expect(ctx.listWindows()[0].userGraphPath).toEqual([])
    })
})

// Stored-graph editing

describe("MCP applyStoredGraphActions — subgraph interior edits", () => {
    test("addNode + setParams(code) inside an interior commit as one undoable setGraph", () => {
        const root = fixtureRoot()
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs(root, dispatched))

        const code = "// @output renderer2d out 64x64\nout.draw((ctx) => {})\n"
        const rows = ctx.applyStoredGraphActions("main", ["sg1"], [
            { action: "addNode", type: "javascript", position: { x: 10, y: 10 }, params: { code } },
            { action: "renameNode", nodeId: "$0", label: "Inner Script" },
        ])
        expect(rows.every(r => r.success)).toBe(true)
        // Directive sync ran against the interior: the new node has its out port
        const codeSync = rows[0].codeSync!
        expect(codeSync.error).toBe(null)
        expect(codeSync.outputs.length).toBe(1)
        expect(codeSync.outputs[0].type).toBe("renderer2d")

        // One undoable setGraph carrying the committed root
        const setGraphs = dispatched.filter(a => a.type === "setGraph") as Array<{ graph: Graph; nonUndoable?: boolean }>
        expect(setGraphs.length).toBe(1)
        expect(setGraphs[0].nonUndoable).toBe(undefined)
        const committedSg = setGraphs[0].graph.nodes.find(n => n.id === "sg1")!
        const committedInterior = loadSubgraphInternalGraph(committedSg)
        const added = committedInterior.nodes.find(n => n.id === rows[0].id)
        expect(added?.type).toBe("javascript")
        expect(added?.label).toBe("Inner Script")
    })

    test("addConnection + removeConnections round-trip on stable ids", () => {
        const interior: Graph = {
            nodes: [noiseNode("a"), createGraphNode({ type: "blur", x: 200, y: 0, id: "b" })],
            connections: [],
        }
        const root: Graph = { nodes: [makeSubgraphNode("sg1", interior)], connections: [] }
        const dispatched: NodeGraphAction[] = []
        const ctx = createMCPContext(makeRefs(root, dispatched))

        const rows = ctx.applyStoredGraphActions("main", ["sg1"], [
            { action: "addConnection", fromNode: "a", fromPort: "out-image", toNode: "b", toPort: "in-image" },
        ])
        expect(rows[0].success).toBe(true)
        const connId = rows[0].id!
        expect(connId.startsWith("sconn-")).toBe(true)

        // Re-resolve from the committed root and remove by the same id
        const committed = (dispatched.find(a => a.type === "setGraph") as { graph: Graph }).graph
        const ctx2 = createMCPContext(makeRefs(committed, []))
        expect(ctx2.getGraph("main", ["sg1"])!.connections.map(c => c.id)).toContain(connId)
        const rows2 = ctx2.applyStoredGraphActions("main", ["sg1"], [
            { action: "removeConnections", connectionIds: [connId] },
        ])
        expect(rows2[0].success).toBe(true)
    })

    test("blocked while the user is navigated; no dispatch happens", () => {
        const root = fixtureRoot()
        const dispatched: NodeGraphAction[] = []
        const liveInterior: Graph = { nodes: [], connections: [] }
        const ctx = createMCPContext(makeRefs(liveInterior, dispatched, { userGraphPath: ["sg1"], rootGraph: root }))
        const rows = ctx.applyStoredGraphActions("main", [], [
            { action: "addNode", type: "noise", position: { x: 0, y: 0 } },
        ])
        expect(rows[0].success).toBe(false)
        expect(rows[0].error).toContain("sg1")
        expect(dispatched.length).toBe(0)
    })

    test("view/async actions are rejected in stored graphs", () => {
        const root = fixtureRoot()
        const ctx = createMCPContext(makeRefs(root, []))
        const rows = ctx.applyStoredGraphActions("main", ["sg1"], [
            { action: "triggerButton", nodeId: "inner-noise", buttonKey: "run" },
            { action: "setSelection", nodeIds: ["inner-noise"] },
        ])
        expect(rows[0].success).toBe(false)
        expect(rows[1].success).toBe(false)
    })
})

// Tool routing

describe("MCP graph_action — graphPath routing", () => {
    function serve(refs: MCPAppRefs) {
        const server = createMCPServer(createMCPContext(refs))
        server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
        return server
    }

    test("graphPath routes to the stored applier (one setGraph, no per-action dispatches)", () => {
        const root = fixtureRoot()
        const dispatched: NodeGraphAction[] = []
        const server = serve(makeRefs(root, dispatched))
        const res = server.handleMessage({
            jsonrpc: "2.0", id: 2, method: "tools/call",
            params: {
                name: "graph_action",
                arguments: { graphPath: ["sg1"], actions: [{ action: "addNode", type: "noise", position: { x: 0, y: 0 } }] },
            },
        } as JSONRPCRequest) as JSONRPCResponse
        const sc = (res.result as { structuredContent: { success: boolean; results: Array<{ id?: string }> } }).structuredContent
        expect(sc.success).toBe(true)
        expect(dispatched.filter(a => a.type === "setGraph").length).toBe(1)
        expect(dispatched.filter(a => a.type === "addNode").length).toBe(0)
    })

    test("omitted graphPath stays on the live loop at root (per-action dispatches)", () => {
        const root = fixtureRoot()
        const dispatched: NodeGraphAction[] = []
        const server = serve(makeRefs(root, dispatched))
        server.handleMessage({
            jsonrpc: "2.0", id: 3, method: "tools/call",
            params: { name: "graph_action", arguments: { actions: [{ action: "addNode", type: "noise", position: { x: 0, y: 0 } }] } },
        } as JSONRPCRequest)
        expect(dispatched.filter(a => a.type === "addNode").length).toBe(1)
        expect(dispatched.filter(a => a.type === "setGraph").length).toBe(0)
    })

    test("graphPath equal to the user's location routes live", () => {
        const liveInterior: Graph = { nodes: [], connections: [] }
        const dispatched: NodeGraphAction[] = []
        const server = serve(makeRefs(liveInterior, dispatched, { userGraphPath: ["sg1"], rootGraph: fixtureRoot() }))
        server.handleMessage({
            jsonrpc: "2.0", id: 4, method: "tools/call",
            params: {
                name: "graph_action",
                arguments: { graphPath: ["sg1"], actions: [{ action: "addNode", type: "noise", position: { x: 0, y: 0 } }] },
            },
        } as JSONRPCRequest)
        expect(dispatched.filter(a => a.type === "addNode").length).toBe(1)
        expect(dispatched.filter(a => a.type === "setGraph").length).toBe(0)
    })

    test("root mutations while the user is navigated fail with their location", () => {
        const dispatched: NodeGraphAction[] = []
        const server = serve(makeRefs({ nodes: [], connections: [] }, dispatched, { userGraphPath: ["sg1"], rootGraph: fixtureRoot() }))
        const res = server.handleMessage({
            jsonrpc: "2.0", id: 5, method: "tools/call",
            params: { name: "graph_action", arguments: { actions: [{ action: "addNode", type: "noise", position: { x: 0, y: 0 } }] } },
        } as JSONRPCRequest) as JSONRPCResponse
        const sc = (res.result as { structuredContent: { success: boolean; results: Array<{ error?: string }> } }).structuredContent
        expect(sc.success).toBe(false)
        expect(sc.results[0].error).toContain("sg1")
        expect(dispatched.length).toBe(0)
    })
})
