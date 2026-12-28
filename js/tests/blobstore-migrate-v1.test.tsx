// A layout-1 .mage opens as it is, and its first write makes it layout 2
// (#1160, #1516).
//
// Layout 2 keeps a blob's bytes in blob_chunks rows, each written once
// (blobstore-written-once.test.tsx). A file written by an earlier build has
// them in one blobs.data row. Magerie up to 0.1.34 can't read layout 2, so an
// open must not change the file: the first write migrates it in one
// transaction, with the old file kept beside it as "<name> (old copy).mage".
// Every asset must read back the same bytes in either layout. The fixtures are layout-1 files built
// with main's schema (fixtures/blobstore-v1/make-fixtures.sh): a board with a
// video, a second asset on the same bytes, a 1.5 MB blob (two chunk rows) and
// an empty one; a staging file whose stage was cut off mid-blob; and a file
// from a later layout, which no build may open.

import { describeIf, test, expect, afterEach, repoPath } from "./framework"
import { hasNativeFS } from "../src/fs"
import { createDocument, openDocumentForEdit, openDocumentReadOnly } from "../src/document"

const DIR = "js/tests/fixtures/blobstore-v1"
const MP4 = "js/tests/fixtures/video/tiny-audio.mp4"
const BIG = 1.5 * 1024 * 1024

const hasStore = typeof magerie !== "undefined" && !!magerie.blobstore?.open && hasNativeFS()

/** The 1.5 MB blob's bytes, as make-fixtures.sh wrote them. */
function bigBytes(): Uint8Array {
    const a = new Uint8Array(BIG)
    for (let i = 0; i < BIG; i++) a[i] = (i * 7 + Math.floor(i / 4096)) % 251
    return a
}

function same(a: ArrayBuffer | null, b: Uint8Array): boolean {
    if (!a || a.byteLength !== b.length) return false
    const v = new Uint8Array(a)
    for (let i = 0; i < b.length; i++) if (v[i] !== b[i]) return false
    return true
}

function mp4Bytes(): Uint8Array {
    const r = magerie.fs.readFileBuffer(repoPath(MP4))
    if (!r.ok) throw new Error(`cannot read ${MP4}`)
    return new Uint8Array(r.value)
}

type Store = NonNullable<ReturnType<NonNullable<typeof magerie.blobstore>["open"]>>

