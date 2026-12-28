// A library clone's bytes wait outside the document until the next save
// (#1081), like a render's (#1068) and a drop's. Every clone (the Omni add,
// a library asset dropped on the board, a User Library brush filling an
// Action Bar slot) copies its bytes through `copyAssetTransfers`, which now
// stages them: the handle reads them at once, the file on disk does not hold
// them until a save keeps what references them, and Don't Save leaves the
// file as it was saved.

import { describeIf, test, expect, afterEach } from "./framework"
import { createDocument, openDocumentForEdit, hasArchive, setAssetStagingDir } from "../src/document"
import type { DocumentHandle, DocumentWorkspace } from "../src/document"
import { hasNativeFS } from "../src/fs"
import { copyAssetTransfers } from "../src/node-graph/copyAssetTransfers"
import type { AssetTransfer } from "../src/cloning"
import type { LibraryRegistry } from "../src/library"

const BYTES = [3, 1, 4, 1, 5, 9]

/** A library with one blob, `shape-1.png`: all a clone reads from it. */
function library(): LibraryRegistry {
    return {
        sourcePath: "/fixture/inks.mage",
        list: () => [],
        listByType: () => [],
        getMeta: () => null,
        getNode: () => null,
        getAllBrushes: () => [],
        getAllNodes: () => [],
        getAllConnections: () => [],
        readBlob: id => (id === "shape-1.png" ? new Uint8Array(BYTES).buffer as ArrayBuffer : null),
        extractBlobToTemp: () => null,
        getBrushShapePath: () => null,
        getBrushGrainPath: () => null,
        has: id => id === "shape-1.png",
        close: () => { /* no-op */ },
    }
}

/** The transfer a clone queues: the library's blob under a new id here. */
function transfer(destAssetId: string): AssetTransfer {
    return { sourceAssetId: "shape-1.png", destAssetId, type: "importedImage" }
}

describeIf(hasArchive() && hasNativeFS(), "a library clone waits outside the document until the next save (#1081)", () => {
    const dirs: string[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        for (const h of handles.splice(0)) h.close()
        setAssetStagingDir(null)
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    /** A saved, empty document, with a staging folder like a session's. */
    function savedDocument(): { doc: DocumentHandle; path: string } {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-clone-staging-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        const staging = magerie.fs.join(dir, "session")
        magerie.fs.mkdir(staging, true)
        setAssetStagingDir(staging)
        const path = magerie.fs.join(dir, "doc.mage")
        const created = createDocument(path, "Clones")
        if (!created.ok) throw new Error(created.error.message)
        handles.push(created.value)
        expect(created.value.save().ok).toBe(true)
        return { doc: created.value, path }
    }

    /** What the file on disk holds, through a store of its own. */
    function fileHolds(path: string, id: string): boolean {
        const store = magerie.blobstore!.openReadOnly(path)
        expect(store !== null, "the file opens").toBe(true)
        try { return store!.hasAsset(id) } finally { store!.close() }
    }

    function clone(doc: DocumentHandle, ...ids: string[]): void {
        expect(copyAssetTransfers(doc, ids.map(transfer), library()), "every clone's bytes landed").toBe(ids.length)
    }

    /** Image nodes showing these assets, as an Omni add or a board drop leaves them. */
    function nodesShowing(doc: DocumentHandle, ...ids: string[]): void {
        doc.updateGraph({
            nodes: ids.map((id, i) => ({ id: `n${i}`, type: "image", params: { assetRef: `assets/${id}` } })),
            connections: [],
        } as never)
    }

    function reads(doc: DocumentHandle, id: string): number[] {
        const data = doc.readAsset(id)
        return data ? [...new Uint8Array(data)] : []
    }

    test("a clone reads back at once and leaves the file as saved", () => {
        const { doc, path } = savedDocument()
        clone(doc, "clone-1.png")
        expect(doc.hasAsset("clone-1.png"), "the handle has it").toBe(true)
        expect(reads(doc, "clone-1.png"), "the handle reads its bytes").toEqual(BYTES)
        expect(doc.isDirty, "a clone is an edit").toBe(true)
        expect(fileHolds(path, "clone-1.png"), "the file does not hold it before a save").toBe(false)
    })

    test("the next save moves in the clone a node shows, and not one nothing shows", () => {
        const { doc, path } = savedDocument()
        clone(doc, "kept.png", "dropped.png")
        nodesShowing(doc, "kept.png")
        expect(doc.save().ok).toBe(true)
        expect(fileHolds(path, "kept.png"), "the shown clone is in the file").toBe(true)
        expect(fileHolds(path, "dropped.png"), "the clone nothing shows never entered it").toBe(false)
        // Reopened, the file stands alone.
        doc.close()
        handles.splice(handles.indexOf(doc), 1)
        const reopened = openDocumentForEdit(path)
        if (!reopened.ok) throw new Error(reopened.error.message)
        handles.push(reopened.value)
        expect(reads(reopened.value, "kept.png")).toEqual(BYTES)
    })

    test("an Action Bar brush slot's clone moves in with the save that keeps the slot", () => {
        const { doc, path } = savedDocument()
        clone(doc, "slot-shape.png")
        // The slot holds the brush's snapshot, its shape under this document's id.
        doc.updateWorkspace({
            actionBar: { slots: [{ kind: "brush", assetRef: { kind: "userLib", libId: "inks", id: "b1" }, snapshot: { label: "Wet Ink", params: {}, shape: "assets/slot-shape.png" } }] },
        } as DocumentWorkspace)
        expect(fileHolds(path, "slot-shape.png"), "not in the file before the save").toBe(false)
        expect(doc.save().ok).toBe(true)
        expect(fileHolds(path, "slot-shape.png"), "the slot's shape is in the file").toBe(true)
    })

    test("closed without a save, the file is as it was saved", () => {
        const { doc, path } = savedDocument()
        clone(doc, "clone-1.png")
        nodesShowing(doc, "clone-1.png")
        expect(reads(doc, "clone-1.png"), "the clone landed").toEqual(BYTES)
        doc.close()
        handles.splice(handles.indexOf(doc), 1)
        expect(fileHolds(path, "clone-1.png"), "Don't Save leaves the clone out").toBe(false)
    })

    test("a clone the saved graph drops stays staged: an undo finds it and the next save moves it in", () => {
        const { doc, path } = savedDocument()
        clone(doc, "clone-1.png")
        // The added node was undone before the save.
        nodesShowing(doc)
        expect(doc.save().ok).toBe(true)
        expect(fileHolds(path, "clone-1.png"), "a dropped clone stays out of the file").toBe(false)
        // The redo brings the node back.
        nodesShowing(doc, "clone-1.png")
        expect(reads(doc, "clone-1.png"), "the redo finds its bytes, still staged").toEqual(BYTES)
        expect(doc.save().ok).toBe(true)
        expect(fileHolds(path, "clone-1.png"), "the next save moves it in").toBe(true)
    })
})
