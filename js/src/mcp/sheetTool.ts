// The sheet tool: an agent reads and fills a Spreadsheet node (#1088). A
// call's ops land as one undo step on the board the person sees, through the
// node's own path (spreadsheet commitSheetChange, reached as
// MCPAppRefs.sheetStep), so their Cmd+Z takes the agent's step back. A value
// is typed as a person types it: a number, text, or "=formula". All or
// nothing: a refused op puts the workbook back and names its index.

import { sheetForNode, liveSheetForNode } from "../spreadsheet"
import type { SheetEditResult, SheetOp } from "./sheetTypes"
import type { MCPAppRefs, MCPContext, NodeSnapshot, ToolCallResult, ToolHandler } from "./types"
import { resolveNodeArg, noSuchNode } from "./nodeArg"
import { errorResult, jsonResult, requireString, resolveWindowId } from "./toolResults"

/** At most this many cells and ops in one call. */
const MAX_CELLS = 5000
const MAX_SHEET_OPS = 200
const LAST_ROW = 1048576
const LAST_COLUMN = 16384

type Range = [row: number, column: number, lastRow: number, lastColumn: number]

/** 1 for "A", 27 for "AA"; 0 when it is no column. */
function columnNumber(letters: string): number {
    let n = 0
    for (const ch of letters.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64
    return n >= 1 && n <= LAST_COLUMN ? n : 0
}

/** "B2" or "B2:D9", first cell first whichever way it was given. */
function parseSheetRange(text: unknown): Range | null {
    const m = typeof text === "string" ? /^\s*([A-Za-z]{1,3})([0-9]{1,7})(?::([A-Za-z]{1,3})([0-9]{1,7}))?\s*$/.exec(text) : null
    if (!m) return null
    const c0 = columnNumber(m[1]), r0 = Number(m[2])
    const c1 = m[3] ? columnNumber(m[3]) : c0, r1 = m[4] ? Number(m[4]) : r0
    if (!c0 || !c1 || r0 < 1 || r1 < 1 || r0 > LAST_ROW || r1 > LAST_ROW) return null
    return [Math.min(r0, r1), Math.min(c0, c1), Math.max(r0, r1), Math.max(c0, c1)]
}

/** "B" or "B:D" as first and last column. */
function parseColumns(text: unknown): [number, number] | null {
    const m = typeof text === "string" ? /^\s*([A-Za-z]{1,3})(?::([A-Za-z]{1,3}))?\s*$/.exec(text) : null
    if (!m) return null
    const a = columnNumber(m[1]), b = m[2] ? columnNumber(m[2]) : a
    return a && b ? [Math.min(a, b), Math.max(a, b)] : null
}

/** The style op's words, each as the engine names it. */
const STYLES: Record<string, { path: string; takes: (v: unknown) => boolean; what: string }> = {
    bold: { path: "font.b", takes: v => typeof v === "boolean", what: "true or false" },
    italic: { path: "font.i", takes: v => typeof v === "boolean", what: "true or false" },
    color: { path: "font.color", takes: isColour, what: "\"#rrggbb\"" },
    fill: { path: "fill.color", takes: isColour, what: "\"#rrggbb\"" },
    align: { path: "alignment.horizontal", takes: v => v === "left" || v === "center" || v === "right", what: "left, center or right" },
    format: { path: "num_fmt", takes: v => typeof v === "string" && v !== "", what: "a number format such as \"#,##0\"" },
}

function isColour(v: unknown): boolean {
    return typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v)
}

type Outcome = { steps: number } | { error: string; steps: number }

