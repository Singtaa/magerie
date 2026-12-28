// graph_action layerAction (and node.layer in a run): an agent's layer edit
// is the board's own LayerAction, so it lands in the Image node's History
// (its paint scope) as the person's edit does, not in graph scope.
//
// An artist try asked an agent to set every layer of a painting to Multiply.
// The only door was setParams on the whole layers array: a graph-scope write
// the node's History never showed, and a partial entry could drop fields.
// That write is refused now (mcp-refuse-what-cannot-work), and this is the
// door it points at.
//
// The harness wires NodeGraph to useGraphActions the way GraphContentArea
// does, and the MCP context to that owner and the board's own bridge, so the
// agent's call takes the production path through useImageLayerSession.

import React, { useMemo } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { NodeGraph, useGraphActions, createGraphNode, imagePaintScope } from "../src/node-graph"
import type { Graph, GraphNode, GraphCommandBridge, UseGraphActionsResult } from "../src/node-graph"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { MCPAppRefs, MCPServer, JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { Layer } from "../src/nodes"
import type { Scope } from "../src/actions"
import { SettingsProvider } from "../src/settings"
import { ThemeProvider } from "../src/theme"
import { TooltipProvider } from "../src/tooltip"

let actions: UseGraphActionsResult = null as unknown as UseGraphActionsResult
let bridge: GraphCommandBridge | null = null
const graphRef: { current: Graph } = { current: { nodes: [], connections: [] } }

function layer(id: string, name: string): Layer {
    return { id, name, visible: true, opacity: 1, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false }
}

function start(): Graph {
    const img = createGraphNode({ type: "image", id: "img", x: 100, y: 100 })
    img.params = { ...img.params, canvasWidth: 64, canvasHeight: 64, layers: [layer("sky", "Sky"), layer("balloon", "Balloon")], activeLayerId: "balloon" }
    const one = createGraphNode({ type: "image", id: "one", x: 500, y: 100 })
    one.params = { ...one.params, canvasWidth: 64, canvasHeight: 64, layers: [layer("only", "Only")], activeLayerId: "only" }
    return { nodes: [img, one, createGraphNode({ type: "math", id: "m", x: 100, y: 500 })], connections: [] }
}

function Owner({ seed }: { seed: Graph }) {
    const initial = useMemo<Graph>(() => seed, [seed])
    const a = useGraphActions(initial, { onActionApplied: (_action, g) => { graphRef.current = g } })
    actions = a
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View testID="layer-action-root" style={{ width: 1200, height: 800 }}>
                        <NodeGraph initialGraph={a.graph} onAction={a.handleAction} actionLog={a.actionLog} onBridgeReady={b => { bridge = b }} />
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

type Row = { success: boolean; error?: string; undoSteps?: number }
type Tool = ((name: string, args: Record<string, unknown>) => { isError?: boolean; data: Record<string, unknown> }) & { read: (uri: string) => string }

function mountBoard(): Tool {
    const seed = start()
    graphRef.current = seed
    bridge = null
    mountTestHarness(<Owner seed={seed} />)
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
        // As the app's refs (mcpAppRefs): steps, not actions.
        getUndoCounts: () => {
            const s = actions.actionLog.getStepCounts()
            return { undoCount: s.undoSteps, redoCount: s.redoSteps }
        },
    }
    const server: MCPServer = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    const call = (name: string, args: Record<string, unknown>) => {
        const r = (server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest) as JSONRPCResponse)
            .result as { isError?: boolean; structuredContent?: Record<string, unknown> }
        flushAll()
        return { isError: r.isError, data: r.structuredContent ?? {} }
    }
    const read = (uri: string) => {
        const r = (server.handleMessage({ jsonrpc: "2.0", id: id++, method: "resources/read", params: { uri } } as JSONRPCRequest) as JSONRPCResponse)
            .result as { contents: Array<{ text?: string }> }
        return r.contents[0]?.text ?? ""
    }
    return Object.assign(call, { read })
}

