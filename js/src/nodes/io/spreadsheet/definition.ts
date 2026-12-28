// A spreadsheet on the board (#1088): cells, formulas and the Sheets / Excel
// keys, in a native workbook (IronCalc, magerie.sheet). The workbook is not a
// param: it lives natively by node (sheet/sheetDirectory.ts) and is
// saved as an asset. Its cells go out as a table (sheet/sheetTable.ts); an
// edit changes no param, so the app refreshes the output
// (app/sheetOutputs.ts).

import type { NodeDefinition } from "../../types"
import type { ExecutionContext, PortOutput } from "../../../pipeline"
import type { SpreadsheetNodeParams } from "../../../node-types"
import { sheetTable } from "../../../sheet"

export const spreadsheetNode: NodeDefinition<"spreadsheet"> = {
    type: "spreadsheet",
    displayName: "Spreadsheet",
    searchAliases: ["sheet", "table", "cells", "grid", "excel", "csv", "formula", "data"],
    description: "Cells and formulas, as in Sheets and Excel.",
    category: "INPUT",
    width: 520,
    height: 300,
    minWidth: 200,
    minHeight: 120,
    capabilities: {
        sizing: { kind: "floor" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        userSized: true,
    },
    ownState: true,

    ports: {
        inputs: [],
        outputs: [{ id: "out-table", name: "Table", type: "table" }],
    },

    // Fully custom body (node-graph/spreadsheet/SpreadsheetNode.tsx).
    parameters: {},

    getDefaultParams(): SpreadsheetNodeParams {
        return { fontSize: 13 }
    },

    async execute(_params: SpreadsheetNodeParams, context: ExecutionContext): Promise<PortOutput[]> {
        const sheets = sheetTable(context.nodeId)
        return [{ portId: "out-table", output: sheets ? { type: "table", sheets } : { type: "empty" } }]
    },
}
