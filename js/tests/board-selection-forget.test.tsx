// A node that leaves the board leaves the selection, whoever removed it.
//
// 14 Nov, over ssh: an agent's graph_action removeNodes took a selected
// picture off the board, and the board's read still listed it in
// selectedNodeIds. The Delete key clears the selection itself; a removal from
// anywhere else (an agent, an undo of an add) did not, because the selection
// lives in the interaction store outside the graph. The store drops the
// ids of nodes that left on every graph change, and only those, so a node
// selected the moment before it lands (a paste) keeps its place.
//
// The harness wires NodeGraph to useGraphActions the way GraphContentArea
// does, and the MCP context to that owner and the board's own bridge, so the
// agent's call takes the production path.

import React, { useMemo } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, expectElement } from "./framework"
import { NodeGraph, useGraphActions, createGraphNode, NodeInteractionStore } from "../src/node-graph"
import type { Graph, GraphCommandBridge, UseGraphActionsResult } from "../src/node-graph"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { MCPAppRefs, MCPServer, JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import { SettingsProvider } from "../src/settings"
import { ThemeProvider } from "../src/theme"
import { TooltipProvider } from "../src/tooltip"

let actions: UseGraphActionsResult = null as unknown as UseGraphActionsResult
let bridge: GraphCommandBridge | null = null
const graphRef: { current: Graph } = { current: { nodes: [], connections: [] } }

const START: Graph = {
    nodes: [
        createGraphNode({ type: "math", id: "keep", x: 100, y: 100 }),
        createGraphNode({ type: "math", id: "gone", x: 400, y: 100 }),
    ],
    connections: [],
}

function Owner() {
    const initial = useMemo<Graph>(() => START, [])
    const a = useGraphActions(initial, { onActionApplied: (_action, g) => { graphRef.current = g } })
    actions = a
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View testID="forget-root" style={{ width: 1200, height: 800 }}>
                        <NodeGraph initialGraph={a.graph} onAction={a.handleAction} actionLog={a.actionLog} onBridgeReady={b => { bridge = b }} />
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

function mountBoard(): MCPServer {
    graphRef.current = START
    bridge = null
    mountTestHarness(<Owner />)
    flushAll()
    const refs: MCPAppRefs = {
        getGraph: () => graphRef.current,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (action) => actions.handleAction(action),
        getBridge: () => bridge,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => actions.undo(),
        redo: () => actions.redo(),
        getCanUndo: () => actions.actionLog.getState().canUndo,
        getCanRedo: () => actions.actionLog.getState().canRedo,
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    return server
}

async function graphAction(server: MCPServer, list: unknown[]): Promise<void> {
    const res = (await server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "graph_action", arguments: { actions: list } },
    } as JSONRPCRequest)) as JSONRPCResponse
    expect((res.result as { isError?: boolean }).isError ?? false).toBe(false)
    flushAll()
}

/** What an agent reads back: the board's selectedNodeIds. */
async function selectedRead(server: MCPServer): Promise<string[]> {
    const res = (await server.handleMessage({
        jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "magerie://window/main/graph" },
    } as JSONRPCRequest)) as JSONRPCResponse
    const text = (res.result as { contents: Array<{ text?: string }> }).contents[0]?.text ?? "{}"
    return (JSON.parse(text) as { selectedNodeIds?: string[] }).selectedNodeIds ?? []
}

describe("a node removed from the board leaves the selection", () => {
    test("an agent's removeNodes of a selected node: the read and the board both drop it", async () => {
        const server = mountBoard()
        expect(bridge !== null).toBe(true)
        bridge!.setSelection(["keep", "gone"])
        flushAll()
        // Liveness: both are selected before the removal.
        expect([...bridge!.getSelectedNodeIds()].sort()).toEqual(["gone", "keep"])

        await graphAction(server, [{ action: "removeNodes", nodeIds: ["gone"] }])
        expect(actions.graph.nodes.map(n => n.id)).toEqual(["keep"])
        expect(bridge!.getSelectedNodeIds()).toEqual(["keep"])
        expect(await selectedRead(server)).toEqual(["keep"])
        expectElement("forget-root").toBeVisible()
    })

    test("an undo that takes a selected node away drops it too", async () => {
        const server = mountBoard()
        await graphAction(server, [{ action: "addNode", type: "math", position: { x: 700, y: 100 } }])
        const added = actions.graph.nodes.find(n => n.id !== "keep" && n.id !== "gone")!
        expect(added !== undefined).toBe(true)
        bridge!.setSelection([added.id])
        flushAll()
        expect(bridge!.getSelectedNodeIds()).toEqual([added.id])

        actions.undo()
        flushAll()
        expect(actions.graph.nodes.some(n => n.id === added.id)).toBe(false)
        expect(bridge!.getSelectedNodeIds()).toEqual([])
    })

    test("a graph change that removes nothing leaves the selection as it is", () => {
        mountBoard()
        bridge!.setSelection(["keep", "gone"])
        flushAll()
        actions.handleAction({ type: "moveNodes", nodeIds: ["keep"], dx: 20, dy: 20, interim: false })
        flushAll()
        expect(actions.graph.nodes.find(n => n.id === "keep")!.x).toBe(120)
        expect([...bridge!.getSelectedNodeIds()].sort()).toEqual(["gone", "keep"])
    })

    test("forgetNodes drops only the ids it is given: one selected before it lands stays (a paste)", () => {
        const store = new NodeInteractionStore()
        store.setSelection(new Set(["a", "b", "pasted"]))
        let heard = 0
        const off = store.subscribeSelection(() => { heard++ })
        store.forgetNodes(["b", "never-selected"])
        expect([...store.getSelection()].sort()).toEqual(["a", "pasted"])
        expect(heard).toBe(1)
        // Nothing of it selected: no change, nobody told.
        store.forgetNodes(["zzz"])
        expect(heard).toBe(1)
        off()
    })
})
