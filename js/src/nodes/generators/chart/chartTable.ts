// A table wire read as a chart: which cells, and what is a name, a series and
// a value among them. No drawing here.

import type { TableCell, TableSheet } from "../../../pipeline"
import type { ChartTable, ChartValue } from "./types"

type Cells = TableCell[][]

const AREA = /^(?:(?:'((?:[^']|'')+)'|([^'!]+))!)?\$?([a-z]{1,3})?\$?(\d{1,7})?(?::\$?([a-z]{1,3})?\$?(\d{1,7})?)?$/i

function columnIndex(letters: string): number {
    let n = 0
    for (const ch of letters.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64
    return n - 1
}

/** Commas between areas, not the ones inside a quoted sheet name. */
function splitAreas(range: string): string[] {
    const areas: string[] = []
    let quoted = false
    let from = 0
    for (let i = 0; i < range.length; i++) {
        if (range[i] === "'") quoted = !quoted
        else if (range[i] === "," && !quoted) { areas.push(range.slice(from, i)); from = i + 1 }
    }
    areas.push(range.slice(from))
    return areas.map(a => a.trim()).filter(a => a.length > 0)
}

const sheetNamed = (sheets: readonly TableSheet[], name: string) =>
    sheets.find(s => s.name.toLowerCase() === name.trim().toLowerCase())

/** The cells a range names, areas side by side; "" is the first sheet whole.
 *  An area without a sheet name is on the one the area before it named. */
export function cellsInRange(sheets: readonly TableSheet[], range: string): { cells: Cells } | { error: string } {
    const first = sheets[0]
    if (!first) return { cells: [] }
    const areas = splitAreas(range)
    if (areas.length === 0) return { cells: first.rows }
    let sheet = first
    const cells: Cells = []
    let width = 0
    for (const area of areas) {
        const whole = sheetNamed(sheets, area.replace(/!$/, "").replace(/^'(.*)'$/, "$1").replace(/''/g, "'"))
        const m = whole ? null : AREA.exec(area)
        if (!whole && (!m || (!m[3] && !m[4]))) return { error: `Range "${area}" is not cells like A1:C5` }
        const name = m ? (m[1]?.replace(/''/g, "'") ?? m[2]) : undefined
        if (whole) sheet = whole
        else if (name !== undefined) {
            const named = sheetNamed(sheets, name)
            if (!named) return { error: `Range names a sheet "${name.trim()}" that is not in the Spreadsheet` }
            sheet = named
        }
        const single = !m || !area.includes(":")
        const c0 = m?.[3] ? columnIndex(m[3]) : 0
        const r0 = m?.[4] ? Number(m[4]) - 1 : 0
        const lastColumn = sheet.rows.reduce((n, r) => Math.max(n, r.length), 0) - 1
        const c1 = whole ? lastColumn : single ? c0 : m![5] ? columnIndex(m![5]) : lastColumn
        const r1 = whole ? sheet.rows.length - 1 : single ? r0 : m![6] ? Number(m![6]) - 1 : sheet.rows.length - 1
        if (r0 < 0 || r1 < 0) return { error: `Range "${area}" is not cells like A1:C5` }
        const [left, right] = [Math.min(c0, c1), Math.min(Math.max(c0, c1), Math.max(lastColumn, c0, 0))]
        const [top, bottom] = [Math.min(r0, r1), Math.min(Math.max(r0, r1), Math.max(sheet.rows.length - 1, 0))]
        for (let r = top; r <= bottom; r++) {
            const row = cells[r - top] ??= []
            while (row.length < width) row.push(null)
            for (let c = left; c <= right; c++) row.push(sheet.rows[r]?.[c] ?? null)
        }
        width += right - left + 1
    }
    return { cells }
}

function valueOf(cell: TableCell | undefined): ChartValue | null {
    if (typeof cell === "number") return { value: cell }
    return cell !== null && typeof cell === "object" ? { value: cell.value, text: cell.text } : null
}

function nameOf(cell: TableCell | undefined): string {
    if (cell === null || cell === undefined) return ""
    if (typeof cell === "object") return cell.text
    return typeof cell === "boolean" ? (cell ? "TRUE" : "FALSE") : String(cell).trim()
}

const isEmpty = (cell: TableCell | undefined) => cell === null || cell === undefined || cell === ""
const isYear = (cell: TableCell | undefined) => typeof cell === "number" && Number.isInteger(cell) && cell >= 1900 && cell <= 2100

/** Whether the first row names the series. Text over the numbers does, and so
 *  do an empty corner and a row of years; numbers under a name do not. */
function hasHeader(rows: Cells): boolean {
    if (rows.length < 2) return false
    const over = rows[0].slice(1).filter(c => !isEmpty(c))
    if (rows[0].length <= 1 && rows.every(r => r.length <= 1)) return valueOf(rows[0][0]) === null
    if (over.every(c => valueOf(c) === null)) return true
    return isEmpty(rows[0][0]) || over.every(c => isYear(c) || valueOf(c) === null)
}

/** Reads a block of cells as a chart: the first column is the names, the first
 *  row the series. Empty rows and columns are skipped, a line of text over
 *  the table too, and a column with no number in it. */
export function chartTable(cells: Cells): ChartTable {
    const filled = cells.filter(r => r.some(c => !isEmpty(c)))
    const width = filled.reduce((n, r) => Math.max(n, r.length), 0)
    const columns = Array.from({ length: width }, (_, c) => c).filter(c => filled.some(r => !isEmpty(r[c])))
    let rows: Cells = filled.map(r => columns.map(c => r[c] ?? null))
    if (columns.length > 1) {
        const start = rows.findIndex(r => r.slice(1).some(c => !isEmpty(c)))
        rows = rows.slice(Math.max(0, start))
    }
    const header = hasHeader(rows) ? rows[0] : null
    let body = header ? rows.slice(1) : rows
    const valueColumns = (columns.length === 1 ? [0] : columns.map((_, i) => i).slice(1))
        .filter(c => body.some(r => valueOf(r[c]) !== null))
    const counts = (r: TableCell[]) => valueColumns.some(c => valueOf(r[c]) !== null)
    // Text under or over the numbers (a note, a source) is not a row of them;
    // a gap between them is.
    const top = body.findIndex(counts)
    let bottom = body.length - 1
    while (bottom >= 0 && !counts(body[bottom])) bottom--
    body = top < 0 ? [] : body.slice(top, bottom + 1)
    return {
        names: body.map((r, i) => columns.length === 1 ? String(i + 1) : nameOf(r[0])),
        series: valueColumns.map(c => ({ name: header ? nameOf(header[c]) : "", values: body.map(r => valueOf(r[c])) })),
    }
}
