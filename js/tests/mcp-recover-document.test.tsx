// Who answers Recover Document (#1254): an agent answers it only on boards it
// started. While the dialog is up every board edit is blocked (#710), and
// over ssh nothing could answer it, so remote driving stopped. On a headless
// Magerie, the board an agent started, the agent now answers with
// recover_document; its crash check offers only headless sessions
// (native-session.test.tsx, #1254), so the work it restores or dismisses is
// never a person's. In a person's window the tool refuses and says a person
// must answer, and the blocked edits say the same. Each refusal has a twin
// that runs, so a guard that refuses everything fails.

import { describe, test, expect } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs, RecoveryChoice, ToolCallResult } from "../src/mcp"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph } from "../src/graph-model"

const RECOVER = "Recover Document?"
const ADD_NOISE = { actions: [{ action: "addNode", type: "noise", position: { x: 0, y: 0 } }] }

interface World {
    prompt: string | null
    answers: RecoveryChoice[]
    dispatched: NodeGraphAction[]
    call: (name: string, args: Record<string, unknown>) => Promise<ToolCallResult>
}

function world(headless: boolean): World {
    const graph: Graph = { nodes: [], connections: [] }
    const w: World = { prompt: RECOVER, answers: [], dispatched: [], call: () => { throw new Error("not wired") } }
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board 3",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (a) => { w.dispatched.push(a) },
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
        isHeadless: () => headless,
        getBlockingPrompt: () => w.prompt,
        // As App's handleCrashRecover / handleCrashDismiss: either answer closes the dialog.
        answerBlockingPrompt: async (choice) => { w.answers.push(choice); w.prompt = null },
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    w.call = async (name, args) => {
        const res = (await server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest)) as JSONRPCResponse
        return res.result as ToolCallResult
    }
    return w
}

const text = (r: ToolCallResult) => r.content.map(c => c.type === "text" ? c.text : "").join("")
const outcome = (r: ToolCallResult) => r.isError === true ? "refused" : "ran"

describe("recover_document: an agent answers Recover Document only on a board it started (#1254)", () => {
    test("in a person's window it refuses, says a person must answer, and leaves the dialog up", async () => {
        const w = world(false)
        const r = await w.call("recover_document", { choice: "dismiss" })
        expect(outcome(r)).toBe("refused")
        expect(text(r).includes("a person must answer it")).toBe(true)
        expect(text(r).includes(`"${RECOVER}"`)).toBe(true)
        expect({ answers: w.answers, prompt: w.prompt }).toEqual({ answers: [], prompt: RECOVER })
        // The edit stays blocked, and its refusal says the same, not "answer it yourself".
        const edit = await w.call("graph_action", ADD_NOISE)
        expect(outcome(edit)).toBe("refused")
        expect(text(edit).includes("a person must answer it")).toBe(true)
        expect(text(edit).includes("recover_document")).toBe(false)
        expect(w.dispatched.length).toBe(0)
    })

    test("on a headless board the blocked edit names recover_document, and restore answers the dialog (the twin)", async () => {
        const w = world(true)
        const edit = await w.call("graph_action", ADD_NOISE)
        expect(outcome(edit)).toBe("refused")
        expect(text(edit).includes("recover_document")).toBe(true)
        expect(text(edit).includes("a person must answer it")).toBe(false)
        const r = await w.call("recover_document", { choice: "restore" })
        expect(outcome(r)).toBe("ran")
        expect(JSON.parse(text(r))).toEqual({ success: true, choice: "restore" })
        expect({ answers: w.answers, prompt: w.prompt }).toEqual({ answers: ["restore"], prompt: null })
        // Answered, the board's edits run again.
        expect(outcome(await w.call("graph_action", ADD_NOISE))).toBe("ran")
        expect(w.dispatched.filter(a => a.type === "addNode").length).toBe(1)
    })

    test("on a headless board dismiss is the other button", async () => {
        const w = world(true)
        expect(outcome(await w.call("recover_document", { choice: "dismiss" }))).toBe("ran")
        expect(w.answers).toEqual(["dismiss"])
    })

    test("with no dialog up, or an unknown choice, nothing is answered", async () => {
        const w = world(true)
        const bad = await w.call("recover_document", { choice: "keep" })
        expect(outcome(bad)).toBe("refused")
        expect(text(bad).includes(`"restore" or "dismiss"`)).toBe(true)
        w.prompt = null
        const none = await w.call("recover_document", { choice: "restore" })
        expect(outcome(none)).toBe("refused")
        expect(text(none).includes("nothing to answer")).toBe(true)
        expect(w.answers).toEqual([])
    })
})
