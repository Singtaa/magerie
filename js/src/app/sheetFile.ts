// Save as CSV... and Save as XLSX... on a Spreadsheet node's menu (#1088
// phase 2). CSV is the sheet it shows, its used range from A1, each cell as
// shown (formulas give their values), as Excel and Sheets export a sheet;
// XLSX is the whole workbook, formulas and styles kept, written natively.

import type { ContextMenuItem, GraphNode } from "../node-graph"
import { peekSheetForNode } from "../spreadsheet"

/** Characters a file name cannot hold become hyphens; "sheet" for a blank
 *  label. */
function sheetFileName(node: GraphNode, ext: string): string {
    const stem = (node.label ?? "").trim().replace(/[\\/:*?"<>|]/g, "-")
    return `${stem || "sheet"}.${ext}`
}

function saveFailed(path: string, why: string): void {
    magerie.dialog.showAlert({ title: "Save Failed", message: `Could not save ${path}. ${why}`, buttons: ["OK"] })
}

/** The shown sheet as CSV, or null when the node has no workbook yet. */
function shownSheetCsv(nodeId: string): string | null {
    const id = peekSheetForNode(nodeId)
    const view = id !== undefined ? magerie.sheet?.view(id) : null
    return id !== undefined && view ? magerie.sheet!.sheetCsv(id, view.sheet) : null
}

function saveSheetCsv(node: GraphNode): void {
    const csv = shownSheetCsv(node.id)
    if (csv === null) return
    magerie.dialog.showSaveDialog({
        title: "Save as CSV",
        defaultName: sheetFileName(node, "csv"),
        filters: [{ name: "CSV", extensions: ["csv"] }],
    }, (path: string) => {
        if (!path) return
        const written = magerie.fs.writeFile(path, csv)
        if (!written.ok) saveFailed(path, written.error.message)
    })
}

function saveSheetXlsx(node: GraphNode): void {
    const id = peekSheetForNode(node.id)
    if (id === undefined) return
    magerie.dialog.showSaveDialog({
        title: "Save as XLSX",
        defaultName: sheetFileName(node, "xlsx"),
        filters: [{ name: "Excel workbook", extensions: ["xlsx"] }],
    }, (path: string) => {
        if (path && !magerie.sheet?.toXlsxFile(id, path)) saveFailed(path, magerie.sheet?.lastError() ?? "")
    })
}

export function sheetFileMenuItems(node: GraphNode): ContextMenuItem[] {
    if (node.type !== "spreadsheet") return []
    const disabled = peekSheetForNode(node.id) === undefined
    return [
        { id: "save-csv", label: "Save as CSV...", disabled, onSelect: () => saveSheetCsv(node) },
        { id: "save-xlsx", label: "Save as XLSX...", disabled, onSelect: () => saveSheetXlsx(node) },
    ]
}