function graphAction(tool: Tool, list: unknown[]): Row[] {
    return (tool("graph_action", { actions: list }).data as { results: Row[] }).results
}

const nodeOf = (id: string): GraphNode => graphRef.current.nodes.find(n => n.id === id)!
const layersOf = (id: string): Layer[] => (nodeOf(id).params as { layers: Layer[] }).layers
const modes = (id: string) => layersOf(id).map(l => `${l.name}:${l.blendMode}`).join(" ")
const steps = (scope: Scope) => actions.actionLog.getActionsByScope(scope).length
const multiply = (layerId: string) => ({ action: "layerAction", nodeId: "img", op: { type: "setBlendMode", layerId, blendMode: "multiply" } })

describe("graph_action layerAction: the board's own layer edit", () => {
    test("every layer to Multiply in one batch: one step each in the node's History, none in graph scope; undo takes one back", () => {
        const tool = mountBoard()
        const nodeScope = imagePaintScope(nodeOf("img"))
        const graphSteps = steps("graph")
        const rows = graphAction(tool, [multiply("sky"), multiply("balloon")])
        expect(rows.map(r => r.success)).toEqual([true, true])
        expect(rows.map(r => r.undoSteps)).toEqual([1, 1])
        expect(modes("img")).toBe("Sky:multiply Balloon:multiply")
        expect(steps(nodeScope)).toBe(2)
        expect(steps("graph")).toBe(graphSteps)

        actions.undo()
        flushAll()
        expect(modes("img")).toBe("Sky:multiply Balloon:normal")
    })

    test("add, rename, setOpacity, toggleVisible and reorder each make one step, and do what they say", () => {
        const tool = mountBoard()
        const nodeScope = imagePaintScope(nodeOf("img"))
        const rows = graphAction(tool, [
            { action: "layerAction", nodeId: "img", op: { type: "add" } },
            { action: "layerAction", nodeId: "img", op: { type: "rename", layerId: "sky", name: "Dusk" } },
            { action: "layerAction", nodeId: "img", op: { type: "setOpacity", layerId: "sky", opacity: 0.5 } },
            { action: "layerAction", nodeId: "img", op: { type: "toggleVisible", layerId: "balloon" } },
            { action: "layerAction", nodeId: "img", op: { type: "reorder", fromIndex: 0, toIndex: 1 } },
        ])
        expect(rows.map(r => r.success)).toEqual([true, true, true, true, true])
        expect(rows.map(r => r.undoSteps)).toEqual([1, 1, 1, 1, 1])
        expect(steps(nodeScope)).toBe(5)
        const ls = layersOf("img")
        expect(ls.length).toBe(3)
        expect(ls[1].name).toBe("Dusk")
        expect(ls[1].opacity).toBe(0.5)
        expect(ls.find(l => l.id === "balloon")!.visible).toBe(false)
    })

    test("what the board would drop or cannot take is refused with the reason, and nothing changes", () => {
        const tool = mountBoard()
        const nodeScope = imagePaintScope(nodeOf("img"))
        // Liveness: the batch reaches the board (one edit that does land).
        expect(graphAction(tool, [multiply("balloon")])[0].success).toBe(true)
        const before = JSON.stringify(layersOf("img"))
        const stepsBefore = steps(nodeScope)
        const cases: Array<[unknown, string]> = [
            [{ action: "layerAction", nodeId: "img", op: { type: "setBlendMode", layerId: "sky", blendMode: "linear burn" } }, "\"linearBurn\""],
            [{ action: "layerAction", nodeId: "img", op: { type: "setBlendMode", layerId: "cloud", blendMode: "multiply" } }, "\"sky\" (Sky)"],
            [{ action: "layerAction", nodeId: "img", op: { type: "mergeDown", layerId: "sky" } }, "the bottom layer"],
            [{ action: "layerAction", nodeId: "img", op: { type: "setOpacity", layerId: "sky", opacity: 50 } }, "from 0 to 1"],
            [{ action: "layerAction", nodeId: "img", op: { type: "reorder", fromIndex: 0, toIndex: 2 } }, "to 1"],
            [{ action: "layerAction", nodeId: "img", op: { type: "addPicture", name: "x", textureId: "t" } }, "\"setBlendMode\""],
            [{ action: "layerAction", nodeId: "img", op: { type: "setBlendMode", layerId: "sky", mode: "multiply" } }, "not \"mode\""],
            [{ action: "layerAction", nodeId: "one", op: { type: "delete", layerId: "only" } }, "only layer"],
            [{ action: "layerAction", nodeId: "m", op: { type: "add" } }, "layers belong to Image nodes"],
        ]
        for (const [action, says] of cases) {
            const [row] = graphAction(tool, [action])
            expect(`${says}: ${row.success}`).toBe(`${says}: false`)
            expect(row.error).toContain(says)
            expect(row.error).toContain("Nothing was changed.")
        }
        expect(JSON.stringify(layersOf("img"))).toBe(before)
        expect(layersOf("one").length).toBe(1)
        expect(steps(nodeScope)).toBe(stepsBefore)
    })
})

