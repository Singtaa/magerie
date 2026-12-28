// Agent plan item 13 (docs/agent-review.md Part 4): graph_action's
// convertToSubgraph and exportOpenPorts. Every T2 agent built a subgraph and
// reported it had no outputs: a wrapper only gets the ports its boundary wires
// give it, and the app's way to add more is Export Open Ports inside it, which
// no agent could reach.
//
// The live level runs the UI's own Cmd+G / Cmd+Shift+G bridge path on a real
// board (NodeGraph); a subgraph interior below the user runs the same pure
// functions through the stored-graph applier. The whole T2 flow is pinned:
// wrap two nodes, see the wrapper has no outputs, export the open port inside
// it, and the wrapper now has one.

import React, { useCallback } from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames } from "./framework"
import { View } from "../src/magerie-react"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, GraphCommandBridge, NodeGraphAction, ToolMode } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { ContextMenuProvider } from "../src/components"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp/types"

const emptyRegistry = new CommandRegistry<{}>()

interface Row { index: number; action: string; success: boolean; id?: string; ids?: string[]; error?: string; warnings?: string[] }

/** The board the MCP context sees: the latest graph NodeGraph emitted, and
 *  every action either side dispatched. */
let bridge: GraphCommandBridge | null = null
let board: Graph = { nodes: [], connections: [] }
let dispatched: NodeGraphAction[] = []

function chain(): Graph {
    // noise -> blur: the blur's output is open. A wrapper around both had no
    // outputs (the T2 report); now its last output is a slot at once.
    const noise = createGraphNode({ type: "noise", id: "n1", x: 60, y: 60 })
    const blur = createGraphNode({ type: "blur", id: "n2", x: 360, y: 60 })
    const out = noise.outputs.find(p => p.type === "image")!
    const inp = blur.inputs.find(p => p.type === "image")!
    return {
        nodes: [noise, blur],
        connections: [{ id: "c1", fromNodeId: "n1", fromPortId: out.id, toNodeId: "n2", toPortId: inp.id }],
    }
}

function Board({ initial, toolMode }: { initial: Graph; toolMode: ToolMode }) {
    const onAction = useCallback((a: NodeGraphAction) => {
        dispatched.push(a)
        if (a.type === "setGraph") board = a.graph
    }, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <View style={{ width: 1200, height: 900 }}>
                            <NodeGraph initialGraph={initial} actionLog={new ActionLog()} onAction={onAction} toolMode={toolMode}
                                onBridgeReady={b => { if (b) bridge = b }} />
                        </View>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function mount(initial: Graph, toolMode: ToolMode = "select") {
    bridge = null
    board = initial
    dispatched = []
    mountTestHarness(<Board initial={initial} toolMode={toolMode} />)
    advanceFrames(3)
    flushAll()
    if (!bridge) throw new Error("board bridge not ready")
}

function refs(): MCPAppRefs {
    return {
        getGraph: () => board,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (a) => {
            dispatched.push(a)
            if (a.type === "setGraph") board = a.graph
        },
        getBridge: () => bridge,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
}

function graphAction(args: Record<string, unknown>): Row[] {
    const server = createMCPServer(createMCPContext(refs()))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const res = server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "graph_action", arguments: args },
    } as JSONRPCRequest) as JSONRPCResponse
    flushAll()
    return (res.result as { structuredContent: { results: Row[] } }).structuredContent.results
}

const node = (g: Graph, id: string) => g.nodes.find(n => n.id === id)
const labels = () => dispatched.flatMap(a => a.type === "setGraph" && a.label ? [a.label] : [])

