// A pasted table into a workbook (#1088). A copy from Excel, Sheets or
// Numbers that carries an HTML table imports from it natively, with its look
// (bold, colours, number formats); otherwise delimited sources (TSV, CSV)
// import as they are, and a Markdown table and JSON rows, which carry their
// own syntax, are read again here into tab-separated rows (the classifier's
// rows are only a sample).

import type { SheetPaste } from "./types"

function tsvField(cell: string): string {
    return /[\t\n\r"]/.test(cell) ? `"${cell.replace(/"/g, "\"\"")}"` : cell
}

function tsv(rows: readonly (readonly string[])[]): string {
    return rows.map(r => r.map(tsvField).join("\t")).join("\n")
}

const SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/

/** A Markdown table's rows: the header, then every later line with a pipe. */
function markdownRows(text: string): string[][] {
    const lines = text.split(/\r?\n/)
    const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(c => c.trim())
    for (let i = 0; i + 1 < lines.length; i++) {
        if (lines[i].includes("|") && SEPARATOR.test(lines[i + 1])) {
            return [cells(lines[i]), ...lines.slice(i + 2).filter(l => l.includes("|")).map(cells)]
        }
    }
    return []
}

/** JSON rows: arrays of scalars, or objects (their keys, in first-seen
 *  order, are the header). */
function jsonRows(text: string): string[][] {
    let value: unknown
    try { value = JSON.parse(text.trim()) } catch { return [] }
    if (!Array.isArray(value)) return []
    const cell = (v: unknown) => v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v)
    if (value.every(r => Array.isArray(r))) return (value as unknown[][]).map(r => r.map(cell))
    const keys: string[] = []
    for (const r of value) if (r && typeof r === "object") for (const k of Object.keys(r)) if (!keys.includes(k)) keys.push(k)
    return [keys, ...value.map(r => keys.map(k => cell((r as Record<string, unknown> | null)?.[k])))]
}

/** The paste as text and delimiter the engine's delimited import reads. */
function delimitedTable(paste: Pick<SheetPaste, "text" | "delimiter" | "source">): { text: string; delimiter: SheetPaste["delimiter"] } {
    if (paste.source === "markdown") return { text: tsv(markdownRows(paste.text)), delimiter: "\t" }
    if (paste.source === "json") return { text: tsv(jsonRows(paste.text)), delimiter: "\t" }
    return { text: paste.text, delimiter: paste.delimiter }
}

/** Imports the paste at (row, column) of `sheet`: its HTML table when it has
 *  one (its look and column widths come along), else its delimited text,
 *  whose text cells' markdown marks become rich text unless `literal` (a
 *  file opened from disk keeps its text as written).
 *  The rows imported, or -1; `styled` when the HTML was used; `steps` the
 *  engine undo steps it made (the import, then its sizes), undone together. */
export function importTableAt(sheetId: string, sheet: number, row: number, column: number, paste: Pick<SheetPaste, "text" | "delimiter" | "source" | "html">, literal = false): { rows: number; styled: boolean; steps: number } {
    const engine = magerie.sheet
    if (!engine) return { rows: -1, styled: false, steps: 0 }
    if (paste.html && /<table[\s>]/i.test(paste.html) && (paste.source === "tsv" || paste.source === "html-table")) {
        const done = engine.importHtml(sheetId, sheet, row, column, paste.html)
        if (done) return { rows: done.rows, styled: true, steps: done.steps }
    }
    const table = delimitedTable(paste)
    if (table.text === "") return { rows: -1, styled: false, steps: 0 }
    const rows = engine.importDelimited(sheetId, sheet, row, column, table.text, table.delimiter, !literal)
    return { rows, styled: false, steps: rows >= 0 ? 1 : 0 }
}