describe("what an agent reads about layers", () => {
    // The cold agent's try: the modes were in a 75 KB search answer, and
    // nothing said a batch of layer edits is a step each.
    test("graph-actions names every blend mode and the way to make several layer edits one step", () => {
        const doc = mountBoard().read("magerie://docs/graph-actions")
        const row = doc.split("\n").find(l => l.startsWith("| layerAction |")) ?? ""
        for (const mode of ["normal", "multiply", "linearBurn", "luminosity", "pinLight"]) expect(row).toContain(mode)
        expect(row).toContain("node.layer(op)")
        expect(row).toContain("ONE step")
    })
})

describe("node.layer(op) in a run", () => {
    test("a run sets every layer to Multiply: one undo step, the edits in the node's History", () => {
        const tool = mountBoard()
        const nodeScope = imagePaintScope(nodeOf("img"))
        const r = tool("run_script", {
            name: "multiply.js",
            source: "var img = board.node(\"img\"); img.get().layers.forEach(function (l) { img.layer({ type: \"setBlendMode\", layerId: l.id, blendMode: \"multiply\" }) }); return img.get().layers.length",
        }).data as { success: boolean; value?: unknown; undoSteps?: number; error?: { message: string } }
        expect(r.error?.message ?? "").toBe("")
        expect(r.success).toBe(true)
        expect(r.value).toBe(2)
        expect(r.undoSteps).toBe(1)
        expect(modes("img")).toBe("Sky:multiply Balloon:multiply")
        expect(steps(nodeScope)).toBe(2)

        // undo_redo itself: one step back, and its counts are steps (the try
        // answered redoCount 4 for a four-layer run).
        const undone = tool("undo_redo", { direction: "undo" }).data as { stepsApplied: number; undoCount?: number; redoCount?: number }
        expect(undone.stepsApplied).toBe(1)
        expect(modes("img")).toBe("Sky:normal Balloon:normal")
        expect(undone.undoCount).toBe(0)
        expect(undone.redoCount).toBe(1)
    })

    test("a run that throws after a layer edit puts the layers back, and a refused op throws its reason", () => {
        const tool = mountBoard()
        const nodeScope = imagePaintScope(nodeOf("img"))
        const thrown = tool("run_script", {
            name: "half.js",
            source: "var img = board.node(\"img\"); img.layer({ type: \"setBlendMode\", layerId: \"sky\", blendMode: \"multiply\" }); img.layer({ type: \"mergeDown\", layerId: \"sky\" })",
        }).data as { success: boolean; error?: { message: string } }
        expect(thrown.success).toBe(false)
        expect(thrown.error?.message ?? "").toContain("cannot merge down")
        expect(modes("img")).toBe("Sky:normal Balloon:normal")
        expect(steps(nodeScope)).toBe(0)
    })
})
