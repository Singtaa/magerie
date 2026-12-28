// Is this a table? The detection rules (the Spreadsheet node's
// proposal, #1088, section 6), for smart paste's spreadsheet intent. Only a sample is split
// into rows here: QuickJS never parses a big paste; the node parses `text`
// natively.

import type { SheetDelimiter, SheetSource, SpreadsheetIntent } from "./types"

/** The most of the text a detector reads. */
const SAMPLE_BYTES = 64 * 1024
const SAMPLE_LINES = 500
/** Rows handed over for confidence and any preview. */
const SAMPLE_ROWS = 50
/** JSON is parsed whole, so only a small one is tried. */
const JSON_MAX_BYTES = 1024 * 1024

/** The first SAMPLE_BYTES / SAMPLE_LINES of text, cut at a line end. */
function sampleOf(text: string): string {
    let s = text.length > SAMPLE_BYTES ? text.slice(0, SAMPLE_BYTES) : text
    let lines = 0
    for (let i = 0; i < s.length; i++) {
        if (s.charCodeAt(i) === 10 && ++lines >= SAMPLE_LINES) { s = s.slice(0, i); break }
    }
    return s
}

/** RFC 4180 records: quoted fields may hold the delimiter, newlines and
 *  doubled quotes. Blank records are dropped. */
export function parseDelimited(text: string, delimiter: SheetDelimiter, maxRows = Infinity): string[][] {
    const rows: string[][] = []
    let row: string[] = []
    let field = ""
    let quoted = false
    let i = 0
    const n = text.length
    const endRow = () => {
        row.push(field)
        field = ""
        if (row.length > 1 || row[0].trim() !== "") rows.push(row)
        row = []
    }
    while (i < n && rows.length < maxRows) {
        const ch = text[i]
        if (quoted) {
            if (ch === "\"") {
                if (text[i + 1] === "\"") { field += "\""; i += 2; continue }
                quoted = false
            } else {
                field += ch
            }
            i++
            continue
        }
        if (ch === "\"" && field.trim() === "") { quoted = true; field = ""; i++; continue }
        if (ch === delimiter) { row.push(field); field = ""; i++; continue }
        if (ch === "\r" && text[i + 1] === "\n") { endRow(); i += 2; continue }
        if (ch === "\n" || ch === "\r") { endRow(); i++; continue }
        field += ch
        i++
    }
    if (rows.length < maxRows && (field !== "" || row.length > 0)) endRow()
    return rows
}

