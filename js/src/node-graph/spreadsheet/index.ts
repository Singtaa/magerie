// node-graph's spreadsheet domain (#1088): the Spreadsheet node's body. The
// grid and the workbooks are the spreadsheet module's (js/src/spreadsheet);
// the rest of node-graph reaches this folder through this file only.

import { registerNodeBody } from "../nodeBodyRegistry"
import { SpreadsheetBody } from "./SpreadsheetNode"

export function registerSpreadsheetNodeBody(): void {
    registerNodeBody("spreadsheet", SpreadsheetBody)
}
