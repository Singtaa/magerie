// Agent-plan item 11 (docs/agent-review.md Part 4): a Terminal node an AGENT
// adds does not start a shell by itself. A user-added node still does (the
// person's add leaves an ask in the session, askToStartIfAdded, #1384,
// and TerminalNode takes it on mount). An agent-added one shows its Start button, so a person
// decides whether a shell runs on their machine; a started shell also holds
// the agent server up (A0). Both agent doors are covered: addNode on the
// user's level (live) and addNode into a subgraph interior (stored, which
// mounts when the user opens the subgraph).

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, elementExists } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { NodeGraphAction } from "../src/node-graph"
import { createGraphNode, runtimeGraphToSubgraph, loadSubgraphInternalGraph, askToStartIfAdded, takeStartAsk } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { MCPAppRefs } from "../src/mcp/types"

const AVAILABLE = typeof magerie.terminal !== "undefined" && magerie.terminal.isAvailable()

function refs(graph: Graph, dispatched: NodeGraphAction[]): MCPAppRefs {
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

function graphAction(graph: Graph, dispatched: NodeGraphAction[], args: Record<string, unknown>) {
    const server = createMCPServer(createMCPContext(refs(graph, dispatched)))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const res = server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "graph_action", arguments: args },
    } as JSONRPCRequest) as JSONRPCResponse
    return (res.result as { structuredContent: { results: Array<{ success: boolean; id?: string }> } }).structuredContent.results
}

const added = (d: NodeGraphAction[]) => (d.find(a => a.type === "addNode") as { node: GraphNode } | undefined)?.node
/** Whether anything asked this node to start on mount (taken: one look each). */
const autoStart = (n: GraphNode | undefined) => (n ? takeStartAsk(n.id) : false)

describe("an agent-added Terminal node does not start a shell (item 11)", () => {
    test("a user-added Terminal still autostarts (the person's add asks)", () => {
        const node = createGraphNode({ type: "terminal", x: 0, y: 0 })
        askToStartIfAdded(node)
        expect(autoStart(node)).toBe(true)
    })

    test("live addNode: the agent's Terminal waits for Start", () => {
        const dispatched: NodeGraphAction[] = []
        const rows = graphAction({ nodes: [], connections: [] }, dispatched, {
            actions: [{ action: "addNode", type: "terminal", position: { x: 0, y: 0 } }],
        })
        expect(rows[0].success).toBe(true)
        expect(autoStart(added(dispatched))).toBe(false)
    })

    test("live addNode: asking for pendingAutoStart: true does not get it", () => {
        const dispatched: NodeGraphAction[] = []
        graphAction({ nodes: [], connections: [] }, dispatched, {
            actions: [{ action: "addNode", type: "terminal", position: { x: 0, y: 0 }, params: { pendingAutoStart: true, fontSize: 15 } }],
        })
        const node = added(dispatched)
        expect(autoStart(node)).toBe(false)
        // Liveness: the agent's other params still land.
        expect((node!.params as { fontSize?: number }).fontSize).toBe(15)
    })

    test("stored addNode into a subgraph interior: the Terminal waits for Start there too", () => {
        const sg = createGraphNode({ type: "subgraph", x: 0, y: 0, id: "sg1" })
        sg.subgraph = runtimeGraphToSubgraph({ nodes: [], connections: [] })
        const dispatched: NodeGraphAction[] = []
        const rows = graphAction({ nodes: [sg], connections: [] }, dispatched, {
            graphPath: ["sg1"], actions: [{ action: "addNode", type: "terminal", position: { x: 0, y: 0 } }],
        })
        expect(rows[0].success).toBe(true)
        const set = dispatched.find(a => a.type === "setGraph") as { graph: Graph }
        const inner = loadSubgraphInternalGraph(set.graph.nodes.find(n => n.id === "sg1")!).nodes.find(n => n.id === rows[0].id)
        expect(inner?.type).toBe("terminal")
        expect(autoStart(inner)).toBe(false)
    })

    test("other node types an agent adds keep their own defaults", () => {
        const dispatched: NodeGraphAction[] = []
        graphAction({ nodes: [], connections: [] }, dispatched, {
            actions: [{ action: "addNode", type: "noise", position: { x: 0, y: 0 } }],
        })
        const node = added(dispatched)!
        expect("pendingAutoStart" in (node.params as object)).toBe(false)
        expect(node.params).toEqual(createGraphNode({ type: "noise", x: 0, y: 0 }).params)
    })
})

describeIf(AVAILABLE, "on the board: the user's Terminal runs, the agent's shows Start", () => {
    test("both mounted together", { timeout: 20000 }, async () => {
        const dispatched: NodeGraphAction[] = []
        graphAction({ nodes: [], connections: [] }, dispatched, {
            actions: [{ action: "addNode", type: "terminal", position: { x: 700, y: 100 } }],
        })
        const agentNode = added(dispatched)!
        const userNode = createGraphNode({ type: "terminal", x: 100, y: 100, id: "user-term", label: "Terminal" })
        askToStartIfAdded(userNode)
        mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [userNode, agentNode], connections: [] }} />)
        flushAll()
        // Liveness: the user's node really does start a shell in this harness,
        // so the agent node's idle state below is not a harness that starts nothing.
        const start = Date.now()
        while (!elementExists("terminal-view-user-term") && Date.now() - start < 5000) {
            await new Promise(r => setTimeout(r, 16)); flushAll()
        }
        expect(elementExists("terminal-view-user-term")).toBe(true)
        expect(elementExists(`terminal-start-${agentNode.id}`)).toBe(true)
        expect(elementExists(`terminal-view-${agentNode.id}`)).toBe(false)
    })
})