const NUMBER = /^[-+]?[$€£¥]?\s?(\d{1,3}([,.' ]\d{3})+|\d+)([.,]\d+)?\s?%?$/
const DATE = /^(\d{4}-\d{1,2}-\d{1,2}([T ][\d:.]+)?|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})$/

function isNumeric(value: string): boolean {
    const v = value.trim()
    return v !== "" && (NUMBER.test(v) || DATE.test(v))
}

/** Columns where at least 80% of the non-empty values below the first row
 *  parse as numbers or dates. */
function numericColumns(rows: string[][]): number[] {
    const width = Math.max(0, ...rows.map(r => r.length))
    const out: number[] = []
    for (let c = 0; c < width; c++) {
        let filled = 0
        let numeric = 0
        for (let r = 1; r < rows.length; r++) {
            const v = (rows[r][c] ?? "").trim()
            if (v === "") continue
            filled++
            if (isNumeric(v)) numeric++
        }
        if (filled > 0 && numeric / filled >= 0.8) out.push(c)
    }
    return out
}

function hasHeaderRow(rows: string[][]): boolean {
    if (rows.length < 2) return false
    if (!rows[0].every(v => v.trim() === "" || !isNumeric(v))) return false
    return numericColumns(rows).length > 0
}

/** The most common field count over the records, and how many have it. */
function modalWidth(rows: string[][]): { width: number; count: number } {
    const counts = new Map<number, number>()
    for (const r of rows) counts.set(r.length, (counts.get(r.length) ?? 0) + 1)
    let width = 0
    let count = 0
    for (const [w, c] of counts) if (c > count || (c === count && w > width)) { width = w; count = c }
    return { width, count }
}

/** The prose guard: reads as sentences, not cells. */
function looksLikeProse(rows: string[][]): boolean {
    const fields = rows.flat().map(f => f.trim()).filter(f => f !== "")
    if (fields.length === 0) return true
    const lengths = fields.map(f => f.length).sort((a, b) => a - b)
    if (lengths[Math.floor(lengths.length / 2)] > 40) return true
    const wordy = fields.filter(f => f.split(/\s+/).length >= 6).length
    if (wordy > fields.length / 2) return true
    const sentenceEnds = rows.filter(r => /[.!?]$/.test(r.join("").trim())).length
    return sentenceEnds > rows.length / 2
}

function intent(source: SheetSource, text: string, delimiter: SheetDelimiter, rows: string[][], confidence: number, html?: string): SpreadsheetIntent {
    const sample = rows.slice(0, SAMPLE_ROWS)
    return {
        kind: "spreadsheet", confidence, source, text, delimiter,
        hasHeader: hasHeaderRow(sample), sample,
        ...(html ? { html } : {}),
    }
}

/** The TSV flavour (Excel; Numbers writes HTML and RTF, no TSV): exact
 *  values, always a table when it holds at least one row of two fields. */
export function tableFromTsvFlavor(tsv: string, html: string): SpreadsheetIntent | null {
    if (!tsv.trim()) return null
    const rows = parseDelimited(sampleOf(tsv), "\t", SAMPLE_ROWS)
    if (!rows.some(r => r.length >= 2)) return null
    return intent("tsv", tsv, "\t", rows, 1, html || undefined)
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " }

function cellText(html: string): string {
    return html
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]*>/g, "")
        .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
            if (e[0] === "#") {
                const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
                return Number.isFinite(code) ? String.fromCodePoint(code) : m
            }
            return ENTITIES[e.toLowerCase()] ?? m
        })
        .replace(/\s+/g, " ")
        .trim()
}

/** The rows of the first <table> in html (all of them: the text the node
 *  parses is built from these). */
export function htmlTableRows(html: string): string[][] {
    const start = html.search(/<table[\s>]/i)
    if (start < 0) return []
    const end = html.indexOf("</table", start)
    const table = html.slice(start, end < 0 ? html.length : end)
    const rows: string[][] = []
    for (const tr of table.split(/<tr[\s>]/i).slice(1)) {
        const cells: string[] = []
        const re = /<t([dh])\b[^>]*>([\s\S]*?)(?=<t[dh]\b|<\/tr|$)/gi
        let m: RegExpExecArray | null
        while ((m = re.exec(tr))) cells.push(cellText(m[2].replace(/<\/t[dh]>[\s\S]*$/i, "")))
        if (cells.length > 0) rows.push(cells)
    }
    return rows
}

