// A render's output is handed to the document off the main thread (#1084 P2).
//
// Every render and bake ends by embedding the file it wrote. That read the
// whole file into JS and wrote it into the session's staging store in one
// statement, on the main thread: 477 ms and +100 MB of heap at 100 MB, 2.3 s
// and +500 MB at 500 MB (measured 1 Nov, main ef130d5c3). Now a worker hashes
// it and writes it a chunk at a time, and the ref arrives when it is done.

import { describeIf, test, expect, afterEach } from "./framework"
import { createDocument, embedBufferToHandle, embedGeneratedFileAsync, hasArchive, setAssetStagingDir } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { assetIdFromRef } from "../src/assets"
import { hasNativeFS } from "../src/fs"

const MB = 1024 * 1024

// The red (30be2dffd) ran these cases through today's embedGeneratedFileToHandle
// wrapped in a promise; a namespace import of document/ would have counted
// every export of it as used (scripts/check-shape-files.mjs).
const embedAsync = embedGeneratedFileAsync

describeIf(hasArchive() && hasNativeFS(), "a render's output is handed over off the main thread (#1084 P2)", () => {
    const dirs: string[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        magerie.blobstore!.countThreadIoForTests(false)
        magerie.blobstore!.setPrecopyChunkBytesForTests?.(0)
        for (const h of handles.splice(0)) h.close()
        setAssetStagingDir(null)
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    /** A saved document with a session staging folder; its staging file
     *  opened by one small staged asset. */
    function savedDocument(): { doc: DocumentHandle; dir: string; stagingFile: string } {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-stage-file-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        const staging = magerie.fs.join(dir, "session")
        magerie.fs.mkdir(staging, true)
        setAssetStagingDir(staging)
        const created = createDocument(magerie.fs.join(dir, "doc.mage"), "Stage File")
        if (!created.ok) throw new Error(created.error.message)
        handles.push(created.value)
        expect(created.value.save().ok).toBe(true)
        const small = embedBufferToHandle(created.value, new Uint8Array([1, 2, 3]).buffer as ArrayBuffer, "png")
        expect(small !== null, "the staging store opens").toBe(true)
        const stagingFile = created.value.locateAsset(assetIdFromRef(small!)!)!.path
        return { doc: created.value, dir, stagingFile }
    }

    /** A render's output: `size` MB, each 4 KB page stamped with its index. */
    function renderFile(dir: string, size: number): string {
        const bytes = new Uint8Array(size * MB)
        for (let i = 0; i < bytes.length; i += 4096) bytes[i] = (i / 4096) & 255
        const file = magerie.fs.join(dir, `render-${size}.mp4`)
        expect(magerie.fs.writeFileBuffer(file, bytes.buffer as ArrayBuffer).ok).toBe(true)
        return file
    }

    // 8 MB: eight chunks, and eight times the 1 MB the main thread may
    // hold, written as small as that (#1158).
    test("an 8 MB render: nothing written to the staging file and under 1 MB held in JS on the main thread; the handle reads it once done", async () => {
        const { doc, dir, stagingFile } = savedDocument()
        const file = renderFile(dir, 8)
        magerie.runGC()
        const heap0 = magerie.jsMemoryUsage().mallocSize
        magerie.blobstore!.countThreadIoForTests(true, magerie.fs.basename(stagingFile))
        const pending = embedAsync(doc, file)
        const heldMb = (magerie.jsMemoryUsage().mallocSize - heap0) / MB
        const io = magerie.blobstore!.countedIoForTests()
        const ref = await pending
        magerie.blobstore!.countThreadIoForTests(false)
        expect(ref !== null, "liveness: the render is staged").toBe(true)
        expect(io.writeBytes, "bytes the main thread wrote to the staging file").toBe(0)
        expect(heldMb < 1, `MB of the render held in JS on the main thread: ${heldMb.toFixed(1)}`).toBe(true)
        const id = assetIdFromRef(ref!)!
        expect(doc.locateAsset(id)?.path, "staged, not in the document").toBe(stagingFile)
        const back = doc.readAsset(id)
        expect(back?.byteLength).toBe(8 * MB)
        const view = new Uint8Array(back!)
        expect([view[0], view[4096], view[7 * MB + 8192], view[8 * MB - 4096]].join(",")).toBe([0, 1, 2, 255].join(","))
    })

    test("the document closed before the stage ends: the ref never comes", async () => {
        const { doc, dir } = savedDocument()
        const file = renderFile(dir, 8)
        magerie.blobstore!.setPrecopyChunkBytesForTests?.(MB)
        const pending = embedAsync(doc, file)
        doc.close()
        handles.splice(handles.indexOf(doc), 1)
        expect(await pending, "a closed document's render names nothing").toBe(null)
    })

    test("the same render twice: two assets on one stored copy", async () => {
        const { doc, dir, stagingFile } = savedDocument()
        const file = renderFile(dir, 4)
        const a = await embedAsync(doc, file)
        const b = await embedAsync(doc, file)
        expect(a !== null && b !== null && a !== b, "two refs").toBe(true)
        const store = magerie.blobstore!.openReadOnly(stagingFile)!
        try {
            const metas = [assetIdFromRef(a!)!, assetIdFromRef(b!)!].map(id => store.getAsset(id))
            expect(metas.every(m => m?.size === 4 * MB), "both read the whole render").toBe(true)
            expect(metas[0]?.hash === metas[1]?.hash, "one stored copy").toBe(true)
        } finally {
            store.close()
        }
        expect(doc.readAsset(assetIdFromRef(b!)!)?.byteLength).toBe(4 * MB)
    })
})
