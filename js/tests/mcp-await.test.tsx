// MCP awaitable operations (P3 of the full-board MCP work).
// Pins triggerNodeButtonAndWait's completion contracts and the async plumbing
// above it:
//   - param-change contracts (bakes persist lastBakeAt) resolve when the
//     watched param's value changes from its pre-trigger value;
//   - pipeline-idle contracts (script runs) wait for busy -> idle, with a
//     grace window for runs faster than one poll;
//   - timeouts resolve (never reject) with timedOut set;
//   - graph_action with awaitCompletion returns a Promise whose result rows
//     carry `completion`, and later actions still run in order;
//   - MCPServer.handleMessage returns a Promise for long tools/call and
//     resolves it to a normal JSON-RPC response.
// The native deferral (socket parking via magerie.mcp.completeRequest) is
// exercised by the live-server e2e, not here.

import { describe, test, expect } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"
import type { PipelineState } from "../src/pipeline"
import type { MCPAppRefs } from "../src/mcp/types"

function bakeNode(id: string): GraphNode {
    return {
        id, type: "videoRender", x: 0, y: 0, label: "Image to Video",
        inputs: [], outputs: [{ id: `${id}-out-video`, name: "Video", type: "video" }],
        params: { durationSec: 3, fps: 30, lastBakeAt: 0 },
    } as unknown as GraphNode
}

function jsNode(id: string): GraphNode {
    return {
        id, type: "javascript", x: 0, y: 0, label: "JavaScript",
        inputs: [], outputs: [{ id: `${id}-out-out`, name: "out", type: "renderer2d" }],
        params: { code: "x" },
    } as unknown as GraphNode
}

interface AwaitRefOptions {
    /** Called on every nodeButtonPress dispatch (simulate the app handler). */
    onButtonPress?: (nodeId: string, buttonKey: string) => void
    getState?: () => PipelineState
}

function makeRefs(graph: Graph, opts: AwaitRefOptions = {}): MCPAppRefs {
    return {
        getGraph: () => graph,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (a: NodeGraphAction) => {
            if (a.type === "nodeButtonPress") {
                opts.onButtonPress?.(a.nodeId, a.buttonKey)
            }
        },
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {}, getState: opts.getState },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
}

function idleState(): PipelineState {
    return { nodeStates: new Map(), executingNodes: new Set(), errors: new Map(), status: "idle" }
}

function executingState(): PipelineState {
    return { nodeStates: new Map(), executingNodes: new Set(["n"]), errors: new Map(), status: "executing" }
}

describe("MCP triggerNodeButtonAndWait — param-change contract", () => {
    test("resolves when the watched param changes after the press", async () => {
        const graph: Graph = { nodes: [bakeNode("v1")], connections: [] }
        const refs = makeRefs(graph, {
            onButtonPress: (nodeId, key) => {
                if (key !== "renderButton") return
                // Simulate the app-side bake finishing 80ms later: it writes
                // lastBakeAt (among others), exactly like useVideoRender.
                setTimeout(() => {
                    const node = graph.nodes.find(n => n.id === nodeId)!
                    node.params = { ...node.params, lastBakeAt: 1234, assetRef: "assets/baked" }
                }, 80)
            },
        })
        const ctx = createMCPContext(refs)
        const r = await ctx.triggerNodeButtonAndWait("main", "v1", "renderButton", 5000)
        expect(r.triggered).toBe(true)
        expect(r.completed).toBe(true)
        expect(r.param?.key).toBe("lastBakeAt")
        expect(r.param?.value).toBe(1234)
    })

    test("resolves timedOut when the param never changes", async () => {
        const graph: Graph = { nodes: [bakeNode("v1")], connections: [] }
        const ctx = createMCPContext(makeRefs(graph))
        const r = await ctx.triggerNodeButtonAndWait("main", "v1", "renderButton", 400)
        expect(r.triggered).toBe(true)
        expect(r.completed).toBe(false)
        expect(r.timedOut).toBe(true)
    })

    test("unknown button resolves triggered false without waiting", async () => {
        const graph: Graph = { nodes: [bakeNode("v1")], connections: [] }
        const ctx = createMCPContext(makeRefs(graph))
        const r = await ctx.triggerNodeButtonAndWait("main", "v1", "explode", 5000)
        expect(r.triggered).toBe(false)
    })

    test("buttons without a contract resolve noCompletionContract", async () => {
        const graph: Graph = { nodes: [jsNode("js1")], connections: [] }
        const ctx = createMCPContext(makeRefs(graph))
        const r = await ctx.triggerNodeButtonAndWait("main", "js1", "syncManifest", 5000)
        expect(r.triggered).toBe(true)
        expect(r.noCompletionContract).toBe(true)
    })
})

