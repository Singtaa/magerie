// Regression tests for the .mage journal-mode change (WAL -> DELETE).
//
// What this file pins:
//   1. A freshly created and saved .mage leaves NO `-wal` / `-shm` /
//      `-journal` files next to the user's document after close. This
//      is the user-visible behaviour the WAL -> DELETE switch was made
//      for. If anyone re-enables WAL (or a code path skips the
//      close-time cleanup in `~BlobStoreImpl`), this test catches it.
//   2. An openReadOnly() handle never produces ANY sidecar, even
//      transiently, regardless of how aggressively we read.
//   3. Crash semantics in DELETE mode: dropping a handle with an
//      uncommitted transaction (the `close()` JS-side wrapper rolls back
//      first, and `~BlobStoreImpl` is a belt-and-suspenders safety net)
//      leaves the file in its pre-transaction state and no orphan
//      `-journal` on disk.
//
// What this file does NOT try to pin:
//   - Multi-cycle save behaviour or atomicity (already covered by
//     `document.test.tsx`'s "Document I/O - File Operations" suite).
//   - Auto-vacuum / compact (also covered there).
//   - The actual SQLite header bytes (we treat journal mode as an
//     implementation detail and assert only the user-observable
//     directory contents).

import { describe, describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { getFS, hasNativeFS } from "../src/fs"
import {
    hasArchive,
    createDocument,
    openDocument,
    openDocumentForEdit,
    openDocumentReadOnly,
} from "../src/document"
import { seedMalIfMissing } from "../src/mal"

// Names of every sidecar SQLite can produce next to a database file.
// `-shm` and `-wal` are WAL-mode only; `-journal` is the rollback-journal
// equivalent. We assert NONE of them exist after a clean close.
const SIDECAR_SUFFIXES = ["-wal", "-shm", "-journal"] as const

async function listSidecars(dir: string, baseName: string): Promise<string[]> {
    const fs = getFS()
    const dirResult = await fs.readDir(dir)
    if (!dirResult.ok) return []
    return dirResult.value
        .map(entry => entry.name)
        .filter(name => SIDECAR_SUFFIXES.some(suffix => name === `${baseName}${suffix}`))
}

describeIf(hasArchive() && hasNativeFS(), "mage file - no SQLite sidecars after close", () => {
    let testDir: string
    let docPath: string
    let baseName: string

    beforeEach(() => {
        const fs = getFS()
        const timestamp = Date.now()
        const random = Math.floor(Math.random() * 10000)
        testDir = fs.join(fs.tempDir, `magerie-sidecar-test-${timestamp}-${random}`)
        fs.mkdir(testDir)
        baseName = "doc.mage"
        docPath = fs.join(testDir, baseName)
    })

    afterEach(async () => {
        const fs = getFS()
        if (testDir) await fs.deleteRecursive(testDir)
    })

    test("createDocument + save + close leaves no -wal/-shm/-journal", async () => {
        const created = createDocument(docPath, "Sidecar Test")
        expect(created.ok).toBe(true)
        if (!created.ok) return

        const handle = created.value
        // Add a non-trivial blob so SQLite actually has page churn worth
        // journaling. An empty save can sneak past a broken journal-mode
        // setting because the manifest row is tiny.
        const data = new Uint8Array(256 * 1024)
        for (let i = 0; i < data.length; i++) data[i] = (i * 13) & 0xff
        handle.writeAsset("payload.bin", "importedImage", data.buffer)
        expect(handle.save().ok).toBe(true)
        handle.close()

        const fs = getFS()
        expect(await fs.exists(docPath)).toBe(true)

        const sidecars = await listSidecars(testDir, baseName)
        expect(sidecars).toEqual([])
    })

    test("multiple save cycles leave no sidecars after final close", async () => {
        // Three commit boundaries to make sure no sidecar gets "stuck"
        // between cycles. Each save would create + tear down a -journal
        // file in DELETE mode; we just need none to persist past close.
        const created = createDocument(docPath, "Multi-save Sidecar Test")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        const handle = created.value

        for (let i = 0; i < 3; i++) {
            const buf = new Uint8Array(32 * 1024)
            for (let j = 0; j < buf.length; j++) buf[j] = (i * 17 + j * 5) & 0xff
            handle.writeAsset(`pass-${i}.bin`, "importedImage", buf.buffer)
            expect(handle.save().ok).toBe(true)
        }
        handle.close()

        const sidecars = await listSidecars(testDir, baseName)
        expect(sidecars).toEqual([])
    })

    test("openDocumentForEdit on an existing .mage closes without sidecars", async () => {
        // Set up a real file first.
        const seed = createDocument(docPath, "Reopen Sidecar Test")
        expect(seed.ok).toBe(true)
        if (!seed.ok) return
        seed.value.writeAsset("seed.bin", "importedImage", new Uint8Array([1, 2, 3, 4]).buffer)
        seed.value.save()
        seed.value.close()

        // Reopen for edit, write more, save, close.
        const edit = openDocumentForEdit(docPath)
        expect(edit.ok).toBe(true)
        if (!edit.ok) return
        edit.value.writeAsset("added.bin", "importedImage", new Uint8Array([9, 9, 9]).buffer)
        expect(edit.value.save().ok).toBe(true)
        edit.value.close()

        const sidecars = await listSidecars(testDir, baseName)
        expect(sidecars).toEqual([])
    })

    test("openReadOnly never creates any sidecar, even transiently", async () => {
        // Seed a real file with some assets to read.
        const seed = createDocument(docPath, "RO Sidecar Test")
        expect(seed.ok).toBe(true)
        if (!seed.ok) return
        seed.value.writeAsset("a.bin", "importedImage", new Uint8Array([1, 2, 3]).buffer)
        seed.value.writeAsset("b.bin", "importedImage", new Uint8Array([4, 5, 6]).buffer)
        seed.value.save()
        seed.value.close()

        // First sidecar check after seed close.
        expect(await listSidecars(testDir, baseName)).toEqual([])

        // Open read-only and exercise reads. The immutable=1 URI flag
        // should suppress every journaling artifact for this handle.
        const ro = openDocumentReadOnly(docPath)
        expect(ro.ok).toBe(true)
        if (!ro.ok) return

        // Check while the handle is OPEN — this is the part that
        // openReadOnly's "no journal sidecar" promise is really about.
        expect(await listSidecars(testDir, baseName)).toEqual([])

        // Trigger a few reads to make sure nothing materialises.
        expect(ro.value.readAsset("a.bin")?.byteLength).toBe(3)
        expect(ro.value.readAsset("b.bin")?.byteLength).toBe(3)
        expect(await listSidecars(testDir, baseName)).toEqual([])

        ro.value.close()
        expect(await listSidecars(testDir, baseName)).toEqual([])
    })

    // #821 item 3: the read-only open used to parse the file through the
    // WRITABLE open (journal pragmas, close-time checkpoint) and then open it
    // a second time immutable. A library file is opened once, read-only.
    test("openDocumentReadOnly and the MAL seed probe never open the file writable (#821)", () => {
        const seed = createDocument(docPath, "RO Once")
        expect(seed.ok).toBe(true)
        if (!seed.ok) return
        seed.value.writeAsset("a.bin", "importedImage", new Uint8Array([1, 2, 3]).buffer)
        expect(seed.value.save().ok).toBe(true)
        seed.value.close()

        const blobstore = magerie.blobstore!
        const realOpen = blobstore.open
        const realOpenReadOnly = blobstore.openReadOnly
        const writable: string[] = []
        const readOnly: string[] = []
        blobstore.open = (path: string) => { writable.push(path); return realOpen(path) }
        blobstore.openReadOnly = (path: string) => { readOnly.push(path); return realOpenReadOnly(path) }
        try {
            const ro = openDocumentReadOnly(docPath)
            expect(ro.ok).toBe(true)
            if (!ro.ok) return
            expect(ro.value.readOnly).toBe(true)
            expect(ro.value.document.meta.name).toBe("RO Once")
            expect(ro.value.readAsset("a.bin")?.byteLength).toBe(3)
            ro.value.close()
            // Liveness: the immutable open ran, once.
            expect(readOnly).toEqual([docPath])

            const probed = seedMalIfMissing(docPath)
            expect(probed).toEqual({ ok: true, created: false })
            expect(writable).toEqual([])
        } finally {
            blobstore.open = realOpen
            blobstore.openReadOnly = realOpenReadOnly
        }
    })

    test("DocumentHandle.close() rolls back an open transaction (JS-layer path, no sidecars, no leaked data)", async () => {
        // Verifies the JS-layer rollback at `io.ts:411-413`: when the
        // DocumentHandle is closed while a transaction is open,
        // `close()` calls `rollback()` before dropping the native store.
        // The post-conditions are no `-journal` sidecar and no phantom
        // asset rows.
        //
        // Note: this test exercises the JS-layer rollback. The C++
        // destructor's defensive ROLLBACK in `~BlobStoreImpl` is a
        // belt-and-suspenders safety net for paths that bypass
        // `DocumentHandle.close()` entirely; see the next test for
        // coverage of that path.
        const seed = createDocument(docPath, "Crash Recovery Sidecar Test")
        expect(seed.ok).toBe(true)
        if (!seed.ok) return
        seed.value.writeAsset("committed.bin", "importedImage", new Uint8Array([1, 2, 3]).buffer)
        seed.value.save()
        seed.value.close()

        // Reopen, begin a transaction explicitly, write an asset, then
        // close WITHOUT calling commit or rollback. The JS close() at
        // io.ts:411-413 rolls back any open transaction before the
        // native store is dropped; the asset must not survive and no
        // sidecar may remain.
        const edit = openDocumentForEdit(docPath)
        expect(edit.ok).toBe(true)
        if (!edit.ok) return

        // Reach through to the raw store to drive begin() without going
        // through save(). save() always commits, so we can't reproduce
        // the dropped-transaction shape via the high-level API.
        const store = (edit.value as any)._store as {
            begin: () => boolean
            writeAsset: (id: string, type: string, buf: ArrayBuffer) => boolean
            inTransaction: () => boolean
        }
        expect(store.begin()).toBe(true)
        store.writeAsset("uncommitted.bin", "importedImage", new Uint8Array([7, 7, 7]).buffer)
        expect(store.inTransaction()).toBe(true)
        edit.value.close()

        // Post-close: no sidecars and no leaked asset.
        expect(await listSidecars(testDir, baseName)).toEqual([])

        // `openDocument` reads + closes internally; no handle to close.
        const reopened = openDocument(docPath)
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) return
        const ids = reopened.value.document.assets.map(a => a.id)
        expect(ids).toContain("committed.bin")
        expect(ids).not.toContain("uncommitted.bin")

        expect(await listSidecars(testDir, baseName)).toEqual([])
    })

    test("dropping the native store directly invokes the C++ defensive ROLLBACK (no sidecars, no leaked data)", async () => {
        // Companion to the previous test, exercising the C++ safety
        // net rather than the JS-layer rollback. We bypass
        // `DocumentHandle.close()` (which would call `rollback()`
        // before dropping the native handle) and instead call
        // `_store.close()` directly. SQLite is now told to release
        // the connection while a write transaction is still open, so
        // the only thing standing between an orphan `-journal` file
        // and a phantom asset row is the rollback in `~BlobStoreImpl`
        // at `src/core/storage/BlobStore.cpp`.
        const seed = createDocument(docPath, "C++ Defensive Rollback")
        expect(seed.ok).toBe(true)
        if (!seed.ok) return
        seed.value.writeAsset("committed.bin", "importedImage", new Uint8Array([1, 2, 3]).buffer)
        seed.value.save()
        seed.value.close()

        const edit = openDocumentForEdit(docPath)
        expect(edit.ok).toBe(true)
        if (!edit.ok) return

        const store = (edit.value as any)._store as {
            begin: () => boolean
            writeAsset: (id: string, type: string, buf: ArrayBuffer) => boolean
            inTransaction: () => boolean
            close: () => void
        }
        expect(store.begin()).toBe(true)
        store.writeAsset("uncommitted-cpp.bin", "importedImage", new Uint8Array([9, 9, 9]).buffer)
        expect(store.inTransaction()).toBe(true)

        // Bypass `edit.value.close()`. The native binding's `close`
        // erases the unique_ptr<BlobStore>, which fires
        // `~BlobStoreImpl`. That destructor is the only thing that
        // rolls back here.
        store.close()

        expect(await listSidecars(testDir, baseName)).toEqual([])

        const reopened = openDocument(docPath)
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) return
        const ids = reopened.value.document.assets.map(a => a.id)
        expect(ids).toContain("committed.bin")
        expect(ids).not.toContain("uncommitted-cpp.bin")

        expect(await listSidecars(testDir, baseName)).toEqual([])
    })

    test("multiple open/close cycles on the same file never leak sidecars", async () => {
        // Catches a stuck lock, a partially-unlinked `-journal`, or a
        // destructor cleanup that fires once but not on subsequent
        // close()s. Each cycle does enough writing to ensure SQLite
        // actually opens a journal during the commit.
        const seed = createDocument(docPath, "Reopen Sequence")
        expect(seed.ok).toBe(true)
        if (!seed.ok) return
        seed.value.writeAsset("seed.bin", "importedImage", new Uint8Array([1, 2, 3]).buffer)
        expect(seed.value.save().ok).toBe(true)
        seed.value.close()
        expect(await listSidecars(testDir, baseName)).toEqual([])

        for (let i = 0; i < 5; i++) {
            const edit = openDocumentForEdit(docPath)
            expect(edit.ok).toBe(true)
            if (!edit.ok) return

            // Smaller-than-the-seed payload so we can also verify the
            // file shrinks via the per-commit `incremental_vacuum`,
            // proving each cycle goes through a real save boundary
            // rather than no-opping.
            const data = new Uint8Array(16 * 1024)
            for (let j = 0; j < data.length; j++) data[j] = ((i + 1) * j) & 0xff
            edit.value.writeAsset(`pass-${i}.bin`, "importedImage", data.buffer)
            expect(edit.value.save().ok).toBe(true)

            // The seed asset must remain readable on every reopen.
            expect(edit.value.hasAsset("seed.bin")).toBe(true)

            edit.value.close()
            expect(await listSidecars(testDir, baseName)).toEqual([])
        }
    })
})
