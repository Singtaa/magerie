// Spreadsheet workbooks (#1088): IronCalc in the native SheetRegistry
// (src/core/sheet/), by id. Sheets are 0-based; rows and columns are 1-based
// (A1 is row 1, column 1). A failed call returns null / false and leaves its
// reason for `lastError()`. The id's owner releases it.

/** The selected sheet's view. The workbook keeps it, so navigation, scrolling
 *  to keep the selection visible, and saving it happen natively. */
export interface SheetView {
  sheet: number
  /** The active cell (the selection's anchor). */
  row: number
  column: number
  /** First row, first column, last row, last column. */
  range: [number, number, number, number]
  /** The first row and column past the frozen panes on screen. */
  topRow: number
  leftColumn: number
  frozenRows: number
  frozenColumns: number
  /** Points scrolled into topRow and leftColumn (smooth scrolling): 0 up
   *  to the track's size. A scroll the engine makes itself (navigation,
   *  scrollTo) lands on whole tracks. */
  offsetY: number
  offsetX: number
}

declare module "./magerie" {
  interface MagerieGlobal {
    sheet?: {
      /** A new workbook with one empty sheet: its id, or null. */
      create(): string | null
      /** A workbook from `toBytes` output, recalculated: its id, or null.
       *  Its undo history starts empty. */
      fromBytes(bytes: ArrayBuffer | Uint8Array): string | null
      /** Frees a workbook. False for an unknown id. */
      release(id: string): boolean
      /** How many workbooks are live. */
      count(): number
      /** A cell as a user typed it (a number, text or "=formula"), then a
       *  recalculation. One undo step in the workbook. */
      setInput(id: string, sheet: number, row: number, column: number, text: string): boolean
      /** The cell's value as displayed, or null. */
      formattedValue(id: string, sheet: number, row: number, column: number): string | null
      /** What was typed in the cell (a formula keeps its "="), or null. */
      content(id: string, sheet: number, row: number, column: number): string | null
      /** The text the cell editor shows: a text cell's rich text as markdown
       *  (**bold**, *italic*, ~~strike~~, <u>underline</u>, `code`,
       *  [text](url), "- " bullets), a formula or any other value as typed;
       *  null for an unknown id. */
      editText(id: string, sheet: number, row: number, column: number): string | null
      /** A cell from the editor's text: its marks become the cell's rich
       *  text, what markdown cannot say (a colour) carries through, and a
       *  number, date or formula takes none. One undo step. */
      setEditText(id: string, sheet: number, row: number, column: number, text: string): boolean
      /** True if a change was undone. */
      undo(id: string): boolean
      /** True if a change was redone. */
      redo(id: string): boolean
      /** Adds a sheet at the end. */
      newSheet(id: string): boolean
      /** The sheet count, or -1 for an unknown id. */
      sheetCount(id: string): number
      /** The selected sheet's view, or null for an unknown id. */
      view(id: string): SheetView | null
      /** Selects one cell. */
      selectCell(id: string, row: number, column: number): boolean
      /** Extends the selection from the active cell to this one (a drag, a Shift-click). */
      selectTo(id: string, row: number, column: number): boolean
      /** Selects a range with (row, column) as the active cell. */
      selectRange(id: string, row: number, column: number, lastRow: number, lastColumn: number): boolean
      /** Adds a range to the selection as its active one (Cmd/Ctrl+click or
       *  drag; selectTo then grows it). Any other selection, an insert or
       *  delete, a paste, undo or redo leaves one range. */
      addRange(id: string, row: number, column: number, lastRow: number, lastColumn: number): boolean
      /** The selected ranges [row, column, lastRow, lastColumn] in the order
       *  added, the active one (the view's range) last. */
      ranges(id: string): [number, number, number, number][]
      /** Scrolls so this row and column are the first past the frozen panes. */
      scrollTo(id: string, topRow: number, leftColumn: number): boolean
      /** Scrolls by points (positive: down, right), part rows and columns
       *  included, never past the first row or column; false if it did not
       *  move. */
      scrollBy(id: string, dx: number, dy: number): boolean
      /** A navigation key as Sheets and Excel move: "ArrowLeft", "ArrowRight",
       *  "ArrowUp", "ArrowDown", "PageUp", "PageDown". `extend` grows the
       *  selection (Shift); `toEdge` jumps to the edge of the data (the
       *  command key). False for any other key. */
      navigate(id: string, key: string, extend: boolean, toEdge: boolean): boolean
      /** Freezes the first rows and columns of a sheet. Two undo steps (the
       *  rows, then the columns): undo them together. */
      setFrozen(id: string, sheet: number, rows: number, columns: number): boolean
      /** Bold on or off over a range. One undo step. */
      setRangeBold(id: string, sheet: number, row: number, column: number, lastRow: number, lastColumn: number, bold: boolean): boolean
      /** Fills from a range down to row `to` or right to column `to`: a series
       *  continues (1, 2 -> 3, 4), anything else copies, formulas shifted.
       *  One undo step. */
      fill(id: string, sheet: number, row: number, column: number, lastRow: number, lastColumn: number, direction: "down" | "right", to: number): boolean
      /** One style property on a range, as IronCalc names it ("font.b",
       *  "font.i", "font.u", "font.color", "fill.color", "num_fmt",
       *  "alignment.horizontal", ...) with its value as text ("true",
       *  "#ff0000", "0.00%"). Whole rows and columns style the row or column.
       *  One undo step; false on a bad path or value (lastError says). */
      setRangeStyle(id: string, sheet: number, row: number, column: number, lastRow: number, lastColumn: number, path: string, value: string): boolean
      /** The cell's look: its font flags, text colour and fill ("#RRGGBB",
       *  null for the grid's own), alignment as drawn ("general" resolved by
       *  the value: numbers right) and wrap, or null. */
      cellStyle(id: string, sheet: number, row: number, column: number): {
          bold: boolean; italic: boolean; underline: boolean; strike: boolean; color: string | null; fill: string | null
          align: "left" | "center" | "right"; valign: "top" | "center" | "bottom"; wrap: boolean
      } | null
      /** The cell's rich text (#1088): each run's text and the settings it
       *  gives over the cell's look (unset ones are the cell's), or null when
       *  the cell has none (or shows other text than its runs were made for). */
      cellRuns(id: string, sheet: number, row: number, column: number): Array<{
          text: string; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; color?: string
          /** A code span; a link (its address: cellLinks). */
          code?: boolean; link?: boolean
      }> | null
      /** The links in the cell's text, in order: each its text and the
       *  address it opens (a web or mail address; others are left out). */
      cellLinks(id: string, sheet: number, row: number, column: number): Array<{ text: string; url: string }>
      /** The cell's number format code ("general", "0.00%", ...), or null. */
      numberFormat(id: string, sheet: number, row: number, column: number): string | null
      /** A sheet's used range from A1 as CSV (comma, quoted as needed), each
       *  cell as shown: formulas give their values. "" for an empty sheet. */
      sheetCsv(id: string, sheet: number): string | null
      /** Every sheet's cells from A1 as JSON, `[{ name, rows }]`, for a table
       *  wire (js/src/sheet `sheetTable`). A cell is its real value, null when
       *  empty, or `{ value, text }` for a number with a number format. Empty
       *  edges, and anything past the limits, are left out. */
      tables(id: string, maxRows: number, maxColumns: number): string | null
      /** The sheets' names, in order (empty for an unknown id). */
      sheetNames(id: string): string[]
      /** Shows a sheet: the grid draws the selected one. Not an undo step. */
      selectSheet(id: string, sheet: number): boolean
      /** Renames a sheet; formulas naming it follow. One undo step; false on an
       *  empty, duplicate or invalid name (lastError says which). */
      renameSheet(id: string, sheet: number, name: string): boolean
      /** Deletes a sheet; the last one cannot go. One undo step. */
      deleteSheet(id: string, sheet: number): boolean
      /** Column widths or row heights for start..end, in points. One undo step. */
      resize(id: string, sheet: number, axis: "column" | "row", start: number, end: number, size: number): boolean
      /** A column's width or a row's height in points as the grid draws it
       *  (0 when hidden), or -1. */
      trackSize(id: string, sheet: number, axis: "column" | "row", index: number): number
      /** Inserts count (at most 1000) empty columns or rows before `at`. One
       *  undo step. The count inserted, or -1. */
      insert(id: string, sheet: number, axis: "column" | "row", at: number, count: number): number
      /** Deletes count columns or rows from `at`, clamped to the sheet's data.
       *  One undo step. The count deleted (0: nothing there, no step), or -1. */
      delete(id: string, sheet: number, axis: "column" | "row", at: number, count: number): number
      /** Copies (cut: cuts) the selection into the sheet clipboard, one per
       *  app: a paste into any workbook keeps formulas, styles and links. The
       *  values come back for the OS clipboard as TSV and an HTML table; null
       *  on error. A cut empties its source when pasted. */
      copy(id: string, cut: boolean): { tsv: string; html: string } | null
      /** Pastes the sheet clipboard at the selection while the OS clipboard
       *  still holds its TSV (`clipboardText`), merged cells included. The
       *  engine undo steps made (1, or more when it settles merged cells;
       *  undo them together), 0 the clipboard holds something else (paste
       *  its flavours), -1 error. */
      pasteCopy(id: string, clipboardText: string): number
      /** Delimited text (a paste, a CSV file) into a sheet from (row, column),
       *  as typed values; RFC 4180 quoting. One undo step. `markdown` (a
       *  paste): text fields' marks become rich text; a file's text stays as
       *  written. The rows imported, or -1. */
      importDelimited(id: string, sheet: number, row: number, column: number, text: string, delimiter: "\t" | "," | ";" | "|", markdown?: boolean): number
      /** Another app's HTML table (Excel, Sheets, Numbers, a browser) into a
       *  sheet from (row, column): values typed as input, with the bold,
       *  italic, underline, strikethrough, text and fill colours, number
       *  formats, alignment and wrap its markup gives; then its column widths
       *  on columns still at the default width and its row heights on default
       *  rows they make taller. `steps` is the engine undo steps it made
       *  (the paste, then one per run of sizes), undone together. Null when
       *  the HTML holds no table. */
      importHtml(id: string, sheet: number, row: number, column: number, html: string): { rows: number; steps: number } | null
      /** Clears the values in a range, keeping its formatting (Delete). One
       *  undo step; false, and no step, when the range holds nothing (or on
       *  an error: lastError says). A whole column or the whole sheet is cheap. */
      clearRange(id: string, sheet: number, row: number, column: number, lastRow: number, lastColumn: number): boolean
      /** Merges a range into one cell at its top-left (Excel's Merge Cells):
       *  the first value in reading order stays there, the others are
       *  cleared. The engine undo steps made (undo them together), or -1
       *  (one cell, a merged cell in the way). */
      merge(id: string, sheet: number, row: number, column: number, lastRow: number, lastColumn: number): number
      /** Unmerges the merged cells a range touches; one undo step. False
       *  with none there. */
      unmerge(id: string, sheet: number, row: number, column: number, lastRow: number, lastColumn: number): boolean
      /** The sheet's merged cells: [row, column, lastRow, lastColumn]. */
      merges(id: string, sheet: number): [number, number, number, number][]
      /** A number that changes with every edit to cells, styles or sheets
       *  (not the selection or scroll); -1 for an unknown id. */
      revision(id: string): number
      /** The workbook in IronCalc's own format, or null. */
      toBytes(id: string): ArrayBuffer | null
      /** A workbook from an .xlsx file (at most 50 MB), read natively and
       *  recalculated: its id, or null (lastError says why). Charts, pivot
       *  tables, images and macros are left out. */
      fromXlsxFile(path: string): string | null
      /** Writes the workbook as .xlsx, replacing a file there; false on
       *  failure (lastError says why). */
      toXlsxFile(id: string, path: string): boolean
      /** Why the last failed call failed ("" if it did not). */
      lastError(): string
    }
  }
}

export {}
