// The grid's Cmd+V (#1088 phase 2): the sheet's own copy while the clipboard
// still holds it, else the clipboard's best table flavour (the paste
// classifier's readers: the TSV flavour, an HTML table, delimited text),
// else its text into the active cell.

import { tableFromTsvFlavor, tableFromHtmlFlavor, tableFromText } from "../../paste"
import { pasteOwnCopy, pasteTableAtSelection } from "../../spreadsheet"

/** The engine undo steps the paste made (an app's table may add its column
 *  widths), undone together; 0 when nothing changed. */
export function pasteIntoSheet(sheetId: string): number {
    const own = pasteOwnCopy(sheetId)
    if (own !== 0) return Math.max(0, own)
    const text = magerie.getClipboardText()
    const flavors = magerie.getClipboardFlavors()
    const table = (flavors.tsv ? tableFromTsvFlavor(flavors.tsv, flavors.html) : null)
        ?? (flavors.html ? tableFromHtmlFlavor(flavors.html, text) : null)
        // One cell copied from Excel, Sheets or Numbers is still a table to a
        // sheet (its look comes along, a run of bold text included, #1088);
        // only the board wants two cells before it makes a sheet.
        ?? (flavors.html && /<table[\s>]/i.test(flavors.html) ? { text, delimiter: "\t", source: "html-table" as const, html: flavors.html } : null)
        ?? tableFromText(text)
    return pasteTableAtSelection(sheetId, table ?? { text, delimiter: "\t" })
}
