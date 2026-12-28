// A render waits outside the document until the next save (#1068), so a
// document nobody saved never changes on disk and Don't Save leaves it as it
// was. The render goes to the session's staging store; the handle reads it
// from there at once, and the next save moves in the ones the graph
// references, inside its one transaction. Save As and a crash backup carry
// them.

import { describeIf, test, expect, afterEach } from "./framework"
import { createDocument, openDocumentForEdit, hasArchive, embedGeneratedFileToHandle, embedFileToHandle, embedBufferToHandle, setAssetStagingDir, copyAssetBlobs, carryNodeAssets, landCarriedAssets } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { assetIdFromRef } from "../src/assets"
import { hasNativeFS } from "../src/fs"

const BYTES = [7, 1, 0, 6, 8]

describeIf(hasArchive() && hasNativeFS(), "a render waits outside the document until the next save (#1068)", () => {
    const dirs: string[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        for (const h of handles.splice(0)) h.close()
        setAssetStagingDir(null)
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    /** A saved, empty document, with a staging folder like a session's. */
    function savedDocument(): { doc: DocumentHandle; path: string; dir: string; staging: string } {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-staging-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        const staging = magerie.fs.join(dir, "session")
        magerie.fs.mkdir(staging, true)
        setAssetStagingDir(staging)
        const path = magerie.fs.join(dir, "doc.mage")
        const created = createDocument(path, "Staging")
        if (!created.ok) throw new Error(created.error.message)
        handles.push(created.value)
        expect(created.value.save().ok).toBe(true)
        return { doc: created.value, path, dir, staging }
    }

    /** A render's output file, as a bake writes it. */
    function renderOutput(dir: string, name: string, bytes = BYTES): string {
        const file = magerie.fs.join(dir, name)
        expect(magerie.fs.writeFileBuffer(file, new Uint8Array(bytes).buffer as ArrayBuffer).ok).toBe(true)
        return file
    }

    /** What the file on disk holds, through a store of its own. */
    function fileHolds(path: string, id: string): boolean {
        const store = magerie.blobstore!.openReadOnly(path)
        expect(store !== null, "the file opens").toBe(true)
        try { return store!.hasAsset(id) } finally { store!.close() }
    }

    function stage(doc: DocumentHandle, dir: string, name: string): string {
        const ref = embedGeneratedFileToHandle(doc, renderOutput(dir, name))
        expect(ref !== null, "the render is staged").toBe(true)
        return assetIdFromRef(ref!)!
    }

    function referencing(doc: DocumentHandle, ...ids: string[]): void {
        doc.updateGraph({
            nodes: ids.map((id, i) => ({ id: `n${i}`, type: "levels", params: { renderedVideo: { assetRef: `assets/${id}` } } })),
            connections: [],
        } as never)
    }

    test("a staged render reads back at once and leaves the file as saved", () => {
        const { doc, path, dir } = savedDocument()
        const id = stage(doc, dir, "render.mp4")
        expect(doc.hasAsset(id), "the handle has it").toBe(true)
        expect([...new Uint8Array(doc.readAsset(id)!)], "the handle reads its bytes").toEqual(BYTES)
        expect(doc.isDirty, "a render is an edit").toBe(true)
        expect(fileHolds(path, id), "the file does not hold it before a save").toBe(false)
    })

    test("the next save moves a referenced render in, and only that one", () => {
        const { doc, path, dir } = savedDocument()
        const kept = stage(doc, dir, "kept.mp4")
        const dropped = stage(doc, dir, "dropped.mp4")
        referencing(doc, kept)
        expect(doc.save().ok).toBe(true)
        expect(fileHolds(path, kept), "the referenced render is in the file").toBe(true)
        expect(fileHolds(path, dropped), "the render nothing references never entered it").toBe(false)
        expect([...new Uint8Array(doc.readAsset(kept)!)], "it still reads").toEqual(BYTES)
        // Reopened, the file stands alone.
        doc.close()
        handles.splice(handles.indexOf(doc), 1)
        const reopened = openDocumentForEdit(path)
        if (!reopened.ok) throw new Error(reopened.error.message)
        handles.push(reopened.value)
        expect([...new Uint8Array(reopened.value.readAsset(kept)!)]).toEqual(BYTES)
    })

    test("closed without a save, the file is as it was saved and the staging is gone", () => {
        const { doc, path, dir, staging } = savedDocument()
        const id = stage(doc, dir, "render.mp4")
        referencing(doc, id)
        // Liveness: something was staged.
        expect(magerie.fs.readDir(staging).ok && (magerie.fs.readDir(staging) as { value: unknown[] }).value.length > 0, "the staging folder holds the render").toBe(true)
        doc.close()
        handles.splice(handles.indexOf(doc), 1)
        expect(fileHolds(path, id), "Don't Save leaves the render out").toBe(false)
        const left = magerie.fs.readDir(staging)
        expect(left.ok && (left as { value: unknown[] }).value.length === 0, "the staging store went with the handle").toBe(true)
    })

    test("a render the saved graph drops stays staged: an undo finds it and the next save moves it in", () => {
        const { doc, path, dir } = savedDocument()
        const id = stage(doc, dir, "render.mp4")
        // The node that shows it was deleted before the save.
        referencing(doc)
        expect(doc.save().ok).toBe(true)
        expect(fileHolds(path, id), "a dropped render stays out of the file").toBe(false)
        // The undo brings the node back.
        referencing(doc, id)
        expect([...new Uint8Array(doc.readAsset(id)!)], "the undo finds its bytes, still staged").toEqual(BYTES)
        expect(doc.save().ok).toBe(true)
        expect(fileHolds(path, id), "the next save moves it in").toBe(true)
    })

    test("moved in, then its node deleted and saved: an undo still finds the render", () => {
        const { doc, path, dir } = savedDocument()
        const id = stage(doc, dir, "render.mp4")
        referencing(doc, id)
        const withNode = doc.document.graph
        expect(doc.save().ok).toBe(true)
        // Liveness: the render left staging for the file.
        expect(fileHolds(path, id), "the save moved it in").toBe(true)
        referencing(doc)
        // The app's save: the history still holds the graph with the node.
        expect(doc.save(() => { doc.gcOrphanAssets({ retainedGraphs: [withNode] }) }).ok).toBe(true)
        referencing(doc, id)
        expect([...new Uint8Array(doc.readAsset(id)!)], "the undo finds its bytes in the file").toEqual(BYTES)
    })

    test("two documents open at once each keep their own renders", () => {
        const one = savedDocument()
        const two = savedDocument()
        const idOne = stage(one.doc, one.dir, "one.mp4")
        const idTwo = stage(two.doc, two.dir, "two.mp4")
        expect(one.doc.hasAsset(idTwo), "the first does not see the second's render").toBe(false)
        expect(two.doc.hasAsset(idOne), "the second does not see the first's render").toBe(false)
        expect(fileHolds(one.path, idOne), "neither file holds a render before a save").toBe(false)
        referencing(one.doc, idOne)
        expect(one.doc.save().ok).toBe(true)
        expect(fileHolds(one.path, idOne), "the first's save moves its render in").toBe(true)
        expect(fileHolds(two.path, idOne), "not into the second").toBe(false)
        two.doc.close()
        handles.splice(handles.indexOf(two.doc), 1)
        expect(fileHolds(two.path, idTwo), "the second, closed unsaved, never held its render").toBe(false)
        expect([...new Uint8Array(one.doc.readAsset(idOne)!)], "the first still reads its own").toEqual(BYTES)
    })

    // #1081: drops and pastes wait the same way.
    test("a drop and a paste leave the file as saved until the next save; the drop keeps its path", () => {
        const { doc, path, dir } = savedDocument()
        const dropped = renderOutput(dir, "dropped.png")
        const dropRef = embedFileToHandle(doc, dropped)
        const pasteRef = embedBufferToHandle(doc, new Uint8Array(BYTES).buffer as ArrayBuffer, "png")
        expect(dropRef !== null && pasteRef !== null, "both embed").toBe(true)
        const dropId = assetIdFromRef(dropRef!)!
        const pasteId = assetIdFromRef(pasteRef!)!
        // Liveness: the board reads both at once.
        expect([...new Uint8Array(doc.readAsset(dropId)!)]).toEqual(BYTES)
        expect([...new Uint8Array(doc.readAsset(pasteId)!)]).toEqual(BYTES)
        expect(fileHolds(path, dropId), "the file does not hold the drop before a save").toBe(false)
        expect(fileHolds(path, pasteId), "nor the paste").toBe(false)
        referencing(doc, dropId, pasteId)
        expect(doc.save().ok).toBe(true)
        expect(fileHolds(path, dropId) && fileHolds(path, pasteId), "the save moves both in").toBe(true)
        expect(doc.document.assets.find(a => a.id === dropId)?.originalPath, "the drop keeps its source path").toBe(dropped)
    })

    // Nodes pasted from another open document carry their assets (assetCarry).
    test("nodes pasted from another document leave this file as saved until the next save", () => {
        const from = savedDocument()
        const sourceRef = embedBufferToHandle(from.doc, new Uint8Array(BYTES).buffer as ArrayBuffer, "png")!
        const into = savedDocument()
        const nodes = [{ id: "n0", type: "image", params: { assetRef: sourceRef } }]
        const carried = carryNodeAssets(nodes as never, from.doc)
        // Liveness: the copy read the bytes, and the paste rewrote the ref.
        expect(carried.blobs.size, "the copy carries the picture").toBe(1)
        expect(landCarriedAssets(nodes as never, carried, into.doc).landed, "the paste lands it").toBe(1)
        const landedId = assetIdFromRef(nodes[0].params.assetRef)!
        expect(landedId !== assetIdFromRef(sourceRef), "under a fresh id").toBe(true)
        expect([...new Uint8Array(into.doc.readAsset(landedId)!)], "the board reads it at once").toEqual(BYTES)
        expect(fileHolds(into.path, landedId), "the file does not hold it before a save").toBe(false)
        referencing(into.doc, landedId)
        expect(into.doc.save().ok).toBe(true)
        expect(fileHolds(into.path, landedId), "the save moves it in").toBe(true)
    })

    test("a backup or Save As takes the staged render with the graph", () => {
        const { doc, dir } = savedDocument()
        const id = stage(doc, dir, "render.mp4")
        referencing(doc, id)
        const copyPath = magerie.fs.join(dir, "copy.mage")
        const created = createDocument(copyPath, "Copy")
        if (!created.ok) throw new Error(created.error.message)
        const copy = created.value
        handles.push(copy)
        expect(copy.save(() => {
            copyAssetBlobs(doc, copy)
            copy.updateGraph(doc.document.graph)
        }).ok).toBe(true)
        expect(fileHolds(copyPath, id), "the copy holds the render").toBe(true)
    })
})
