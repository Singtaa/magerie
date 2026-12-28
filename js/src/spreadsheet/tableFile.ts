// A table file into a new Spreadsheet node's workbook (#1088 phase 2). A
// .csv / .tsv is read here (its BOM dropped, its delimiter chosen) and
// imported as typed values; an .xlsx is read natively into a workbook of its
// own, sheets, formulas and styles included. The board's file drop makes the
// node and calls importTableFile before adding it.

import { adoptWorkbook } from "../sheet"
import { seedSpreadsheetFromPaste } from "./seedFromPaste"
import type { SheetPaste } from "./types"

export const TABLE_FILE_EXTENSIONS = [".csv", ".tsv", ".tab", ".xlsx"]

/** The largest table file a drop reads. */
const MAX_TABLE_FILE_BYTES = 50 * 1024 * 1024

/** Comma, or semicolon when the first line has more of them (the CSV of
 *  locales that write decimal commas). Tab for .tsv / .tab. */
function delimiterFor(path: string, text: string): SheetPaste["delimiter"] {
    const ext = path.slice(path.lastIndexOf(".")).toLowerCase()
    if (ext !== ".csv") return "\t"
    const end = text.search(/\r?\n/)
    const first = end < 0 ? text : text.slice(0, end)
    const count = (ch: string) => first.split(ch).length - 1
    return count(";") > count(",") ? ";" : ","
}

/** The file as a table to import, or why it cannot be one. */
function readTableFile(path: string): { ok: true; paste: SheetPaste } | { ok: false; reason: string } {
    const size = magerie.fs.stat(path)
    if (size.ok && size.value.size > MAX_TABLE_FILE_BYTES) return { ok: false, reason: "Too large for a sheet (over 50 MB)" }
    const read = magerie.fs.readFile(path)
    if (!read.ok) return { ok: false, reason: "Could not read the file" }
    const text = read.value.charCodeAt(0) === 0xfeff ? read.value.slice(1) : read.value
    if (text.trim() === "") return { ok: false, reason: "The file is empty" }
    return { ok: true, paste: { text, delimiter: delimiterFor(path, text), hasHeader: false } }
}

/** Fills the node's workbook from the file: null when it imported, else why
 *  not. */
export function importTableFile(nodeId: string, path: string): string | null {
    if (path.toLowerCase().endsWith(".xlsx")) {
        const id = magerie.sheet?.fromXlsxFile(path) ?? null
        if (id === null) return magerie.sheet?.lastError() || "The workbook did not import"
        adoptWorkbook(nodeId, id)
        return null
    }
    const table = readTableFile(path)
    if (!table.ok) return table.reason
    // A file keeps its asterisks: only a paste reads markdown.
    return seedSpreadsheetFromPaste(nodeId, table.paste, true) ? null : magerie.sheet?.lastError() || "The table did not import"
}
