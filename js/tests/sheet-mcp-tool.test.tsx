// The agent's sheet tool (js/src/mcp/sheetTool.ts): a call's ops fill a
// Spreadsheet node as ONE step in the document's log through the node's own
// path (commitSheetChange, the app's wiring), a refused op leaves the
// workbook and the log as they were and names its index, and a person's undo
// and redo walk the agent's step. Not a Spreadsheet node: refused.

import { describeIf, test, expect, afterEach } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp/types"
import type { SheetEditResult } from "../src/mcp/sheetTypes"
import { ActionLog } from "../src/actions"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { commitSheetChange, peekSheetForNode, releaseAllSheets } from "../src/spreadsheet"

const HAS_SHEET = typeof magerie !== "undefined" && magerie.sheet !== undefined
const NODE = "results"

function world() {
    const log = new ActionLog()
    const graph: Graph = {
        nodes: [createGraphNode({ type: "spreadsheet", x: 0, y: 0, id: NODE, label: "Results" }), createGraphNode({ type: "noise", x: 400, y: 0, id: "noise-1" })],
        connections: [],
    }
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => { log.undo() },
        redo: () => { log.redo() },
        getCanUndo: () => log.getState().canUndo,
        getCanRedo: () => log.getState().canRedo,
        // As app/mcpAppRefs.ts.
        sheetStep: (nodeId, label, change) => { commitSheetChange(log, nodeId, label, change) },
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    const call = (args: Record<string, unknown>) => {
        const res = server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name: "sheet", arguments: args } } as JSONRPCRequest) as JSONRPCResponse
        const r = res.result as { isError?: boolean; content: Array<{ text: string }>; structuredContent?: SheetEditResult }
        return { isError: r.isError === true, text: r.content[0]?.text ?? "", data: r.structuredContent as SheetEditResult & { success: true } }
    }
    // Without its blank rows: an undone cell stays as an empty one.
    const csv = () => { const s = peekSheetForNode(NODE); return s === undefined ? "" : (magerie.sheet!.sheetCsv(s, 0) ?? "").split("\n").filter(l => /[^,"]/.test(l)).join("\n") }
    return { log, call, csv }
}

describeIf(HAS_SHEET, "The sheet tool: an agent fills a Spreadsheet node", () => {
    afterEach(() => releaseAllSheets())

    test("rows, a header's look, widths and a formula land as one undo step a person can take back", () => {
        const { log, call, csv } = world()
        const out = call({ nodeId: "Results", ops: [
            { op: "write", rows: [["Piece", "Pick", "Minutes"], ["Post", 2, 41], ["Niche", 1, 52]] },
            { op: "write", at: "A4", rows: [["Total", null, "=SUM(C2:C3)"]] },
            { op: "style", range: "A1:C1", bold: true, fill: "#dfe7dd", align: "center" },
            { op: "width", columns: "A:B", size: 180 },
            { op: "freeze", rowCount: 1 },
        ] })
        expect(out.isError, out.text).toBe(false)
        const want = ["Piece,Pick,Minutes", "Post,2,41", "Niche,1,52", "Total,,93"].join("\n")
        expect(csv()).toBe(want)
        expect(out.data.sheets[0].csv.trim(), "the answer is what the sheet holds").toBe(want)
        const s = peekSheetForNode(NODE)!
        expect(magerie.sheet!.trackSize(s, 0, "column", 2)).toBe(180)
        expect(magerie.sheet!.lastError()).toBe("")

        log.undo()
        expect(csv(), "one undo takes the whole call back").toBe("")
        expect(log.getState().canUndo).toBe(false)
        log.redo()
        expect(csv()).toBe(want)
    })

    test("a refused op names its index and leaves the sheet and the log alone", () => {
        const { log, call, csv } = world()
        expect(call({ nodeId: NODE, ops: [{ op: "write", rows: [["kept"]] }] }).isError).toBe(false)
        const out = call({ nodeId: NODE, ops: [{ op: "write", at: "A1", rows: [["gone"], ["gone too"]] }, { op: "style", range: "A1", color: "red" }] })
        expect(out.isError).toBe(true)
        expect(out.text).toContain("Op 1 (style): color is \"#rrggbb\"")
        expect(csv()).toBe("kept")
        log.undo()
        expect(csv(), "the first call was the only step").toBe("")
        expect(log.getState().canUndo).toBe(false)
    })

    test("no ops reads without a step; another node and an unknown one are refused", () => {
        const { log, call } = world()
        const read = call({ nodeId: NODE })
        expect(read.isError, read.text).toBe(false)
        expect(log.getState().canUndo).toBe(false)
        expect(call({ nodeId: "noise-1", ops: [{ op: "clear", range: "A1" }] }).text).toContain("not a Spreadsheet node")
        expect(call({ nodeId: "nobody" }).isError).toBe(true)
    })

    test("a cell reads in either case and past Z, a range either way round; nonsense is refused", () => {
        const { call, csv } = world()
        expect(call({ nodeId: NODE, ops: [{ op: "write", at: "ab2", rows: [["far"]] }, { op: "write", rows: [["a", "b"], ["c", "d"]] }] }).isError).toBe(false)
        expect(csv().split("\n")[1].split(",")[27]).toBe("far")
        expect(call({ nodeId: NODE, ops: [{ op: "clear", range: "AB2:A2" }] }).isError).toBe(false)
        expect(csv().startsWith("a,b"), "row 1 stays").toBe(true)
        expect(csv()).not.toContain("far")
        for (const bad of ["", "A0", "3A", "ZZZ1", "A1:", 7]) expect(call({ nodeId: NODE, ops: [{ op: "write", at: bad, rows: [["x"]] }] }).isError, String(bad)).toBe(true)
    })
})
