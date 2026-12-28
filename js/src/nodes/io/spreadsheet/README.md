# nodes/io/spreadsheet/

The Spreadsheet node's definition (#1088): a resizable grid of cells and
formulas. Its cells go out of `out-table` as a `table` (every sheet, typed
values); the Chart node is the one node that takes a table today. The body is
`node-graph/spreadsheet/SpreadsheetNode.tsx` and the grid
`spreadsheet/SpreadsheetGrid.tsx`.

The workbook is not a param. It lives in the native engine (IronCalc,
`magerie.sheet`), one per node, kept by `js/src/sheet/`, so
an edit never rewrites the document's params; the app runs the node again
when its workbook changes (`app/sheetOutputs.ts`). Params hold only the cell text
size.

## Files

| File | What |
|---|---|
| `definition.ts` | Type, sizing (`floor`, user-sized like Image), default params, the Table output. |
| `index.ts` | Entry. |
