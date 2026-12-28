// The sheet tool's types (sheetTool.ts), beside types.ts, which is at its
// size cap.

/** One op of the sheet tool (sheetTool.ts), checked as it runs. */
export interface SheetOp {
    op: "write" | "style" | "width" | "freeze" | "clear"
    sheet?: number
    at?: string
    rows?: Array<Array<string | number | boolean | null>>
    range?: string
    bold?: boolean
    italic?: boolean
    color?: string
    fill?: string
    align?: "left" | "center" | "right"
    format?: string
    columns?: string
    size?: number
    rowCount?: number
    columnCount?: number
}

/** What the sheet tool answers: every sheet as CSV after the call. */
export type SheetEditResult =
    | { success: true; opsApplied: number; sheets: Array<{ name: string; csv: string }> }
    | { success: false; error: string; failedOp?: number }