describeIf(hasStore, "a layout-1 .mage opens as it is and is saved in layout 2 (#1160, #1516)", () => {
    const dirs: string[] = []
    const stores: Store[] = []
    afterEach(() => {
        for (const s of stores.splice(0)) s.close()
        magerie.blobstore!.setPrecopyChunkBytesForTests?.(0)
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    /** A copy of fixture `name`: the test may change it. */
    function copyOf(name: string): string {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-migrate-v1-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        dirs.push(dir)
        magerie.fs.mkdir(dir, true)
        const path = magerie.fs.join(dir, name)
        expect(magerie.fs.copy(repoPath(`${DIR}/${name}`), path).ok, `copied ${name}`).toBe(true)
        return path
    }

    function keep(s: Store | null, what: string): Store {
        expect(s !== null, what).toBe(true)
        stores.push(s!)
        return s!
    }

    function close(s: Store): void {
        s.close()
        stores.splice(stores.indexOf(s), 1)
    }

    function fileSize(path: string): number {
        const s = magerie.fs.stat(path)
        return s.ok ? s.value.size : -1
    }

    function bytesOf(path: string): Uint8Array {
        const r = magerie.fs.readFileBuffer(path)
        if (!r.ok) throw new Error(`cannot read ${path}`)
        return new Uint8Array(r.value)
    }

    /** The file's bytes are exactly `before`. */
    function unchanged(path: string, before: Uint8Array): boolean {
        const now = bytesOf(path)
        return same(now.buffer as ArrayBuffer, before)
    }

    /** The names in the copy's folder. */
    function beside(path: string): string[] {
        const r = magerie.fs.readDir(magerie.fs.dirname(path), { includeHidden: true })
        if (!r.ok) throw new Error("cannot list the folder")
        return r.value.map(e => e.name).sort()
    }

    const oldCopy = (path: string, n = "") => path.replace(/\.mage$/, ` (old copy${n}).mage`)

    const listing = (s: Store) => s.listAssets().map(a => `${a.id} ${a.type} ${a.hash} ${a.size} ${a.originalPath ?? ""}`).sort()

    /** Every asset of the board fixture reads its bytes. */
    function expectBoard(s: Store, label: string): void {
        const mp4 = mp4Bytes()
        expect(same(s.readAsset("importedImage-clip.mp4"), mp4), `${label}: the video`).toBe(true)
        expect(same(s.readAsset("importedImage-clip-again.mp4"), mp4), `${label}: the second asset on its bytes`).toBe(true)
        expect(same(s.readAsset("render-big.mp4"), bigBytes()), `${label}: the 1.5 MB blob`).toBe(true)
        expect(s.readAsset("note-empty.txt")?.byteLength, `${label}: the empty blob`).toBe(0)
        expect(s.readManifest(), `${label}: the manifest`).toBe(`{"name":"layout 1 board"}`)
    }

    test("read-only, a layout-1 file reads as it is and stays layout 1", () => {
        const path = copyOf("board.mage")
        const before = magerie.fs.readFileBuffer(path)
        const s = keep(magerie.blobstore!.openReadOnly(path), "opens read-only")
        expectBoard(s, "read-only layout 1")
        close(s)
        const after = magerie.fs.readFileBuffer(path)
        expect(before.ok && after.ok && same(after.value, new Uint8Array(before.value)), "the file is untouched").toBe(true)
    })

    test("a writable open that writes nothing leaves the file byte for byte, with nothing beside it", () => {
        const path = copyOf("board.mage")
        const before = bytesOf(path)
        const s = keep(magerie.blobstore!.open(path), "opens")
        expectBoard(s, "layout 1, writable")
        expect(s.deleteAsset("no such asset")).toBe(false)
        expect(unchanged(path, before), "while open").toBe(true)
        close(s)
        expect(unchanged(path, before), "after the close").toBe(true)
        expect(beside(path), "nothing beside it").toEqual(["board.mage"])
    })

    test("a file in WAL mode keeps its bytes through an open, and its first write takes it out of WAL", () => {
        const path = copyOf("board.mage")
        // The two header bytes that say WAL (SQLite's file format, 18 and 19).
        const wal = bytesOf(path)
        wal[18] = wal[19] = 2
        expect(magerie.fs.writeFileBuffer(path, wal.buffer as ArrayBuffer).ok).toBe(true)
        const s = keep(magerie.blobstore!.open(path), "opens")
        expectBoard(s, "WAL")
        close(s)
        expect(unchanged(path, wal), "after an open and a close").toBe(true)
        expect(beside(path), "no sidecar stays").toEqual(["board.mage"])

        const w = keep(magerie.blobstore!.open(path), "opens again")
        expect(w.writeManifest(`{"name":"layout 1 board"}`)).toBe(true)
        expectBoard(w, "written")
        close(w)
        expect(bytesOf(path)[18], "out of WAL").toBe(1)
        expect(beside(path)).toEqual(["board (old copy).mage", "board.mage"])
    })

    test("the first write keeps the old file beside it, once", () => {
        const path = copyOf("board.mage")
        const before = bytesOf(path)
        const s = keep(magerie.blobstore!.open(path), "opens")
        expect(s.begin()).toBe(true)
        expect(s.writeAsset("added.bin", "text", new Uint8Array([1, 2, 3]).buffer as ArrayBuffer)).toBe(true)
        expect(s.commit()).toBe(true)
        expectBoard(s, "saved")
        close(s)
        expect(unchanged(oldCopy(path), before), "the copy is the old file, byte for byte").toBe(true)
        expect(bytesOf(path)[63], "the file's layout now").toBe(2)

        const again = keep(magerie.blobstore!.open(path), "reopens")
        expect(again.writeManifest(`{"name":"layout 1 board"}`)).toBe(true)
        close(again)
        expect(beside(path), "one copy, once").toEqual(["board (old copy).mage", "board.mage"])
        // The kept copy opens as the board it was.
        expectBoard(keep(magerie.blobstore!.openReadOnly(oldCopy(path)), "the copy opens"), "the copy")
    })

    test("a file already under the copy's name stays; the copy takes the next one", () => {
        const path = copyOf("board.mage")
        const before = bytesOf(path)
        expect(magerie.fs.writeFile(oldCopy(path), "someone's own file").ok).toBe(true)
        const s = keep(magerie.blobstore!.open(path), "opens")
        expect(s.writeManifest("{}")).toBe(true)
        const mine = magerie.fs.readFile(oldCopy(path))
        expect(mine.ok && mine.value).toBe("someone's own file")
        expect(unchanged(oldCopy(path, " 2"), before)).toBe(true)
    })

    test("a store that is reading refuses the first write as locked, with no copy left; the next one goes through", () => {
        const path = copyOf("board.mage")
        const before = bytesOf(path)
        // Not openReadOnly: SQLite takes no lock for that one (immutable=1).
        const reader = keep(magerie.blobstore!.open(path), "a reader")
        reader.readManifest()   // its read stays open
        const s = keep(magerie.blobstore!.open(path), "opens")
        expect(s.saveTransaction!("begin"), "beside a reader").toBe("locked")
        expect(unchanged(path, before), "the file").toBe(true)
        expect(beside(path)).toEqual(["board.mage"])
        close(reader)
        expect(s.saveTransaction!("begin"), "once it is gone").toBe("ok")
        expect(s.saveTransaction!("commit")).toBe("ok")
        expect(unchanged(oldCopy(path), before), "the kept copy").toBe(true)
        expectBoard(s, "after the save")
    })

    test("a name too long for the ending is cut at a whole character", () => {
        const short = copyOf("board.mage")
        const before = bytesOf(short)
        // 245 bytes and ".mage": each é is two, so a cut by bytes alone would split one.
        const path = magerie.fs.join(magerie.fs.dirname(short), `a${"é".repeat(122)}.mage`)
        expect(magerie.fs.rename(short, path).ok, "renamed").toBe(true)
        const s = keep(magerie.blobstore!.open(path), "opens")
        expect(s.saveTransaction!("begin")).toBe("ok")
        expect(s.saveTransaction!("commit")).toBe("ok")
        const kept = beside(path).filter(n => n.includes("(old copy)"))
        expect(kept.length, "one copy").toBe(1)
        expect(/^aé+ \(old copy\)\.mage$/.test(kept[0]), `its name: ${kept[0]}`).toBe(true)
        expect(unchanged(magerie.fs.join(magerie.fs.dirname(path), kept[0]), before), "its bytes").toBe(true)
    })

    test("a draft's first write keeps no copy", () => {
        const path = copyOf("board.mage")
        const s = keep(magerie.blobstore!.open(path, false), "opens")
        expect(s.writeManifest(`{"name":"layout 1 board"}`)).toBe(true)
        expectBoard(s, "saved")
        expect(beside(path)).toEqual(["board.mage"])
    })

    test("a rolled-back first save leaves every asset readable", () => {
        const path = copyOf("board.mage")
        const s = keep(magerie.blobstore!.open(path), "opens")
        expect(s.begin()).toBe(true)
        expect(s.deleteAsset("render-big.mp4")).toBe(true)
        expect(s.rollback()).toBe(true)
        expectBoard(s, "rolled back")
    })

    test("the first write migrates it: the same assets and bytes, before and after a reopen", () => {
        const path = copyOf("board.mage")
        const ro = keep(magerie.blobstore!.openReadOnly(path), "opens read-only")
        const listed = listing(ro)
        close(ro)
        expect(listed.length, "liveness: the fixture lists its assets").toBe(4)

        const s = keep(magerie.blobstore!.open(path), "opens")
        expect(s.writeManifest(`{"name":"layout 1 board"}`), "the first write").toBe(true)
        expect(bytesOf(path)[63], "liveness: layout 2 now").toBe(2)
        expect(listing(s), "the asset rows").toEqual(listed)
        expectBoard(s, "migrated")
        close(s)

        // A later open finds layout 2, read-only and writable.
        const again = keep(magerie.blobstore!.openReadOnly(path), "reopens read-only")
        expect(listing(again), "the asset rows after a reopen").toEqual(listed)
        expectBoard(again, "reopened")
        close(again)
        const w = keep(magerie.blobstore!.open(path), "reopens writable")
        expectBoard(w, "reopened writable")
    })

    test("a migrated file takes writes, and a deleted asset's bytes leave the file", () => {
        const path = copyOf("board.mage")
        const s = keep(magerie.blobstore!.open(path), "opens")
        expect(s.writeManifest("{}"), "the first write migrates it").toBe(true)
        const sizeMigrated = fileSize(path)
        // Liveness: the migration gave back the old rows' pages.
        expect(sizeMigrated, "the migrated file holds the bytes once").toBeLessThan(BIG * 1.5)

        expect(s.begin()).toBe(true)
        expect(s.writeAsset("added.bin", "text", new Uint8Array([9, 8, 7]).buffer as ArrayBuffer)).toBe(true)
        expect(s.deleteAsset("render-big.mp4")).toBe(true)
        // The video's bytes stay while the second asset names them.
        expect(s.deleteAsset("importedImage-clip.mp4")).toBe(true)
        expect(s.commit()).toBe(true)
        expect(same(s.readAsset("added.bin"), new Uint8Array([9, 8, 7])), "the new asset").toBe(true)
        expect(same(s.readAsset("importedImage-clip-again.mp4"), mp4Bytes()), "the bytes another asset still names").toBe(true)
        expect(s.readAsset("render-big.mp4"), "the deleted asset").toBe(null)
        expect(sizeMigrated - fileSize(path), "the 1.5 MB blob's chunk rows left the file").toBeGreaterThan(BIG * 0.9)
    })

    test("a staging file cut off mid-stage migrates, and its half blob goes at the next save", () => {
        const path = copyOf("mid-stage.mage")
        const s = keep(magerie.blobstore!.open(path, false), "opens")
        expect(s.writeManifest("{}"), "the first write migrates it").toBe(true)
        expect(same(s.readAsset("importedImage-small.mp4"), mp4Bytes()), "the named asset").toBe(true)
        expect(s.listAssets().length, "nothing names the half blob").toBe(1)
        const sizeBefore = fileSize(path)
        expect(s.begin()).toBe(true)
        expect(s.commit()).toBe(true)
        // The 384 KB row no asset names: the save's sweep drops it, chunk rows and all.
        expect(sizeBefore - fileSize(path), "the half blob left the file").toBeGreaterThan(300 * 1024)
        expect(same(s.readAsset("importedImage-small.mp4"), mp4Bytes()), "the named asset stays").toBe(true)
    })

    test("a layout-1 store's bytes copy into a layout-2 store a piece at a time", () => {
        const source = keep(magerie.blobstore!.openReadOnly(copyOf("board.mage")), "the layout-1 source opens read-only")
        const destDir = magerie.fs.join(magerie.fs.tempDir, `magerie-migrate-v1-dest-${Date.now()}`)
        dirs.push(destDir)
        magerie.fs.mkdir(destDir, true)
        const dest = keep(magerie.blobstore!.create(magerie.fs.join(destDir, "dest.mage")), "the destination is created")
        // 256 KB pieces: six from the 1.5 MB row.
        magerie.blobstore!.setPrecopyChunkBytesForTests?.(256 * 1024)
        expect(dest.begin()).toBe(true)
        for (const id of ["render-big.mp4", "importedImage-clip.mp4", "note-empty.txt"]) {
            expect(dest.copyAssetFrom(source, id), `copies ${id}`).toBe(true)
        }
        expect(dest.commit()).toBe(true)
        expect(same(dest.readAsset("render-big.mp4"), bigBytes()), "the 1.5 MB blob").toBe(true)
        expect(same(dest.readAsset("importedImage-clip.mp4"), mp4Bytes()), "the video").toBe(true)
        expect(dest.readAsset("note-empty.txt")?.byteLength, "the empty blob").toBe(0)
    })

    test("a file from a later layout is refused, read-only and writable, and left as it was", () => {
        const path = copyOf("future-v3.mage")
        const before = magerie.fs.readFileBuffer(path)
        expect(magerie.blobstore!.openReadOnly(path), "read-only").toBe(null)
        expect(magerie.blobstore!.open(path), "writable").toBe(null)
        const after = magerie.fs.readFileBuffer(path)
        expect(before.ok && after.ok && same(after.value, new Uint8Array(before.value)), "the file is untouched").toBe(true)
        // Liveness: the same open takes a file it knows.
        keep(magerie.blobstore!.openReadOnly(copyOf("board.mage")), "a layout-1 file opens")
    })

    test("a newer Magerie's file says so, and a new document never replaces it", () => {
        const path = copyOf("future-v3.mage")
        const before = bytesOf(path)
        for (const opened of [openDocumentForEdit(path), openDocumentReadOnly(path)]) {
            expect(opened.ok).toBe(false)
            if (opened.ok) continue
            expect(opened.error.code).toBe("NEWER_VERSION")
            expect(opened.error.message).toBe(`"future-v3.mage" was made by a newer Magerie. Update this one to open it.`)
        }
        const made = createDocument(path, "empty")
        expect(made.ok).toBe(false)
        if (!made.ok) expect(made.error.code).toBe("NEWER_VERSION")
        expect(unchanged(path, before), "the file is untouched").toBe(true)
        // Liveness: a file that is no .mage at all is not called newer.
        expect(magerie.blobstore!.fromNewerVersion!(copyOf("board.mage"))).toBe(false)
        expect(magerie.blobstore!.fromNewerVersion!(repoPath(MP4))).toBe(false)
    })

    test("a manifest from a newer schema says so, and stays as it was", () => {
        const path = copyOf("board.mage")
        const s = keep(magerie.blobstore!.open(path, false), "opens")
        expect(s.writeManifest(`{"schemaVersion":"99.0.0","meta":{"name":"x"},"graph":{"nodes":[],"connections":[]}}`)).toBe(true)
        close(s)
        const before = bytesOf(path)
        const opened = openDocumentForEdit(path)
        expect(opened.ok).toBe(false)
        if (!opened.ok) expect(opened.error.code).toBe("NEWER_VERSION")
        expect(unchanged(path, before)).toBe(true)
    })
})
