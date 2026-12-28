// A staged or saved asset is written to disk about once (#1160).
//
// Layout 1 kept a blob in one row: a zero-filled insert of the full size,
// then each chunk written into it, a transaction a chunk. Each chunk
// overwrote pages that existed before its transaction, so the rollback
// journal copied them first: zeros, journal, data, three times the payload,
// 4.6 times from a drop to the saved file (main b7d3a362f). Layout 2 keeps a
// blob's bytes in chunk rows, each a fresh insert, so the pages are new and
// nothing is journaled.
//
// The measure is the process's own disk writes (#1158's counter: macOS
// logical writes, Windows' write transfer count). Process-wide, so a few
// hundred KB of logs and the like ride along; 12 MB keeps that small, and
// no larger, since a full run's writes hold a budget (#1158).

import { describeIf, test, expect, afterEach } from "./framework"
import { createDocument, embedBufferToHandle, embedGeneratedFileAsync, hasArchive, setAssetStagingDir } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { assetIdFromRef } from "../src/assets"
import { hasNativeFS } from "../src/fs"

const MB = 1024 * 1024
const SIZE = 12 * MB
// About once. macOS counts SQLite's 4 KB page writes about 1.26 times over
// even when the bytes reach the disk once: one transaction of fresh pages
// reads 1.26x logical, 1.006x physical (proc_pid_rusage's
// ri_diskio_bytes_written), and a commit a chunk 1.32x and 1.08x. On layout
// 1 (main 97a9afaaf) the precopy and a render's stage read 3.29x (3.05x
// physical), the staging insert 1.26x; layout 2 reads 1.26-1.31x.
const BUDGET = 1.4

const written = (): number => magerie._processBytesWrittenForTests?.() ?? -1
const hasCounter = typeof magerie !== "undefined" && typeof magerie._processBytesWrittenForTests === "function" && written() >= 0

describeIf(hasArchive() && hasNativeFS() && hasCounter, "a staged or saved asset is written to disk about once (#1160)", () => {
    const dirs: string[] = []
    const handles: DocumentHandle[] = []
    afterEach(() => {
        for (const h of handles.splice(0)) h.close()
        setAssetStagingDir(null)
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    function savedDocument(): { doc: DocumentHandle; dir: string } {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-written-once-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        const staging = magerie.fs.join(dir, "session")
        magerie.fs.mkdir(staging, true)
        setAssetStagingDir(staging)
        const created = createDocument(magerie.fs.join(dir, "doc.mage"), "Written Once")
        if (!created.ok) throw new Error(created.error.message)
        handles.push(created.value)
        expect(created.value.save().ok).toBe(true)
        // The staging store opens with a small asset, so its creation is not
        // counted against the large one.
        expect(embedBufferToHandle(created.value, new Uint8Array([1, 2, 3]).buffer as ArrayBuffer, "png") !== null).toBe(true)
        return { doc: created.value, dir }
    }

    /** Each 4 KB page stamped: no two pages alike. */
    function payload(seed: number): Uint8Array {
        const a = new Uint8Array(SIZE)
        for (let i = 0; i < a.length; i += 4096) {
            a[i] = (i / 4096) & 255
            a[i + 1] = ((i / 4096) >>> 8) & 255
            a[i + 2] = seed
        }
        return a
    }

    function graphReferencing(id: string): never {
        return { nodes: [{ id: "n0", type: "levels", params: { renderedVideo: { assetRef: `assets/${id}` } } }], connections: [] } as never
    }

    function ratio(from: number): number {
        return (written() - from) / SIZE
    }

    async function save(doc: DocumentHandle, id: string): Promise<number> {
        const graph = graphReferencing(id)
        const before = written()
        await doc.prepareSave?.(graph)
        doc.updateGraph(graph)
        expect(doc.save().ok).toBe(true)
        const r = ratio(before)
        // Liveness: the bytes reached the file, whole.
        const back = doc.readAsset(id)
        expect(back?.byteLength, "the document reads the asset back whole").toBe(SIZE)
        return r
    }

    test("a dropped buffer: staged once, saved once", async () => {
        const { doc } = savedDocument()
        const before = written()
        const ref = embedBufferToHandle(doc, payload(1).buffer as ArrayBuffer, "mp4")
        const staged = ratio(before)
        expect(ref !== null, "the bytes are staged").toBe(true)
        const saved = await save(doc, assetIdFromRef(ref!)!)
        console.log(`[written-once] buffer: staged ${staged.toFixed(2)}x, saved ${saved.toFixed(2)}x`)
        expect(staged, "times the payload written to stage it").toBeLessThan(BUDGET)
        expect(saved, "times the payload written to save it").toBeLessThan(BUDGET)
    })

    test("a render's file: staged a chunk at a time, once", async () => {
        const { doc, dir } = savedDocument()
        const file = magerie.fs.join(dir, "render.mp4")
        expect(magerie.fs.writeFileBuffer(file, payload(2).buffer as ArrayBuffer).ok).toBe(true)
        const before = written()
        const ref = await embedGeneratedFileAsync(doc, file)
        const staged = ratio(before)
        expect(ref !== null, "the file is staged").toBe(true)
        const saved = await save(doc, assetIdFromRef(ref!)!)
        console.log(`[written-once] render: staged ${staged.toFixed(2)}x, saved ${saved.toFixed(2)}x`)
        expect(staged, "times the payload written to stage it").toBeLessThan(BUDGET)
        expect(saved, "times the payload written to save it").toBeLessThan(BUDGET)
    })
})