describe("graph_action convertToSubgraph / exportOpenPorts (item 13)", () => {
    test("the T2 flow: wrap two nodes, the wrapper has the blur's output at once, and inside nothing is left open", () => {
        mount(chain())
        const [conv] = graphAction({ actions: [{ action: "convertToSubgraph", nodeIds: ["n1", "n2"] }] })
        expect(conv.success).toBe(true)
        const wrapperId = conv.id!
        const wrapper = node(board, wrapperId)
        expect(wrapper?.type).toBe("subgraph")
        expect(node(board, "n1")).toBe(undefined)
        expect(node(board, "n2")).toBe(undefined)
        // The UI's own path: one step with the command's label, wrapper selected.
        expect(labels()).toEqual(["Convert to Subgraph"])
        expect(bridge!.getSelectedNodeIds()).toEqual([wrapperId])
        // Every T2 agent saw no output here and had to export one from
        // inside; the last output is a slot at once.
        expect(wrapper!.outputs.map(p => p.type)).toEqual(["image"])

        // Inside the wrapper (a stored interior: the user is at the root),
        // the blur's output already feeds that slot: export finds nothing
        // open, says so, and adds no second output.
        const [exp] = graphAction({ graphPath: [wrapperId], actions: [{ action: "exportOpenPorts", nodeIds: ["n2"] }] })
        expect(exp.success).toBe(false)
        expect((exp.error ?? "").includes("No open ports")).toBe(true)
        expect(node(board, wrapperId)!.outputs.length).toBe(1)
    })

    test("live exportOpenPorts at the user's level: wired interface nodes, one step, selection untouched", () => {
        mount(chain())
        bridge!.setSelection(["n1"])
        const before = board.nodes.length
        const [row] = graphAction({ actions: [{ action: "exportOpenPorts", nodeIds: ["n2"] }] })
        expect(row.success).toBe(true)
        const ids = row.ids ?? []
        expect(ids.length).toBeGreaterThan(0)
        expect(board.nodes.length).toBe(before + ids.length)
        // Each created node is wired to n2.
        for (const id of ids) {
            expect(board.connections.some(c => (c.fromNodeId === id && c.toNodeId === "n2") || (c.toNodeId === id && c.fromNodeId === "n2"))).toBe(true)
        }
        expect(labels()).toEqual(["Export Open Ports"])
        expect(bridge!.getSelectedNodeIds()).toEqual(["n1"])
    })

    test("a stored batch can wrap nodes it just added, by $N", () => {
        mount(chain())
        const [conv] = graphAction({ actions: [{ action: "convertToSubgraph", nodeIds: ["n1", "n2"] }] })
        const rows = graphAction({ graphPath: [conv.id!], actions: [
            { action: "addNode", type: "noise", position: { x: 0, y: 400 } },
            { action: "addNode", type: "blur", position: { x: 300, y: 400 } },
            { action: "convertToSubgraph", nodeIds: ["$0", "$1"] },
        ] })
        expect(rows.map(r => r.success)).toEqual([true, true, true])
        expect(typeof rows[2].id).toBe("string")
        expect(rows[2].id).not.toBe(rows[0].id)
    })

    test("a paint tool active: both verbs refuse, say why, and change nothing", () => {
        mount(chain(), "brush")
        const rows = graphAction({ actions: [
            { action: "convertToSubgraph", nodeIds: ["n1", "n2"] },
            { action: "exportOpenPorts", nodeIds: ["n2"] },
        ] })
        expect(rows.map(r => r.success)).toEqual([false, false])
        for (const r of rows) expect((r.error ?? "").includes("paint tool")).toBe(true)
        expect(labels()).toEqual([])
        // Liveness: the same batch in the Select tool works.
        mount(chain())
        expect(graphAction({ actions: [{ action: "convertToSubgraph", nodeIds: ["n1", "n2"] }] })[0].success).toBe(true)
    })

    test("ids not on the level are skipped and named, on both levels", () => {
        mount(chain())
        // Live: a typo among real ids still wraps the real ones, and says so.
        const [conv] = graphAction({ actions: [{ action: "convertToSubgraph", nodeIds: ["n1", "typo", "n2"] }] })
        expect(conv.success).toBe(true)
        expect(node(board, "n1")).toBe(undefined)
        expect((conv.warnings ?? [])[0].includes('"typo"')).toBe(true)
        // Stored interior: the same, from the other applier, on a blur added
        // there (n2's ports are all wired: its output feeds the last-output slot).
        const [, exp] = graphAction({ graphPath: [conv.id!], actions: [
            { action: "addNode", type: "blur", position: { x: 0, y: 600 } },
            { action: "exportOpenPorts", nodeIds: ["ghost", "$0"] },
        ] })
        expect(exp.success).toBe(true)
        expect(node(board, conv.id!)!.outputs.length).toBe(2)
        expect((exp.warnings ?? [])[0].includes('"ghost"')).toBe(true)
        // Only unknown ids: the error names them.
        const [none] = graphAction({ graphPath: [conv.id!], actions: [{ action: "exportOpenPorts", nodeIds: ["ghost"] }] })
        expect(none.success).toBe(false)
        expect((none.error ?? "").includes('"ghost"')).toBe(true)
        // Liveness for the absence below: a clean call carries no warning.
        mount(chain())
        const [clean] = graphAction({ actions: [{ action: "convertToSubgraph", nodeIds: ["n1", "n2"] }] })
        expect(clean.success).toBe(true)
        expect((clean.warnings ?? []).some(w => w.includes("not found"))).toBe(false)
    })

    test("wrong input: the shape to send, or what was wrong", () => {
        mount(chain())
        const rows = graphAction({ actions: [
            { action: "convertToSubgraph" },
            { action: "exportOpenPorts", nodeIds: [] },
            { action: "convertToSubgraph", nodeIds: ["nope"] },
        ] })
        expect(rows.map(r => r.success)).toEqual([false, false, false])
        expect((rows[0].error ?? "").includes('"nodeIds"')).toBe(true)
        expect((rows[1].error ?? "").includes('"nodeIds"')).toBe(true)
        expect((rows[2].error ?? "").includes("No convertible nodes")).toBe(true)
        // Once n2's open ports are exported, exporting them again is a no-op
        // the agent hears about (liveness: the first export really ran).
        expect(graphAction({ actions: [{ action: "exportOpenPorts", nodeIds: ["n2"] }] })[0].success).toBe(true)
        const again = graphAction({ actions: [{ action: "exportOpenPorts", nodeIds: ["n2"] }] })[0]
        expect(again.success).toBe(false)
        expect((again.error ?? "").includes("No open ports")).toBe(true)
    })
})
