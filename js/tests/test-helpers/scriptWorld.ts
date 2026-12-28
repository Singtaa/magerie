// A run_script world for a build script's tests: a real pipeline engine
// behind the MCP server, the app's graph edits and undo, embedded assets in
// memory (script-texture-ops, script-picture-checks).
import { expect } from "../framework"
import { createMCPContext, createMCPServer, createMCPPipelineRefs } from "../../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs } from "../../src/mcp"
import { ActionLog } from "../../src/actions"
import { applyGraphAction, syncCodeSourceNode } from "../../src/node-graph"
import type { Graph } from "../../src/graph-model"
import { syncGraphToNativeShadow } from "../../src/graph-model"
import { NativePipelineEngine, toExecutableNodes } from "../../src/pipeline"
import { requestJavaScriptRun } from "../../src/nodes"

export interface Reply {
    isError?: boolean
    text: string
    data: { value?: unknown; error?: { message?: string }; console?: Array<{ level: string; text: string }>; nodes?: Array<{ id: string; type: string }> }
}

export interface World {
    graph: () => Graph
    run: (source: string, more?: Record<string, unknown>) => Reply
    tool: (name: string, args: Record<string, unknown>) => { isError?: boolean; text: string }
    dispose: () => void
}

export function world(): World {
    let graph: Graph = { nodes: [], connections: [] }
    const log = new ActionLog()
    let nextId = 1
    const embedded = new Map<string, ArrayBuffer>()
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    engine.setAssetReader(ref => embedded.get(ref) ?? null)
    const set = (g: Graph) => {
        graph = g
        syncGraphToNativeShadow(g)
        engine.setGraph(toExecutableNodes(g.nodes), g.connections)
    }
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (pressed) => {
            // The app's sync of a code node's ports (handleCodeNodeSync).
            if (pressed.type === "nodeButtonPress" && pressed.buttonKey === "syncManifest") {
                const synced = syncCodeSourceNode(graph.nodes, graph.connections, pressed.nodeId)
                if (synced.changed) set({ nodes: synced.nodes, connections: synced.connections })
                return
            }
            // The app's Run (useGraphPipelineSync handleJavaScriptRun): the
            // request arms the node, the nonce makes the engine run it again.
            const action = pressed.type === "nodeButtonPress" && pressed.nodeType === "javascript" && pressed.buttonKey === "run"
                ? { type: "paramChange" as const, nodeId: pressed.nodeId, paramKey: "_runNonce", value: requestJavaScriptRun(pressed.nodeId), interim: false }
                : pressed
            const before = graph
            const after = applyGraphAction(graph, action)
            if (after === before) return
            set(after)
            log.append({ id: `g-tex-${nextId++}`, scope: "graph", kind: "graph-snapshot", label: "Edit graph", timestamp: Date.now(), apply: () => set(after), revert: () => set(before) })
        },
        getBridge: () => null,
        pipeline: createMCPPipelineRefs(engine, (id, port) => engine.getNodeOutput(id, port), () => engine.execute()),
        undo: () => { log.undo() },
        redo: () => { log.redo() },
        getCanUndo: () => log.getState().canUndo,
        getCanRedo: () => log.getState().canRedo,
        embedFile: (path) => {
            const file = magerie.fs.readFileBuffer(path)
            if (!file.ok) return null
            const ref = `assets/tex-${embedded.size + 1}`
            embedded.set(ref, file.value)
            return ref
        },
        readAsset: (ref) => embedded.get(ref) ?? null,
    }
    set(graph)
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    const call = (name: string, args: Record<string, unknown>) => (server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest) as JSONRPCResponse)
        .result as { isError?: boolean; content?: Array<{ type: string; text?: string }>; structuredContent?: Reply["data"] }
    return {
        graph: () => graph,
        run: (source, more = {}) => {
            const r = call("run_script", { source, name: "tex.js", ...more })
            return { isError: r.isError, text: r.content?.find(c => c.type === "text")?.text ?? "", data: r.structuredContent ?? {} }
        },
        tool: (name, args) => {
            const r = call(name, args)
            return { isError: r.isError, text: r.content?.find(c => c.type === "text")?.text ?? "" }
        },
        dispose: () => engine.dispose(),
    }
}

export function within(w: World, body: (w: World) => void): void {
    try {
        body(w)
    } finally {
        w.dispose()
    }
}

/** A run's value; the test fails on its error. */
export const ok = (r: Reply): unknown => {
    expect(r.data.error?.message ?? "").toBe("")
    return r.data.value
}
