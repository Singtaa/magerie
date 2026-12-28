# spreadsheet/

The Spreadsheet node's UI (#1088, plan in the proposal on that issue). The
workbook is native: IronCalc in `src/core/sheet/`, reached as `magerie.sheet`
(`magerie-sheet.d.ts`) by a workbook id. Which workbook a node has is
`js/src/sheet/`; this folder holds only the chrome and re-exports its calls.

## Contents

| File | What |
|---|---|
| `SpreadsheetGrid.tsx` | The grid in theme colours: `<magerie-spreadsheet>`, the native `SpreadsheetElement` (`src/core/elements/`). It paints the visible range from the live workbook; the selection, scroll and frozen panes are the workbook's view, so a `magerie.sheet` call repaints it with no React render. Its ref is the element (`hitAt`, `cellRect`, `getHeaderSize`). |
| `sheetHistory.ts` | `commitSheetChange(log, nodeId, label, change)`: runs `change` on the node's workbook and records what it did as one undo step in the document's log, and tells `noteSheetChanged` (the edit, its undo and its redo), so a wired Chart follows. The node's body and the agent's `sheet` tool edit through it |
| `sheetClipboard.ts` | The grid's copy and paste: `copySelection(sheetId, cut)` puts the selection in the native sheet clipboard (one per app: formulas, styles and links, pasted into any workbook) and its values on the OS clipboard as text, an HTML table and TSV in one change (Excel, Sheets and Numbers paste a table); `pasteOwnCopy` pastes the sheet clipboard while the OS clipboard still holds its text; `pasteTableAtSelection` imports another app's table as typed values at the active cell (node-graph's spreadsheet domain picks the flavour). |
| `tableFile.ts` | `importTableFile(nodeId, path)`: a dropped table file into a new node's workbook. An `.xlsx` is read natively into a workbook of its own (`magerie.sheet.fromXlsxFile`, sheets, formulas and styles; the node adopts it through `adoptWorkbook`); a `.csv` / `.tsv` is read here, its BOM dropped and delimiter chosen, and imported as typed values, its text as written (`seedSpreadsheetFromPaste` with `literal`). `TABLE_FILE_EXTENSIONS` is what the board's file drop routes here. |
| `tableText.ts` | `importTableAt(sheetId, sheet, row, column, paste, literal?)`: a pasted table into a workbook as one engine step. A copy from Excel, Sheets or Numbers with an HTML table imports from it natively, with its look (`magerie.sheet.importHtml`: bold, italic, underline, strikethrough, colours, number formats, alignment and wrap, then the source's column widths on columns still at the default and its row heights where they make a default row taller; it reports its engine steps so one undo reverts them together); else delimited sources pass through, and a Markdown table or JSON rows (arrays, or objects whose keys become the header) are read again from their whole text into TSV, since the classifier's rows are a sample. Delimited text cells' Markdown becomes rich text, unless `literal` (a file from disk keeps its asterisks). |
| `seedFromPaste.ts` | `seedSpreadsheetFromPaste(nodeId, paste, literal?)`: a pasted table into a new node's workbook (the board's paste classifier finds the table and adds the node). Natively imported from A1, one engine step; a header row goes bold and frozen. The text never rides in params or undo. |
| `types.ts` | Public props and `SheetPaste` (what the classifier's spreadsheet intent hands the seed). |

## Dependencies

`sheet` (a node's workbook), `theme` (colours), the native `magerie.sheet` binding and element.

## Usage

```tsx
import { SpreadsheetGrid } from "../spreadsheet"

const id = magerie.sheet!.create()!
<SpreadsheetGrid sheetId={id} style={{ width: 400, height: 240 }} />
// later: magerie.sheet!.release(id)
```
