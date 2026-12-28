// A pasted table into a new Spreadsheet node's workbook (#1088). The board's
// paste classifier (js/src/paste, the Spreadsheet rule) finds the table and
// the board adds the node; this fills its workbook natively, so the text
// never rides in params or undo. The node's mount finds the workbook made
// here (sheetDirectory), so it can run before the node renders.

import { noteSheetChanged, sheetForNode } from "../sheet"
import { importTableAt } from "./tableText"
import type { SheetPaste } from "./types"

/** Imports the paste from A1 (an app's HTML table with its look); a header
 *  row goes frozen, and bold unless the copy brought its own look. A text
 *  cell's markdown becomes rich text unless `literal` (a file from disk).
 *  False when the workbook could not be made or the table did not import. */
export function seedSpreadsheetFromPaste(nodeId: string, paste: SheetPaste, literal = false): boolean {
    const sheet = magerie.sheet
    const id = sheetForNode(nodeId)
    if (!sheet || id === null) return false
    const { rows, styled } = importTableAt(id, 0, 1, 1, paste, literal)
    if (rows < 0) return false
    if (paste.hasHeader && rows > 1) {
        const columns = Math.max(1, paste.sample?.[0]?.length ?? 1)
        if (!styled) sheet.setRangeBold(id, 0, 1, 1, 1, columns, true)
        sheet.setFrozen(id, 0, 1, 0)
    }
    sheet.selectCell(id, 1, 1)
    noteSheetChanged(nodeId)
    return true
}
