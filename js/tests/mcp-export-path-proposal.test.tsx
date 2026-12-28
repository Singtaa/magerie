// An agent proposes where an Image Exporter writes; the person confirms
// (the ruling on D2, form 2). graph_action setParams { filePath }
// stores the path on the node, but the person's next press does not write
// there: it opens the save dialog on that folder and name. What the person
// picks is confirmed on this computer, and later presses write straight there
// ("the same set next time" after one confirm). The same step guards a path
// that came with a received document (#1317, export-path-confirm.test.tsx).
//
// Production path: the real MCP server's graph_action, then the real
// useImageExport hook pressing the node's Export button.

import React, { useEffect } from "react"
import { describeIf, test, expect, mountTestHarness, stubNative } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp/types"
import { createGraphNode } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { isGPUAvailable } from "../src/pipeline"
import type { NodeOutput } from "../src/pipeline"
import { useImageExport } from "../src/app"
import type { UseImageExportResult } from "../src/app"

/** The board: one Image Exporter "ex". Param writes land on it, as the app's
 *  dispatcher would apply them. */
function board() {
    const graph = {
        nodes: [createGraphNode({ type: "export", x: 0, y: 0, id: "ex" })],
        connections: [{ id: "w", fromNodeId: "src", fromPortId: "src-out-image", toNodeId: "ex", toPortId: "ex-in-image" }],
    } as Graph
    const apply = (a: NodeGraphAction) => {
        if (a.type !== "paramChange") return
        const ex = graph.nodes[0]
        ex.params = { ...(ex.params as object), [a.paramKey]: a.value } as typeof ex.params
    }
    return { graph, apply, filePath: () => (graph.nodes[0].params as { filePath?: string }).filePath ?? "" }
}

function agentSets(b: ReturnType<typeof board>, params: Record<string, unknown>): { success: boolean; error?: string } {
    const refs: MCPAppRefs = {
        getGraph: () => b.graph,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: b.apply,
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const res = server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call",
        params: { name: "graph_action", arguments: { actions: [{ action: "setParams", nodeId: "ex", params }] } },
    } as JSONRPCRequest) as JSONRPCResponse
    return (res.result as { structuredContent: { results: Array<{ success: boolean; error?: string }> } }).structuredContent.results[0]
}

function mountPress(b: ReturnType<typeof board>, tex: string): () => void {
    let hook: UseImageExportResult | null = null
    function Harness() {
        const result = useImageExport({
            documentName: "doc",
            graphRef: { current: b.graph },
            dispatchGraphActionRef: { current: b.apply },
            // The press reads the wired picture.
            getNodeOutput: (n: string) => (n === "src" ? { type: "image", handle: { isGPU: true, textureId: tex, width: 8, height: 8 } } : null) as NodeOutput | null,
            documentPathRef: { current: "/Users/me/boards/rocks.mage" },
            pipeline: { execute: () => {} },
        })
        useEffect(() => { hook = result })
        return null
    }
    mountTestHarness(<Harness />)
    if (!hook) throw new Error("hook not mounted")
    const h = hook as UseImageExportResult
    return () => h.handleExportFromNode("ex")
}

describeIf(isGPUAvailable(), "graph_action setParams: an agent's file path is a proposal the person confirms", () => {
    test("the agent's path is stored; the person's press asks on it, and only their pick writes straight after", () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, `mcp-export-proposal-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        const proposed = magerie.fs.join(dir, "rock_01.png")
        const tex = magerie.gpu!.createBlankTexture(8, 8, 0.5, 0.5, 0.5, 1)
        try {
            const b = board()
            const row = agentSets(b, { filePath: proposed })
            expect(row.error).toBeUndefined()
            expect(row.success).toBe(true)
            expect(b.filePath()).toBe(magerie.fs.join(magerie.fs.resolve(dir), "rock_01.png"))

            stubNative(magerie.dialog, "showAlert", (() => {}) as typeof magerie.dialog.showAlert)
            const asks: Array<{ defaultName?: string; defaultPath?: string }> = []
            let answer = ""
            stubNative(magerie.dialog, "showSaveDialog", ((o: { defaultName?: string; defaultPath?: string }, cb: (p: string) => void) => {
                asks.push({ defaultName: o.defaultName, defaultPath: o.defaultPath })
                cb(answer)
            }) as typeof magerie.dialog.showSaveDialog)
            const press = mountPress(b, tex)

            // The planted path: the person's press asks, on its folder and
            // name, and nothing is written while they have not picked.
            press()
            expect(asks).toEqual([{ defaultName: "rock_01.png", defaultPath: magerie.fs.resolve(dir) }])
            expect(magerie.fs.exists(proposed)).toBe(false)

            // They accept the proposal: written, and the next press goes
            // straight there with no dialog.
            answer = b.filePath()
            press()
            expect(asks.length).toBe(2)
            expect(magerie.fs.exists(proposed)).toBe(true)
            magerie.fs.delete(proposed)
            press()
            expect(magerie.fs.exists(proposed)).toBe(true)
            expect(asks.length).toBe(2)
        } finally {
            magerie.gpu!.releaseTexture(tex)
            if (magerie.fs.exists(proposed)) magerie.fs.delete(proposed)
            magerie.fs.delete(dir)
        }
    })
})