describe("MCP triggerNodeButtonAndWait — pipeline-idle contract", () => {
    test("waits for busy -> idle and reports terminal state", async () => {
        const graph: Graph = { nodes: [jsNode("js1")], connections: [] }
        let status: PipelineState = idleState()
        const refs = makeRefs(graph, {
            getState: () => status,
            onButtonPress: (_n, key) => {
                if (key !== "run") return
                status = executingState()
                setTimeout(() => { status = idleState() }, 120)
            },
        })
        const ctx = createMCPContext(refs)
        const r = await ctx.triggerNodeButtonAndWait("main", "js1", "run", 5000)
        expect(r.completed).toBe(true)
        expect(r.pipeline?.status).toBe("idle")
    })

    test("a run faster than one poll completes via the grace window", async () => {
        const graph: Graph = { nodes: [jsNode("js1")], connections: [] }
        const ctx = createMCPContext(makeRefs(graph, { getState: () => idleState() }))
        const r = await ctx.triggerNodeButtonAndWait("main", "js1", "run", 5000)
        expect(r.completed).toBe(true)
        // Completed via grace, not timeout
        expect(r.timedOut).toBe(undefined)
    })

    test("a stuck pipeline resolves timedOut with the live status", async () => {
        const graph: Graph = { nodes: [jsNode("js1")], connections: [] }
        const ctx = createMCPContext(makeRefs(graph, { getState: () => executingState() }))
        const r = await ctx.triggerNodeButtonAndWait("main", "js1", "run", 400)
        expect(r.completed).toBe(false)
        expect(r.timedOut).toBe(true)
        expect(r.pipeline?.status).toBe("executing")
    })
})

describe("MCP graph_action — awaitCompletion plumbing", () => {
    function serve(refs: MCPAppRefs) {
        const server = createMCPServer(createMCPContext(refs))
        server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
        return server
    }

    test("awaited batch returns a Promise; later actions run after the wait, rows carry completion", async () => {
        const graph: Graph = { nodes: [bakeNode("v1")], connections: [] }
        const order: string[] = []
        const refs = makeRefs(graph, {
            onButtonPress: (nodeId, key) => {
                if (key !== "renderButton") return
                order.push("bake-start")
                setTimeout(() => {
                    order.push("bake-end")
                    const node = graph.nodes.find(n => n.id === nodeId)!
                    node.params = { ...node.params, lastBakeAt: 99 }
                }, 80)
            },
        })
        // Track param writes AFTER the awaited press through the same dispatch
        const origDispatch = refs.dispatchAction
        refs.dispatchAction = (a: NodeGraphAction) => {
            if (a.type === "paramChange") order.push(`param:${(a as { paramKey: string }).paramKey}`)
            origDispatch(a)
        }

        const server = serve(refs)
        const pending = server.handleMessage({
            jsonrpc: "2.0", id: 2, method: "tools/call",
            params: {
                name: "graph_action",
                arguments: {
                    actions: [
                        { action: "triggerButton", nodeId: "v1", buttonKey: "renderButton", awaitCompletion: true, timeoutSec: 10 },
                        { action: "setParams", nodeId: "v1", params: { fps: 24 } },
                    ],
                },
            },
        } as JSONRPCRequest)
        expect(pending instanceof Promise).toBe(true)

        const res = await (pending as Promise<JSONRPCResponse>)
        const sc = (res.result as { structuredContent: { success: boolean; results: Array<Record<string, unknown>> } }).structuredContent
        expect(sc.success).toBe(true)
        const completion = sc.results[0].completion as { completed: boolean; param: { key: string; value: number } }
        expect(completion.completed).toBe(true)
        expect(completion.param.value).toBe(99)
        // The setParams action ran only after the bake finished
        expect(order.indexOf("bake-end")).toBeGreaterThanOrEqual(0)
        expect(order.indexOf("param:fps")).toBeGreaterThan(order.indexOf("bake-end"))
    })

    test("un-awaited batches stay synchronous (no Promise)", () => {
        const graph: Graph = { nodes: [bakeNode("v1")], connections: [] }
        const server = serve(makeRefs(graph))
        const res = server.handleMessage({
            jsonrpc: "2.0", id: 3, method: "tools/call",
            params: { name: "graph_action", arguments: { actions: [{ action: "triggerButton", nodeId: "v1", buttonKey: "renderButton" }] } },
        } as JSONRPCRequest)
        expect(res instanceof Promise).toBe(false)
        const sc = ((res as JSONRPCResponse).result as { structuredContent: { success: boolean } }).structuredContent
        expect(sc.success).toBe(true)
    })
})
