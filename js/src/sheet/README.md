# sheet/

The Spreadsheet node's data side (#1088). The workbook is native: IronCalc in
`src/core/sheet/`, reached as `magerie.sheet` (`magerie-sheet.d.ts`) by a
workbook id. This folder keeps one workbook per Spreadsheet node and reads it
as a table for the node's Table output; it has no UI (the grid, paste and undo
steps are `spreadsheet/`).

## Contents

| File | What |
|---|---|
| `sheetDirectory.ts` | One workbook per Spreadsheet node, by node id: made on first use, kept while the document is open (a remount or an undone delete finds it again), all released when the document goes (`releaseAllSheets`). An opened document parks each saved workbook's bytes (`parkSheetBytes`, from `app/sheetPersistence.ts`) and the node's first use loads them; bytes that do not load are marked (`hasUnloadable`) so a save keeps them. | `onSheetChange` tells the app when a node's workbook changed, so its Table output runs again (`app/sheetOutputs.ts`), and the node, so its formula bar shows an undo or an agent's edit; `noteSheetChanged` is how an edit says so. |
| `sheetTable.ts` | `sheetTable(nodeId)`: every sheet of the node's workbook as typed cells (`TableSheet`, `pipeline/types.ts`), read natively in one call (`magerie.sheet.tables`). At most `TABLE_MAX_ROWS` by `TABLE_MAX_COLUMNS` of each sheet. |

## Dependencies

The native `magerie.sheet` binding, and `pipeline` for the table's types.

## Usage

```ts
import { onSheetChange, sheetTable } from "../sheet"

const sheets = sheetTable(node.id)   // [{ name: "Sheet1", rows: [["Region", "Sales"], ["North", 12]] }]
const stop = onSheetChange(nodeId => { /* its cells changed */ })
```
