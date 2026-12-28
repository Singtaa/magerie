// A store tells the platform when a write of this process reaches its file.
// macOS's NSDocument keeps the file's modification date from its last read or
// save, and File > Save puts up "changed by another application" when the
// file is newer: a Render, a dropped picture, anything writing into the open
// .mage between saves made Save wait on that alert, unseen, and save nothing.
// The Mac's document layer moves its known date when told
// (MagerieDocument.mm); this pins when a store tells it: once a write is
// committed, never for a read, a rollback or a refused write.

import { describeIf, test, expect } from "./framework"

const hasStore = typeof magerie !== "undefined" && !!magerie.blobstore?.create && !!magerie.blobstore.countedIoForTests

describeIf(hasStore, "a store tells when a write reaches its file", () => {
    const bytes = (n: number) => new Uint8Array([n, n + 1, n + 2, n + 3]).buffer

    /** A fresh store; `run` gets it with counting on, the counts come back. */
    function counted(run: (store: NonNullable<ReturnType<NonNullable<typeof magerie.blobstore>["open"]>>, path: string) => void) {
        const name = `tells-written-${Date.now()}-${Math.floor(Math.random() * 1e9)}.mage`
        const path = `${magerie.fs!.tempDir}/${name}`
        const blobstore = magerie.blobstore!
        blobstore.create(path)?.close()
        const store = blobstore.open(path)
        if (!store) throw new Error(`no store at ${path}`)
        blobstore.countThreadIoForTests(true, name)
        try {
            run(store, path)
            return blobstore.countedIoForTests()
        } finally {
            blobstore.countThreadIoForTests(false)
            store.close()
            magerie.fs!.delete(path)
        }
    }

    test("a write outside a transaction tells once", () => {
        const io = counted((store) => {
            expect(store.writeAsset("a", "test", bytes(1))).toBe(true)
        })
        expect({ committed: io.commits > 0, written: io.written }).toEqual({ committed: true, written: 1 })
    })

    test("inside a transaction nothing tells until the commit, which tells once", () => {
        let before = -1
        const io = counted((store) => {
            expect(store.begin()).toBe(true)
            store.writeAsset("a", "test", bytes(1))
            store.writeAsset("b", "test", bytes(2))
            store.writeManifest("{}")
            before = magerie.blobstore!.countedIoForTests().written
            expect(store.commit()).toBe(true)
        })
        expect({ beforeCommit: before, written: io.written }).toEqual({ beforeCommit: 0, written: 1 })
    })

    test("each kind of write outside a transaction tells", () => {
        const io = counted((store) => {
            store.writeAsset("a", "test", bytes(1))
            store.writeAssetText("t", "test", "hello")
            store.aliasAsset("b", "test", "a")
            store.deleteAsset("t")
            store.writeManifest("{}")
        })
        expect(io.written).toBe(5)
    })

    test("a rollback, a read and a refused write tell nothing", () => {
        let wrote = false
        const io = counted((store) => {
            store.begin()
            wrote = store.writeAsset("a", "test", bytes(1))
            store.rollback()
            store.readManifest()
            store.listAssets()
            store.hasAsset("a")
            store.deleteAsset("missing")
        })
        // Liveness: the write ran inside the transaction it was rolled back with.
        expect({ wrote, written: io.written }).toEqual({ wrote: true, written: 0 })
    })
})