/** One op on the workbook: the engine undo steps it made, also when it stopped part way. */
function runOp(sheetId: string, op: SheetOp): Outcome {
    const sheet = magerie.sheet!
    const page = op.sheet ?? 0
    const count = sheet.sheetCount(sheetId)
    let steps = 0
    const no = (error: string): Outcome => ({ error, steps })
    const did = (ok: boolean) => { if (ok) steps++; return ok }
    const engine = () => no(sheet.lastError() || "the sheet refused it")
    if (!Number.isInteger(page) || page < 0 || page >= count) return no(`sheet is 0 to ${count - 1}`)
    switch (op.op) {
        case "write": {
            const at = parseSheetRange(op.at ?? "A1")
            if (!at) return no("at is a cell such as \"A2\"")
            if (!Array.isArray(op.rows) || !op.rows.every(Array.isArray)) return no("rows is a list of rows, each a list of values")
            for (const [r, row] of op.rows.entries()) {
                for (const [c, value] of row.entries()) {
                    if (value === null) continue
                    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return no(`rows[${r}][${c}] is not text, a number, true, false or null`)
                    if (!did(sheet.setInput(sheetId, page, at[0] + r, at[1] + c, String(value)))) return engine()
                }
            }
            return { steps }
        }
        case "style": {
            const range = parseSheetRange(op.range)
            if (!range) return no("range is cells such as \"A1:F1\"")
            const given = Object.keys(STYLES).filter(k => op[k as keyof SheetOp] !== undefined)
            if (given.length === 0) return no(`style takes ${Object.keys(STYLES).join(", ")}`)
            for (const key of given) {
                const value = op[key as keyof SheetOp] as unknown
                if (!STYLES[key].takes(value)) return no(`${key} is ${STYLES[key].what}`)
                if (!did(sheet.setRangeStyle(sheetId, page, ...range, STYLES[key].path, String(value)))) return engine()
            }
            return { steps }
        }
        case "width": {
            const columns = parseColumns(op.columns)
            if (!columns) return no("columns is a column such as \"B\" or \"B:D\"")
            if (typeof op.size !== "number" || !(op.size >= 8 && op.size <= 2000)) return no("size is points, 8 to 2000")
            return did(sheet.resize(sheetId, page, "column", columns[0], columns[1], op.size)) ? { steps } : engine()
        }
        case "freeze":
            // Two engine steps: the rows', then the columns'.
            return sheet.setFrozen(sheetId, page, op.rowCount ?? 0, op.columnCount ?? 0) ? { steps: 2 } : engine()
        case "clear": {
            const range = parseSheetRange(op.range)
            if (!range) return no("range is cells such as \"A2:F9\"")
            // Nothing there: no step, and nothing wrong.
            did(sheet.clearRange(sheetId, page, ...range))
            return { steps }
        }
        default:
            return no("ops are write, style, width, freeze and clear")
    }
}

function editSheet(refs: Pick<MCPAppRefs, "sheetStep">, node: NodeSnapshot | null, nodeId: string, ops: SheetOp[]): SheetEditResult {
    const refuse = (error: string, failedOp?: number): SheetEditResult => ({ success: false, error, ...(failedOp !== undefined ? { failedOp } : {}) })
    if (!node) return refuse(`Node not found: ${nodeId}`)
    if (node.type !== "spreadsheet") return refuse(`Node ${nodeId} is a ${node.type}, not a Spreadsheet node.`)
    const sheet = magerie.sheet
    if (!sheet || !refs.sheetStep) return refuse("Spreadsheets are unavailable here.")
    if (ops.length > 0) {
        if (sheetForNode(nodeId) === null) return refuse(sheet.lastError() || "The workbook could not be made.")
        let failed: { error: string; index: number } | null = null
        refs.sheetStep(nodeId, "Fill the sheet", sheetId => {
            let steps = 0
            for (const [i, op] of ops.entries()) {
                const out = runOp(sheetId, op)
                steps += out.steps
                if (!("error" in out)) continue
                failed = { error: out.error, index: i }
                for (; steps > 0; steps--) sheet.undo(sheetId)
                return 0
            }
            return steps
        })
        if (failed !== null) {
            const { error, index } = failed as { error: string; index: number }
            return refuse(`Op ${index} (${ops[index].op}): ${error}. Nothing changed.`, index)
        }
    }
    const id = liveSheetForNode(nodeId)
    return {
        success: true,
        opsApplied: ops.length,
        sheets: id === undefined ? [] : sheet.sheetNames(id).map((name, i) => ({ name, csv: sheet.sheetCsv(id, i) ?? "" })),
    }
}

