// A save copies its staged bytes off the main thread (#1084). Before the
// save's transaction opens, a worker copies the staged blobs the graph
// references into the document, a chunk transaction at a time on the store's
// own connection, while the UI stays live; the save's transaction then only
// points asset rows at blobs already there. A copy that never reaches its
// save (a crash, a failed save) leaves blob rows nothing names: the next
// save's sweep drops them, and the file is otherwise as it was.

import { describeIf, test, expect, afterEach } from "./framework"
import { createDocument, openDocumentForEdit, hasArchive, embedBufferToHandle, setAssetStagingDir } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { assetIdFromRef } from "../src/assets"
import { hasNativeFS } from "../src/fs"

const MB = 1024 * 1024
// Four 1 MB chunks: a copy in chunks, and four times the main thread's
// ceiling. No larger: a staged MB is written four to five times on its way
// into the file (#1158).
const SIZE = 4 * MB
// Rows and pointers only: a save's own work on the main thread, without the copy.
const MAIN_THREAD_CEILING = 1 * MB

const hasCounts = typeof magerie !== "undefined" && !!magerie.blobstore?.countedIoForTests

describeIf(hasArchive() && hasNativeFS() && hasCounts, "a save copies its staged bytes off the main thread (#1084)", () => {
    const dirs: string[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        magerie.blobstore!.countThreadIoForTests(false)
        magerie.blobstore!.setPrecopyChunkBytesForTests?.(0)
        for (const h of handles.splice(0)) h.close()
        setAssetStagingDir(null)
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    function savedDocument(): { doc: DocumentHandle; path: string } {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-precopy-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        const staging = magerie.fs.join(dir, "session")
        magerie.fs.mkdir(staging, true)
        setAssetStagingDir(staging)
        const path = magerie.fs.join(dir, "doc.mage")
        const created = createDocument(path, "Precopy")
        if (!created.ok) throw new Error(created.error.message)
        handles.push(created.value)
        expect(created.value.save().ok).toBe(true)
        return { doc: created.value, path }
    }

    function bytes(n: number, seed: number): ArrayBuffer {
        const a = new Uint8Array(n)
        for (let i = 0; i < n; i += 991) a[i] = ((i >>> 10) + seed) & 255
        return a.buffer as ArrayBuffer
    }

    function stage(doc: DocumentHandle, seed: number): string {
        const ref = embedBufferToHandle(doc, bytes(SIZE, seed), "mp4")
        expect(ref !== null, "the bytes are staged").toBe(true)
        return assetIdFromRef(ref!)!
    }

    function graphReferencing(...ids: string[]): never {
        return {
            nodes: ids.map((id, i) => ({ id: `n${i}`, type: "levels", params: { renderedVideo: { assetRef: `assets/${id}` } } })),
            connections: [],
        } as never
    }

    function fileSize(path: string): number {
        const s = magerie.fs.stat(path)
        return s.ok ? s.value.size : -1
    }

    function fileHolds(path: string, id: string): boolean {
        const store = magerie.blobstore!.openReadOnly(path)
        expect(store !== null, "the file opens").toBe(true)
        try { return store!.hasAsset(id) } finally { store!.close() }
    }

    test("the main thread copies none of the staged bytes, and the file holds them whole", async () => {
        const { doc, path } = savedDocument()
        const id = stage(doc, 3)
        const graph = graphReferencing(id)
        magerie.blobstore!.setPrecopyChunkBytesForTests?.(1 * MB)
        magerie.blobstore!.countThreadIoForTests(true, "doc.mage")
        await doc.prepareSave?.(graph)
        doc.updateGraph(graph)
        expect(doc.save().ok).toBe(true)
        const io = magerie.blobstore!.countedIoForTests()
        magerie.blobstore!.countThreadIoForTests(false)
        // Liveness: the save committed the asset into the file.
        expect(io.commits, "the save committed").toBeGreaterThanOrEqual(1)
        expect(fileHolds(path, id), "the file holds the asset").toBe(true)
        expect(io.writeBytes, "bytes the main thread wrote into the document").toBeLessThan(MAIN_THREAD_CEILING)
        expect(io.readBytes, "bytes the main thread read for the copy").toBeLessThan(MAIN_THREAD_CEILING)

        doc.close()
        handles.splice(handles.indexOf(doc), 1)
        const reopened = openDocumentForEdit(path)
        if (!reopened.ok) throw new Error(reopened.error.message)
        handles.push(reopened.value)
        const back = new Uint8Array(reopened.value.readAsset(id)!)
        const want = new Uint8Array(bytes(SIZE, 3))
        let same = back.length === want.length
        for (let i = 0; same && i < want.length; i += 991) same = back[i] === want[i]
        expect(same, "the reopened file reads the same bytes").toBe(true)
    })

    test("a copy that never reaches its save leaves the file as saved, and the next save sweeps it", async () => {
        const { doc, path } = savedDocument()
        const before = magerie.blobstore!.openReadOnly(path)!
        const manifestBefore = before.readManifest()
        const assetsBefore = before.listAssets().map(a => a.id).sort()
        before.close()
        const sizeBefore = fileSize(path)

        const id = stage(doc, 5)
        magerie.blobstore!.setPrecopyChunkBytesForTests?.(1 * MB)
        await doc.prepareSave?.(graphReferencing(id))
        // Liveness: the worker's copy reached the file.
        expect(fileSize(path) - sizeBefore, "the copy grew the file").toBeGreaterThanOrEqual(SIZE)
        // The save never runs: closed as a crash would leave it.
        doc.close()
        handles.splice(handles.indexOf(doc), 1)

        const after = magerie.blobstore!.openReadOnly(path)!
        expect(after.readManifest(), "the manifest is as saved").toBe(manifestBefore)
        expect(after.listAssets().map(a => a.id).sort(), "no asset row was added").toEqual(assetsBefore)
        after.close()

        const reopened = openDocumentForEdit(path)
        if (!reopened.ok) throw new Error(reopened.error.message)
        handles.push(reopened.value)
        reopened.value.updateGraph(graphReferencing())
        expect(reopened.value.save().ok).toBe(true)
        expect(fileSize(path) - sizeBefore, "the next save dropped the orphan rows").toBeLessThan(SIZE / 4)
    })

    test("the save leaves its staged copy for a worker to drop: no commit on the staging file from the main thread", async () => {
        const { doc, path } = savedDocument()
        const id = stage(doc, 11)
        const stagingPath = doc.locateAsset(id)!.path
        expect(stagingPath !== path, "liveness: the asset is staged").toBe(true)
        const graph = graphReferencing(id)
        magerie.blobstore!.setPrecopyChunkBytesForTests?.(1 * MB)
        await doc.prepareSave?.(graph)
        doc.updateGraph(graph)
        magerie.blobstore!.countThreadIoForTests(true, magerie.fs.basename(stagingPath))
        expect(doc.save().ok).toBe(true)
        const io = magerie.blobstore!.countedIoForTests()
        magerie.blobstore!.countThreadIoForTests(false)
        expect(io.commits, "commits the main thread made on the staging file during the save").toBe(0)
        expect(doc.locateAsset(id)?.path, "the handle reads it from the document at once").toBe(path)
        // Liveness: the staged copy does go, off the main thread.
        const stagedStill = () => {
            const s = magerie.blobstore!.openReadOnly(stagingPath)
            try { return s?.hasAsset(id) ?? false } finally { s?.close() }
        }
        const t0 = Date.now()
        while (stagedStill() && Date.now() - t0 < 5000) await new Promise(r => setTimeout(r, 20))
        expect(stagedStill(), "the staging store dropped it").toBe(false)
    })

    test("a save that rolls back after a precopy counts the blob's one reference once", async () => {
        const { doc, path } = savedDocument()
        const sizeBefore = fileSize(path)
        const id = stage(doc, 9)
        const graph = graphReferencing(id)
        magerie.blobstore!.setPrecopyChunkBytesForTests?.(1 * MB)
        await doc.prepareSave?.(graph)
        doc.updateGraph(graph)
        // A save that fails after it pointed the row: rolled back.
        expect(doc.save(() => { throw new Error("a failing write") }).ok).toBe(false)
        expect(doc.save().ok, "the next save goes through").toBe(true)
        expect(fileHolds(path, id), "the file holds the asset").toBe(true)
        // Its one reference goes: the bytes must go with it. Counted twice,
        // the blob would outlive every asset that named it.
        doc.updateGraph(graphReferencing())
        doc.gcOrphanAssets()
        expect(doc.save().ok).toBe(true)
        expect(fileHolds(path, id), "liveness: the asset left the file").toBe(false)
        expect(fileSize(path) - sizeBefore, "the bytes left with it").toBeLessThan(SIZE / 4)
    })

    test("a copy cut off between chunks leaves no blob a save could mistake for whole", async () => {
        const { doc, path } = savedDocument()
        const sizeBefore = fileSize(path)
        const id = stage(doc, 7)
        magerie.blobstore!.setPrecopyChunkBytesForTests?.(1 * MB)
        const graph = graphReferencing(id)
        // Closing the document mid-copy cancels it at its next chunk.
        let seen = 0
        const copied = doc.prepareSave?.(graph, done => {
            seen = done
            if (done > 0 && done < SIZE && handles.includes(doc)) {
                doc.close()
                handles.splice(handles.indexOf(doc), 1)
            }
        })
        expect(copied !== undefined, "the handle pre-copies").toBe(true)
        await copied
        // Liveness: the copy was running when the close came.
        expect(seen > 0 && seen < SIZE, `the close came mid-copy (${seen} of ${SIZE})`).toBe(true)

        const reopened = openDocumentForEdit(path)
        if (!reopened.ok) throw new Error(reopened.error.message)
        handles.push(reopened.value)
        expect(reopened.value.hasAsset(id), "no asset row").toBe(false)
        reopened.value.updateGraph(graphReferencing())
        expect(reopened.value.save().ok).toBe(true)
        const store = magerie.blobstore!.openReadOnly(path)!
        expect(store.listAssets().length, "nothing names a half-copied blob").toBe(0)
        store.close()
        expect(fileSize(path) - sizeBefore, "the next save dropped the half-copied row").toBeLessThan(SIZE / 4)
    })
})
