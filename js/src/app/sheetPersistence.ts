// Spreadsheet workbooks in the .mage (#1088). Each node's workbook is one
// `spreadsheet` asset named for its node, `sheet-<nodeId>.ironcalc`
// (IronCalc's own bytes), referenced by no param: it lives while its node
// does (assetReachability), so an edit never rewrites the document's params.
//
// A save writes a workbook only when it changed since the last write through
// the same handle (the user save and the autosave each track their own);
// opening parks the bytes and the node's first use loads them.

import type { DocumentHandle, MagerieDocument } from "../document"
import { sheetAssetId, parseSheetAssetId } from "../document"
import { liveSheetForNode, hasUnloadable, parkSheetBytes, releaseAllSheets } from "../spreadsheet"

// Per handle: the workbook revision last written through it, by node.
const written = new WeakMap<DocumentHandle, Map<string, number>>()

/** The save's Spreadsheet bake: a function of a node id. */
export function sheetNodeBaker(handle: DocumentHandle): (nodeId: string) => void {
    let mine = written.get(handle)
    if (!mine) {
        mine = new Map()
        written.set(handle, mine)
    }
    const revisions = mine
    return (nodeId: string) => {
        // A workbook that did not load keeps its saved bytes.
        if (hasUnloadable(nodeId)) return
        const sheetId = liveSheetForNode(nodeId)
        if (sheetId === undefined) return
        const assetId = sheetAssetId(nodeId)
        const revision = magerie.sheet!.revision(sheetId)
        if (revisions.get(nodeId) === revision && handle.hasAsset(assetId)) return
        const bytes = magerie.sheet!.toBytes(sheetId)
        if (!bytes || !handle.writeAsset(assetId, "spreadsheet", bytes)) {
            console.warn(`spreadsheet: node ${nodeId}'s workbook was not saved (${magerie.sheet!.lastError() || "the write failed"})`)
            return
        }
        revisions.set(nodeId, revision)
        // A save that rolls back did not keep it.
        handle.onSaveRollback(() => {
            if (revisions.get(nodeId) === revision) revisions.delete(nodeId)
        })
    }
}

/** An opened document: release the old workbooks, park the saved ones. */
export function restoreSheets(mageDoc: MagerieDocument, handle: DocumentHandle): void {
    releaseAllSheets()
    for (const asset of mageDoc.assets) {
        if (asset.type !== "spreadsheet") continue
        const nodeId = parseSheetAssetId(asset.id)
        if (nodeId === null) continue
        const id = asset.id
        parkSheetBytes(nodeId, () => handle.readAsset(id))
    }
}