/** MCPContext's editSheet, for createContext. */
export function sheetContext(
    refs: Pick<MCPAppRefs, "sheetStep">,
    validateWindow: (windowId: string) => boolean,
    nodeOf: (windowId: string, nodeId: string) => NodeSnapshot | null,
): Pick<MCPContext, "editSheet"> {
    return {
        editSheet(windowId, nodeId, ops) {
            if (!validateWindow(windowId)) return { success: false, error: `Window not found: ${windowId}` }
            return editSheet(refs, nodeOf(windowId, nodeId), nodeId, ops)
        },
    }
}

export const sheetTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "sheet",
        title: "Fill a Spreadsheet",
        description:
            "Read or fill a Spreadsheet node, as ONE undo step on the board the person sees: all or nothing, a refused op names its index and why. " +
            "Ops: {op:\"write\", at:\"A2\", rows:[[\"Post\", 2, \"=B2*2\"], ...]} types values from that cell (a number, text or \"=formula\"; null leaves the cell as it is, \"\" empties it); " +
            "{op:\"style\", range:\"A1:F1\", bold?, italic?, color?:\"#rrggbb\", fill?:\"#rrggbb\", align?:\"left\"|\"center\"|\"right\", format?:\"#,##0\"}; " +
            "{op:\"width\", columns:\"A:C\", size: points}; {op:\"freeze\", rowCount, columnCount}; {op:\"clear\", range} empties cells and keeps their look. " +
            "Each op may name its sheet (0 is the first). With no ops it only reads. The answer holds every sheet as CSV, formulas as their values. " +
            "For a new one, graph_action addNode type \"spreadsheet\", or import_images with a .csv, .tsv or .xlsx. " +
            "For a chart of it, addNode type \"chart\" and connect out-table to its in-table; params kind (columns, bars, stacked, line, ring), title, range, textSize (normal, large), color1 to color8.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                nodeId: { type: "string", description: "The Spreadsheet node (id or label)." },
                ops: { type: "array", items: { type: "object" }, description: `The ops, in order (at most ${MAX_SHEET_OPS}, writing at most ${MAX_CELLS} cells). Omit to read.` },
            },
            required: ["nodeId"],
        },
        outputSchema: {
            type: "object",
            properties: {
                success: { type: "boolean" },
                opsApplied: { type: "number" },
                sheets: { type: "array", items: { type: "object" }, description: "Each sheet's name and its cells as CSV, after the call." },
            },
            required: ["success"],
        },
        annotations: { readOnlyHint: false },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult {
        const windowId = resolveWindowId(args, ctx)
        const given = requireString(args, "nodeId")
        const ops = args.ops ?? []
        if (!Array.isArray(ops)) return errorResult("ops is a list of ops.")
        if (ops.length > MAX_SHEET_OPS) return errorResult(`At most ${MAX_SHEET_OPS} ops in one call; this one has ${ops.length}.`)
        const bad = ops.findIndex(op => typeof op !== "object" || op === null || typeof (op as { op?: unknown }).op !== "string")
        if (bad >= 0) return errorResult(`Op ${bad} is not an object with a string "op".`)
        let cells = 0
        for (const op of ops as SheetOp[]) for (const row of Array.isArray(op.rows) ? op.rows : []) cells += Array.isArray(row) ? row.length : 0
        if (cells > MAX_CELLS) return errorResult(`At most ${MAX_CELLS} cells in one call; this one has ${cells}. For more, import a .csv.`)
        const node = resolveNodeArg(ctx, windowId, given)
        if (!node.ok) return errorResult(node.error)
        if (!node.known) return errorResult(noSuchNode(given))
        const result = ctx.editSheet(windowId, node.id, ops as SheetOp[])
        if (!result.success) return errorResult(result.error)
        return jsonResult(result as unknown as Record<string, unknown>)
    },
}