/** An HTML table (a Sheets copy with no TSV flavour): at least two cells. */
export function tableFromHtmlFlavor(html: string, plainText: string): SpreadsheetIntent | null {
    if (!/<table[\s>]/i.test(html)) return null
    const rows = htmlTableRows(html)
    if (rows.flat().length < 2) return null
    // The node parses text: the plain flavour when it is the same table as
    // tab-separated values, else the rows written out as TSV.
    const text = plainText.includes("\t")
        ? plainText
        : rows.map(r => r.map(c => /[\t\n"]/.test(c) ? `"${c.replace(/"/g, "\"\"")}"` : c).join("\t")).join("\n")
    return intent("html-table", text, "\t", rows, 0.95, html)
}

function markdownTable(sample: string, text: string): SpreadsheetIntent | null {
    const lines = sample.split(/\r?\n/)
    for (let i = 0; i + 1 < lines.length; i++) {
        if (!lines[i].includes("|")) continue
        if (!/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1])) continue
        const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(c => c.trim())
        const rows = [cells(lines[i]), ...lines.slice(i + 2).filter(l => l.includes("|")).map(cells)]
        if (rows[0].length < 2) return null
        return intent("markdown", text, "|", rows, 0.9)
    }
    return null
}

function jsonTable(text: string): SpreadsheetIntent | null {
    const trimmed = text.trim()
    if (trimmed[0] !== "[" || trimmed.length > JSON_MAX_BYTES) return null
    let value: unknown
    try { value = JSON.parse(trimmed) } catch { return null }
    if (!Array.isArray(value) || value.length < 2) return null
    const scalar = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v)
    // null, and a key an object lacks, are empty cells.
    const asCell = (v: unknown) => v === null || v === undefined ? "" : String(v)
    if (value.every(r => Array.isArray(r) && r.every(scalar))) {
        const rows = (value as unknown[][]).map(r => r.map(asCell))
        if (!rows.some(r => r.length >= 2)) return null
        return intent("json", text, ",", rows, 0.9)
    }
    if (value.every(r => r !== null && typeof r === "object" && !Array.isArray(r) && Object.values(r).every(scalar))) {
        const keys: string[] = []
        for (const r of value as Record<string, unknown>[]) for (const k of Object.keys(r)) if (!keys.includes(k)) keys.push(k)
        if (keys.length < 2) return null
        const rows = [keys, ...(value as Record<string, unknown>[]).map(r => keys.map(k => asCell(r[k])))]
        return intent("json", text, ",", rows, 0.9)
    }
    return null
}

/** Decimal commas in the numbers ("3,5"), which a semicolon CSV implies. */
function usesDecimalCommas(sample: string): boolean {
    return /(^|[;\s])-?\d+,\d+([;\s]|$)/m.test(sample)
}

function delimitedCandidate(sample: string, delimiter: SheetDelimiter): { rows: string[][]; confidence: number } | null {
    const rows = parseDelimited(sample, delimiter)
    if (rows.length < 2) return null
    const { width, count } = modalWidth(rows)
    if (width < 2 || count < 2) return null
    // A ragged last line is allowed (a copy cut short).
    const considered = rows[rows.length - 1].length === width ? rows.length : rows.length - 1
    if (count / considered < 0.9) return null
    if (looksLikeProse(rows)) return null
    const hasNumbers = numericColumns(rows).length > 0
    if (!hasNumbers && count < 3) return null
    return { rows, confidence: hasNumbers ? 0.85 : 0.7 }
}

/** Plain text as a table: JSON, a Markdown table, then tab, comma,
 *  semicolon and pipe separated values. */
export function tableFromText(text: string): SpreadsheetIntent | null {
    if (!text.trim()) return null
    const sample = sampleOf(text)
    const json = jsonTable(text)
    if (json) return json
    const md = markdownTable(sample, text)
    if (md) return md
    // Tab: one tab between two non-blank characters is enough (one copied
    // row is a table); leading tabs alone are code indentation. No prose
    // guard: a tab is never punctuation.
    if (/[^\s]\t+[^\s]/.test(sample)) {
        const rows = parseDelimited(sample, "\t")
        if (rows.some(r => r.filter(f => f.trim() !== "").length >= 2)) return intent("csv-text", text, "\t", rows, 0.9)
    }
    const comma = delimitedCandidate(sample, ",")
    const semicolon = delimitedCandidate(sample, ";")
    if (comma && semicolon && usesDecimalCommas(sample)) return intent("csv-text", text, ";", semicolon.rows, semicolon.confidence)
    if (comma) return intent("csv-text", text, ",", comma.rows, comma.confidence)
    if (semicolon) return intent("csv-text", text, ";", semicolon.rows, semicolon.confidence)
    const pipe = delimitedCandidate(sample, "|")
    if (pipe) return intent("csv-text", text, "|", pipe.rows, pipe.confidence)
    return null
}
