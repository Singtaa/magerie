// Spreadsheet workbooks in the .mage (#1088 phase 1): each node's workbook is
// a `spreadsheet` asset named for its node, written by the save's bake when
// it changed, parked on open and loaded on the node's first use, kept by the
// GC while its node lives. A workbook whose bytes do not load is never
// overwritten by the empty one its node then shows.

import { describe, test, expect, afterEach } from "./framework"
import { createGraphNode } from "../src/node-graph"
import { sheetNodeBaker, restoreSheets } from "../src/app"
import { createDocument, openDocumentForEdit, sheetAssetId } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { sheetForNode, peekSheetForNode, releaseAllSheets } from "../src/spreadsheet"

const NODE = "sheet-save-n1"
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
const docPath = `${magerie.fs?.tempDir}/spreadsheet-save-${stamp}.mage`
const handles: DocumentHandle[] = []

function graphWithSheet(): never {
    const node = createGraphNode({ type: "spreadsheet", id: NODE, x: 0, y: 0, label: "Sheet" })
    return { nodes: [node], connections: [], annotations: [] } as never
}

/** A new document holding the node, saved with its workbook baked. */
function savedWith(fill: (sheetId: string) => void): DocumentHandle {
    const made = createDocument(docPath, "Spreadsheet Save")
    if (!made.ok) throw new Error("create failed")
    handles.push(made.value)
    made.value.updateGraph(graphWithSheet())
    fill(sheetForNode(NODE)!)
    expect(made.value.save(() => sheetNodeBaker(made.value)(NODE)).ok).toBe(true)
    return made.value
}

function reopen(): DocumentHandle {
    const opened = openDocumentForEdit(docPath, getNodeRegistry())
    if (!opened.ok) throw new Error("reopen failed")
    handles.push(opened.value)
    restoreSheets(opened.value.document, opened.value)
    return opened.value
}

// Counts the writes a handle takes.
function countWrites(handle: DocumentHandle): () => number {
    let n = 0
    const write = handle.writeAsset.bind(handle)
    handle.writeAsset = (...args: Parameters<DocumentHandle["writeAsset"]>) => {
        n++
        return write(...args)
    }
    return () => n
}

describe("spreadsheet workbooks in the document", () => {
    afterEach(() => {
        releaseAllSheets()
        for (const h of handles.splice(0)) h.close()
        magerie.fs?.delete(docPath)
    })

    test("a workbook saves as its node's asset and comes back on open, cells, formulas and frozen rows", () => {
        const first = savedWith(id => {
            magerie.sheet!.setInput(id, 0, 1, 1, "Price")
            magerie.sheet!.setInput(id, 0, 2, 1, "21")
            magerie.sheet!.setInput(id, 0, 2, 2, "=A2*2")
            magerie.sheet!.setFrozen(id, 0, 1, 0)
        })
        expect(first.hasAsset(sheetAssetId(NODE))).toBe(true)
        first.close()
        handles.splice(0)
        releaseAllSheets()

        reopen()
        // Parked, not loaded: the open reads nothing the board does not show.
        expect(peekSheetForNode(NODE)).toBeUndefined()
        const id = sheetForNode(NODE)!
        expect(magerie.sheet!.content(id, 0, 1, 1)).toBe("Price")
        expect(magerie.sheet!.content(id, 0, 2, 2)).toBe("=A2*2")
        expect(magerie.sheet!.formattedValue(id, 0, 2, 2)).toBe("42")
        expect(magerie.sheet!.view(id)!.frozenRows).toBe(1)
        // A loaded workbook starts with no history to undo.
        expect(magerie.sheet!.undo(id)).toBe(false)
    })

    test("an unchanged workbook is not written again; an edit is", () => {
        const handle = savedWith(id => { magerie.sheet!.setInput(id, 0, 1, 1, "1") })
        const writes = countWrites(handle)
        const bake = sheetNodeBaker(handle)
        expect(handle.save(() => bake(NODE)).ok).toBe(true)
        expect(writes()).toBe(0)
        // The selection is not an edit.
        magerie.sheet!.selectCell(peekSheetForNode(NODE)!, 4, 4)
        expect(handle.save(() => bake(NODE)).ok).toBe(true)
        expect(writes()).toBe(0)
        magerie.sheet!.setInput(peekSheetForNode(NODE)!, 0, 1, 1, "2")
        expect(handle.save(() => bake(NODE)).ok).toBe(true)
        expect(writes()).toBe(1)
    })

    test("a workbook whose bytes do not load stays as saved: the empty one its node shows is not written", () => {
        const made = createDocument(docPath, "Spreadsheet Save")
        if (!made.ok) throw new Error("create failed")
        made.value.updateGraph(graphWithSheet())
        const junk = new Uint8Array([1, 2, 3, 4, 5]).buffer
        expect(made.value.writeAsset(sheetAssetId(NODE), "spreadsheet", junk)).toBe(true)
        expect(made.value.save().ok).toBe(true)
        made.value.close()

        const handle = reopen()
        const id = sheetForNode(NODE)
        expect(id === null ? "none" : magerie.sheet!.content(id, 0, 1, 1)).toBe("")
        const writes = countWrites(handle)
        expect(handle.save(() => sheetNodeBaker(handle)(NODE)).ok).toBe(true)
        expect(writes()).toBe(0)
        expect(new Uint8Array(handle.readAsset(sheetAssetId(NODE))!)).toEqual(new Uint8Array(junk))
    })

    test("the GC keeps a workbook while its node lives and sweeps it once the node is gone", () => {
        const handle = savedWith(id => { magerie.sheet!.setInput(id, 0, 1, 1, "x") })
        expect(handle.gcOrphanAssets()).not.toContain(sheetAssetId(NODE))
        expect(handle.hasAsset(sheetAssetId(NODE))).toBe(true)
        handle.updateGraph({ nodes: [], connections: [], annotations: [] } as never)
        expect(handle.gcOrphanAssets()).toContain(sheetAssetId(NODE))
    })
})
