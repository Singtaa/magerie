// An agent's edits must not land behind the Recover Document dialog (#710).
// After an unclean exit the next launch asks whether to restore the crashed
// board, and the agent server keeps serving meanwhile: an agent's graph_action
// and paint calls succeeded on the board behind the dimmed dialog, unseen, and
// Restore then replaced or mixed with what it built. While the app names a
// blocking prompt, every tool that changes the board or its document refuses
// and names the dialog; reads still answer, and the answer lifts the block.
// Each refusal has an accepted twin with no prompt up, so a guard that refuses
// everything fails.

import { describe, test, expect } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs, ToolCallResult } from "../src/mcp"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph } from "../src/graph-model"

const RECOVER = "Recover Document?"

interface World {
    prompt: string | null
    dispatched: NodeGraphAction[]
    undos: number
    saves: number
    call: (name: string, args: Record<string, unknown>) => ToolCallResult
    toolNames: () => string[]
}

function world(): World {
    const graph: Graph = { nodes: [], connections: [] }
    const w: World = {
        prompt: RECOVER, dispatched: [], undos: 0, saves: 0,
        call: () => { throw new Error("not wired") },
        toolNames: () => [],
    }
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Untitled",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (a) => { w.dispatched.push(a) },
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => { w.undos++ },
        redo: () => {},
        getCanUndo: () => true,
        getCanRedo: () => false,
        saveDocument: () => { w.saves++; return { ok: true } },
        getBlockingPrompt: () => w.prompt,
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    const request = (method: string, params: Record<string, unknown>) =>
        server.handleMessage({ jsonrpc: "2.0", id: id++, method, params } as JSONRPCRequest) as JSONRPCResponse
    w.call = (name, args) => request("tools/call", { name, arguments: args }).result as ToolCallResult
    w.toolNames = () => (request("tools/list", {}).result as { tools: Array<{ name: string }> }).tools.map(t => t.name)
    return w
}

const text = (r: ToolCallResult) => r.content.map(c => c.type === "text" ? c.text : "").join("")

const ADD_NOISE = { actions: [{ action: "addNode", type: "noise", position: { x: 0, y: 0 } }] }

/** Every board tool that changes the board or its document, with a call it
 *  would otherwise run. */
const EDITS: Array<[string, Record<string, unknown>]> = [
    ["graph_action", ADD_NOISE],
    ["paint", { nodeId: "image-1", strokes: [{ points: [{ x: 1, y: 1 }, { x: 9, y: 9 }] }] }],
    ["import_images", { images: [{ filePath: "picture.png" }] }],
    ["undo_redo", { direction: "undo" }],
    ["save_document", { filePath: "agent-board.mage" }],
    ["mesh", { nodeId: "mesh-1", op: { op: "clear" } }],
]

describe("an agent's edits wait for the Recover Document answer (#710)", () => {
    test("under the dialog each tool that changes the board refuses, names the dialog and changes nothing", () => {
        const w = world()
        const seen = EDITS.map(([name, args]) => {
            const r = w.call(name, args)
            return `${name}: ${r.isError === true ? "refused" : "ran"}${text(r).includes(`"${RECOVER}"`) ? ", names the dialog" : ""}`
        })
        expect(seen).toEqual(EDITS.map(([name]) => `${name}: refused, names the dialog`))
        expect({ dispatched: w.dispatched.length, undos: w.undos, saves: w.saves }).toEqual({ dispatched: 0, undos: 0, saves: 0 })
    })

    test("with no dialog up the same edits run (the twin)", () => {
        const w = world()
        w.prompt = null
        const add = w.call("graph_action", ADD_NOISE)
        expect(add.isError === true).toBe(false)
        expect(w.dispatched.filter(a => a.type === "addNode").length).toBe(1)
        const undo = w.call("undo_redo", { direction: "undo" })
        expect(undo.isError === true).toBe(false)
        expect(w.undos).toBe(1)
    })

    test("reads still answer under the dialog, and every tool stays listed", () => {
        const w = world()
        const search = w.call("search_nodes", { query: "noise" })
        expect(search.isError === true).toBe(false)
        expect(text(search).includes(RECOVER)).toBe(false)
        const names = w.toolNames()
        expect(EDITS.map(([name]) => name).filter(n => !names.includes(n))).toEqual([])
    })

    test("answering the dialog lifts the block", () => {
        const w = world()
        expect(w.call("graph_action", ADD_NOISE).isError).toBe(true)
        expect(w.dispatched.length).toBe(0)
        w.prompt = null
        expect(w.call("graph_action", ADD_NOISE).isError === true).toBe(false)
        expect(w.dispatched.filter(a => a.type === "addNode").length).toBe(1)
    })
})
