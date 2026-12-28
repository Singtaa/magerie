// A workbook selection's shape (#1088): the sheet's last row and column, and
// which whole rows or columns a selection covers. Sheets are Excel-sized.

export const LAST_ROW = 1048576
export const LAST_COLUMN = 16384

export type Axis = "column" | "row"

/** Whole columns (every row) or whole rows (every column) in a selection
 *  `[row, column, lastRow, lastColumn]`. */
export function wholeTracks(range: readonly number[]): Axis | null {
    const [r0, c0, r1, c1] = range
    if (r0 === 1 && r1 === LAST_ROW) return "column"
    if (c0 === 1 && c1 === LAST_COLUMN) return "row"
    return null
}

/** "A", "Z", "AA", ... for a 1-based column. */
export function columnLabel(column: number): string {
    let out = ""
    for (let c = column; c > 0; c = Math.floor((c - 1) / 26)) out = String.fromCharCode(65 + ((c - 1) % 26)) + out
    return out
}

export type SheetRange = [number, number, number, number]

/** The selection's ranges (more than one after Cmd/Ctrl+click), the active
 *  one last. */
export function selectedRanges(sheetId: string): SheetRange[] {
    return magerie.sheet?.ranges(sheetId) ?? []
}

/** Runs `change` on each selected range: the engine steps it made, one per
 *  range it changed, for commitSheetChange to undo together. */
export function onEachRange(sheetId: string, change: (range: SheetRange) => boolean): number {
    let steps = 0
    for (const range of selectedRanges(sheetId)) if (change(range)) steps++
    return steps
}

/** Ranges that all span the same rows, or all the same columns: a copy
 *  joins them into one table, as Excel's does. */
export function rangesJoin(ranges: readonly SheetRange[]): boolean {
    const [first] = ranges
    return ranges.length < 2 || ranges.every(r => r[0] === first[0] && r[2] === first[2]) || ranges.every(r => r[1] === first[1] && r[3] === first[3])
}

/** True when the cell lies in the selection. */
export function inRange(range: readonly number[], row: number, column: number): boolean {
    const [r0, c0, r1, c1] = range
    return row >= r0 && row <= r1 && column >= c0 && column <= c1
}
