// The human-and-AI loop's read-back: an agent builds a
// board, the person changes a slider and moves a node by hand, and the
// agent's `changes` names both, by the person, with the old and new values.
//
// The real paths on both sides: the agent's calls go over loopback HTTP into
// magerie.mcp.startServer, so each runs as a native agent request
// (InputDispatch::AgentRequest); the person's drags are native pointer
// dispatches into the real NodeGraph (the harness injects them at depth 0,
// the path an OS event takes from App::OnPointerEvent on). The harness wires
// the board and the MCP context as mcp-graph-action-one-render does, with the
// history log the app hands the context (mcpAppRefs' `history`).

import React, { useMemo } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, drag, getRect } from "./framework"
import { TEST_PORTS } from "./ports"
import { NodeGraph, useGraphActions } from "../src/node-graph"
import type { Graph, UseGraphActionsResult } from "../src/node-graph"
import { createMCPContext, createMCPServer, createTransportHandler } from "../src/mcp"
import type { MCPAppRefs, MCPServer, JSONRPCResponse, StepChange } from "../src/mcp"
import { SettingsProvider } from "../src/settings"
import { ThemeProvider } from "../src/theme"
import { TooltipProvider } from "../src/tooltip"

const PORT = TEST_PORTS.changesLoop

let actions: UseGraphActionsResult = null as unknown as UseGraphActionsResult
const graphRef: { current: Graph } = { current: { nodes: [], connections: [] } }

function Owner() {
    const initial = useMemo<Graph>(() => ({ nodes: [], connections: [] }), [])
    const a = useGraphActions(initial, { onActionApplied: (_action, g) => { graphRef.current = g } })
    actions = a
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View testID="changes-loop-root" style={{ width: 1200, height: 800 }}>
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
        getDocumentName: () => "loop.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (action) => actions.handleAction(action),
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => actions.undo(),
        redo: () => actions.redo(),
        getCanUndo: () => actions.actionLog.getState().canUndo,
        getCanRedo: () => actions.actionLog.getState().canRedo,
        history: () => actions.actionLog,
    }
    return createMCPServer(createMCPContext(refs))
}

/** POST one JSON-RPC message to the native server and wait for the answer. */
async function post(message: unknown): Promise<{ status: number; body: string }> {
    let got: { status: number; body: string } | null = null
    magerie.http.request({
        url: `http://127.0.0.1:${PORT}/mcp`, method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify(message), timeoutSeconds: 20,
    }, r => { got = { status: r.status, body: r.body ?? "" } })
    const start = Date.now()
    while (!got && Date.now() - start < 22000) {
        flushAll()
        await new Promise(r => setTimeout(r, 16))
    }
    if (!got) throw new Error("no answer from the native server")
    return got
}

let nextId = 10
async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
    const res = await post({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } })
    expect(res.status).toBe(200)
    const out = JSON.parse(res.body) as JSONRPCResponse & { result: { content: Array<{ text: string }>; isError?: boolean } }
    if (out.result.isError) throw new Error(`${name}: ${out.result.content[0].text}`)
    return JSON.parse(out.result.content[0].text)
}

interface Changes {
    cursor: string
    steps: Array<{ label: string; by: string; changes?: StepChange[] }>
    timedOut?: boolean
}

describe("changes: the agent reads back what the person did by hand", () => {
    test("an agent builds, the person drags Blur's radius slider and moves the node; changes names both by the person, old and new", async () => {
        const server = mountBoard()
        expect(magerie.mcp.startServer(PORT, createTransportHandler(server))).toBe(true)
        try {
            expect((await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } })).status).toBe(200)
            // The agent builds: one Blur, at 200, 150.
            const built = await call("graph_action", { actions: [{ action: "addNode", type: "blur", position: { x: 200, y: 150 } }] }) as { results: Array<{ id: string }> }
            const id = built.results[0].id
            flushAll()
            const first = await call("changes", {}) as Changes
            expect(first.steps.map(s => s.by)).toEqual(["agent"])
            expect(first.steps[0].changes?.find(r => r.field === "added")?.node).toBe(id)

            // The person: the radius slider, then the node itself.
            const radius0 = actions.graph.nodes[0].params?.radius
            expect(radius0).toBe(5)
            expect(drag(`param-track-${id}-radius-handle`, 60, 0)).toBe(true)
            flushAll()
            const radius1 = actions.graph.nodes[0].params?.radius
            // Liveness: the drag moved the value.
            expect(typeof radius1 === "number" && radius1 > 5).toBe(true)
            const pos0 = { x: actions.graph.nodes[0].x, y: actions.graph.nodes[0].y }
            const title = getRect(`node-title-pill-${id}`)
            expect(title.width > 0).toBe(true)
            expect(drag(`node-title-pill-${id}`, 120, 80)).toBe(true)
            flushAll()
            const pos1 = { x: actions.graph.nodes[0].x, y: actions.graph.nodes[0].y }
            expect(pos1.x !== pos0.x || pos1.y !== pos0.y).toBe(true)

            // The agent reads back.
            const next = await call("changes", { since: first.cursor }) as Changes
            expect(next.steps.map(s => s.by)).toEqual(["person", "person"])
            const rows = next.steps.flatMap(s => s.changes ?? [])
            expect(rows.find(r => r.field === "params.radius")).toEqual({ node: id, type: "blur", name: actions.graph.nodes[0].label, field: "params.radius", old: 5, new: radius1 })
            expect(rows.find(r => r.field === "position")).toEqual({ node: id, type: "blur", name: actions.graph.nodes[0].label, field: "position", old: pos0, new: pos1 })
            console.log(`[changes-loop] ${JSON.stringify(next.steps)}`)

            // Following: nothing yet, so the wait times out empty.
            const quiet = await call("changes", { since: next.cursor, wait: 0.5 }) as Changes
            expect({ steps: quiet.steps.length, timedOut: quiet.timedOut }).toEqual({ steps: 0, timedOut: true })
        } finally {
            magerie.mcp.stopServer()
        }
    })
})
