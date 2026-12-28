// One graph_action batch renders the board once, not once per action (#712).
//
// A graph_action of 40 addNode held the JS thread for seconds, and the cost of
// each add grew with the board: measured in the real app (harness clone, no
// pollers) 26 ms an add on an empty board, 147 ms at 120 nodes, 215 ms at 163.
// Timed in the handler, the native shadow push was about 2% of it; nearly all
// of it was inside the history append. Each action is its own history entry,
// and each append re-rendered the history owner (GraphContentArea, and the
// whole board under it) synchronously: the request reaches JS from native,
// not from a React event, and the LegacyRoot renders every setState at once.
// The same class as #757 and #784.
//
// The fix is #784's rule, not a local wrap: native runs each agent server
// request through App::RunInputDispatch (InputDispatch::AgentRequest), one
// React batch per request, as it does for every input dispatch. So the test
// goes through the real native path: a request over loopback HTTP into
// magerie.mcp.startServer. Each action stays its own undo step (the CLI help
// promises "Every graph_action step is one undo step"), and later actions
// still see earlier ones, since the app's graph mirror is written per action
// (onActionApplied), not per render.
//
// The harness wires NodeGraph to useGraphActions the way GraphContentArea
// does, and the MCP context to that owner the way useMCPServer does.

import React, { useMemo } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { TEST_PORTS } from "./ports"
import { NodeGraph, useGraphActions } from "../src/node-graph"
import type { Graph, UseGraphActionsResult } from "../src/node-graph"
import { createMCPContext, createMCPServer, createTransportHandler } from "../src/mcp"
import type { MCPAppRefs, MCPServer, JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import { SettingsProvider } from "../src/settings"
import { ThemeProvider } from "../src/theme"
import { TooltipProvider } from "../src/tooltip"

const PORT = TEST_PORTS.graphActionRender
const BATCH = 12

let actions: UseGraphActionsResult = null as unknown as UseGraphActionsResult
/** The app's graph mirror: written per applied action, as index.tsx does. */
const graphRef: { current: Graph } = { current: { nodes: [], connections: [] } }
let ownerRenders = 0

function Owner() {
    const initial = useMemo<Graph>(() => ({ nodes: [], connections: [] }), [])
    const a = useGraphActions(initial, { onActionApplied: (_action, g) => { graphRef.current = g } })
    ownerRenders++
    actions = a
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View testID="one-render-root" style={{ width: 1200, height: 800 }}>
                        <NodeGraph initialGraph={a.graph} onAction={a.handleAction} actionLog={a.actionLog} />
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

function mountBoard(): MCPServer {
    graphRef.current = { nodes: [], connections: [] }
    mountTestHarness(<Owner />)
    flushAll()
    const refs: MCPAppRefs = {
        getGraph: () => graphRef.current,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (action) => actions.handleAction(action),
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => actions.undo(),
        redo: () => actions.redo(),
        getCanUndo: () => actions.actionLog.getState().canUndo,
        getCanRedo: () => actions.actionLog.getState().canRedo,
    }
    return createMCPServer(createMCPContext(refs))
}

type BatchResult = { success: boolean; results: Array<{ success: boolean; id?: string }> }

/** POST one JSON-RPC message to the native server and wait for the answer. */
async function post(message: unknown): Promise<{ status: number; body: string }> {
    let got: { status: number; body: string } | null = null
    magerie.http.request({
        url: `http://127.0.0.1:${PORT}/mcp`, method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify(message), timeoutSeconds: 10,
    }, r => { got = { status: r.status, body: r.body ?? "" } })
    const start = Date.now()
    while (!got && Date.now() - start < 12000) {
        flushAll()
        await new Promise(r => setTimeout(r, 16))
    }
    if (!got) throw new Error("no answer from the native server")
    return got
}

const batchOf = (res: { body: string }) =>
    (JSON.parse(res.body) as JSONRPCResponse & { result: { structuredContent: BatchResult } }).result.structuredContent

describe("graph_action renders the board once per request (#712)", () => {
    test(`${BATCH} addNode in one request over the native server: one owner render, ${BATCH} undo steps`, async () => {
        const server = mountBoard()
        const started = magerie.mcp.startServer(PORT, createTransportHandler(server))
        expect(started).toBe(true)
        try {
            const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } })
            expect(init.status).toBe(200)
            const renders0 = ownerRenders
            const undo0 = actions.actionLog.getState().undoCount
            const batch = Array.from({ length: BATCH }, (_v, i) => ({ action: "addNode", type: "math", position: { x: (i % 4) * 240, y: Math.floor(i / 4) * 200 } }))
            const res = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "graph_action", arguments: { actions: batch } } })
            expect(res.status).toBe(200)
            const out = batchOf(res)
            // Liveness: every add landed, and each row names its node.
            expect(out.success).toBe(true)
            expect(out.results.filter(r => r.success && typeof r.id === "string").length).toBe(BATCH)
            expect(actions.graph.nodes.length).toBe(BATCH)
            // The board renders once for the request, not once (or twice) per add.
            expect(ownerRenders - renders0).toBe(1)
            // Each step is still its own undo step.
            expect(actions.actionLog.getState().undoCount - undo0).toBe(BATCH)
            actions.undo()
            flushAll()
            expect(actions.graph.nodes.length).toBe(BATCH - 1)
        } finally {
            magerie.mcp.stopServer()
        }
    })

    test("a later action in the batch still sees an earlier one ($0 wiring)", () => {
        const server = mountBoard()
        server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
        const res = server.handleMessage({
            jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "graph_action", arguments: { actions: [
                { action: "addNode", type: "math", position: { x: 0, y: 0 } },
                { action: "addNode", type: "math", position: { x: 300, y: 0 } },
                { action: "addConnection", fromNode: "$0", fromPort: "out-result", toNode: "$1", toPort: "in-param-a" },
            ] } },
        } as JSONRPCRequest) as JSONRPCResponse
        flushAll()
        const out = (res.result as { structuredContent: BatchResult }).structuredContent
        expect(out.results.map(r => r.success)).toEqual([true, true, true])
        expect(actions.graph.connections.length).toBe(1)
    })
})
