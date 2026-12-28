// A store-to-store copy streams (#1081). A save moves every staged asset into
// the document with copyAssetFrom, and a staged video proxy can be a
// gigabyte: the copy must never hold the asset whole in memory, only one
// chunk at a time, and must land the same bytes, hash and original path.

import { describeIf, test, expect, afterEach } from "./framework"

const hasStore = typeof magerie !== "undefined" && !!magerie.blobstore?.create && !!magerie.blobstore.countedIoForTests

const MB = 1024 * 1024
// Three times the chunk ceiling, so "not the asset" is a real gap; no larger:
// each staged MB is written several times (#1158).
const SIZE = 12 * MB
const CHUNK_CEILING = 4 * MB

describeIf(hasStore, "a store-to-store copy streams (#1081)", () => {
    const paths: string[] = []
    afterEach(() => {
        magerie.blobstore!.countThreadIoForTests(false)
        for (const p of paths.splice(0)) {
            for (const s of ["", "-wal", "-shm", "-journal"]) if (magerie.fs!.exists(p + s)) magerie.fs!.delete(p + s)
        }
    })

    function store(name: string) {
        const path = `${magerie.fs!.tempDir}/copy-streams-${name}-${Date.now()}-${Math.floor(Math.random() * 1e9)}.mage`
        paths.push(path)
        const s = magerie.blobstore!.create(path)
        if (!s) throw new Error(`no store at ${path}`)
        return s
    }

    function bytes(n: number): ArrayBuffer {
        const a = new Uint8Array(n)
        for (let i = 0; i < n; i += 997) a[i] = (i * 31) & 255
        return a.buffer as ArrayBuffer
    }

    test("the copy holds one chunk, not the asset, and lands it whole", () => {
        const source = store("source")
        const dest = store("dest")
        try {
            const data = bytes(SIZE)
            expect(source.writeAsset("big.mov", "importedImage", data, "/Volumes/Footage/big.mov")).toBe(true)
            magerie.blobstore!.countThreadIoForTests(true)
            expect(dest.begin()).toBe(true)
            expect(dest.copyAssetFrom(source, "big.mov")).toBe(true)
            expect(dest.commit()).toBe(true)
            const io = magerie.blobstore!.countedIoForTests()
            magerie.blobstore!.countThreadIoForTests(false)
            // Liveness: the copy read the asset's bytes.
            expect(io.readBytes, "the copy read the whole asset").toBeGreaterThanOrEqual(SIZE)
            expect(io.largestRead, "no read held more than a chunk").toBeLessThanOrEqual(CHUNK_CEILING)

            const from = source.getAsset("big.mov")!
            const to = dest.getAsset("big.mov")
            expect(to?.hash, "the same hash").toBe(from.hash)
            expect(to?.size, "the same size").toBe(SIZE)
            expect(to?.originalPath, "the original path rides along").toBe("/Volumes/Footage/big.mov")
            const back = new Uint8Array(dest.readAsset("big.mov")!)
            const want = new Uint8Array(data)
            let same = back.length === want.length
            for (let i = 0; same && i < want.length; i += 997) same = back[i] === want[i]
            expect(same, "the same bytes").toBe(true)
        } finally {
            source.close()
            dest.close()
        }
    })

    test("a rolled-back copy leaves nothing, and a second id shares the blob", () => {
        const source = store("source")
        const dest = store("dest")
        try {
            expect(source.writeAsset("a.png", "importedImage", bytes(MB))).toBe(true)
            expect(dest.begin()).toBe(true)
            expect(dest.copyAssetFrom(source, "a.png")).toBe(true)
            // Liveness: inside the transaction the copy is there.
            expect(dest.hasAsset("a.png")).toBe(true)
            expect(dest.rollback()).toBe(true)
            expect(dest.hasAsset("a.png"), "rolled back").toBe(false)
            expect(dest.listAssets().length).toBe(0)

            expect(source.aliasAsset("b.png", "importedImage", "a.png")).toBe(true)
            expect(dest.copyAssetFrom(source, "a.png")).toBe(true)
            expect(dest.copyAssetFrom(source, "b.png")).toBe(true)
            expect(dest.getAsset("b.png")?.hash).toBe(dest.getAsset("a.png")?.hash)
            expect([...new Uint8Array(dest.readAsset("b.png")!)].slice(0, 4)).toEqual([...new Uint8Array(bytes(MB))].slice(0, 4))
        } finally {
            source.close()
            dest.close()
        }
    })
})
