// A Spreadsheet node's cells as a table wire carries them.

import type { TableSheet } from "../pipeline"
import { liveSheetForNode } from "./sheetDirectory"

/** What a wire carries of each sheet, so an edit in a huge sheet stays quick. */
const TABLE_MAX_ROWS = 1000
const TABLE_MAX_COLUMNS = 64

/** Every sheet of the node's workbook; null when it has none, or it did not
 *  read (magerie.sheet.lastError says why). */
export function sheetTable(nodeId: string): TableSheet[] | null {
    const id = liveSheetForNode(nodeId)
    const json = id === undefined ? null : magerie.sheet?.tables(id, TABLE_MAX_ROWS, TABLE_MAX_COLUMNS) ?? null
    return json === null ? null : JSON.parse(json) as TableSheet[]
}
