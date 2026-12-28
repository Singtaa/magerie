// Copy, cut and paste for a workbook's selection (#1088 phase 2), Sheets /
// Excel style.
//
// Copy puts the selection in the sheet clipboard (native, one per app) and
// its values on the OS clipboard as text, an HTML table and tab-separated
// values in one change, so Excel, Google Sheets and Numbers paste a table.
// A paste prefers the sheet clipboard while the OS clipboard still holds
// what it copied (formulas, styles and links come along); anything else is a
// table from another app, imported as typed values at the active cell (the
// caller picks the clipboard's best flavour). Each paste is one engine step:
// the caller records the undo action.

import { importTableAt } from "./tableText"
import type { SheetPaste } from "./types"

/** Copies (cut: cuts) the selection; false when nothing was copied. */
export function copySelection(sheetId: string, cut: boolean): boolean {
    const copied = magerie.sheet?.copy(sheetId, cut)
    if (!copied) return false
    return magerie.copyToClipboardFlavors({ text: copied.tsv, html: copied.html, tsv: copied.tsv })
}

/** Pastes the sheet clipboard while the OS clipboard still holds its text:
 *  the engine undo steps made (1 or more, undone together), 0 the clipboard
 *  holds something else, -1 an error. */
export function pasteOwnCopy(sheetId: string): number {
    const text = magerie.getClipboardText()
    return text ? magerie.sheet?.pasteCopy(sheetId, text) ?? -1 : 0
}

/** Imports a table at the active cell as typed values, with its look and
 *  column widths when it came from an app's HTML table. The engine undo
 *  steps it made, to undo together; 0 when nothing changed. */
export function pasteTableAtSelection(sheetId: string, paste: Pick<SheetPaste, "text" | "delimiter" | "source" | "html">): number {
    const view = magerie.sheet?.view(sheetId)
    if (!view) return 0
    const done = importTableAt(sheetId, view.sheet, view.row, view.column, paste)
    return done.rows > 0 ? done.steps : 0
}
