// A failed asset write must be impossible to miss.
//
// Found while measuring gigabyte-scale documents (2026-09-16): an asset over
// SQLITE_MAX_LENGTH - the vendored default 1,000,000,000 bytes, not overridden -
// could not be stored, and NOTHING said so. `BlobStore::WriteAsset` returned
// false, the QuickJS binding forwarded that false correctly, and then
// `DocumentHandle.writeAsset` threw it away:
//
//     const ok = this._store.writeAsset(normId, type, data, originalPath)
//     if (!ok) return          // <- the whole report, discarded
//
// It returned `void`, so no caller could even ask. `DocumentContext.embedFile`
// then handed back a perfectly good-looking `assets/<id>` string for bytes that
// were never written, and a node was created around a ref that resolves to
// nothing. Silent loss of a user's file.
//
// "Audio is always embedded" made it reachable: a long enough
// uncompressed file - a 3 hour WAV is about 1.8 GB - crosses the limit.
//
// Measured before the fix: 900,000,000 bytes round-tripped; 1,000,000,001 and
// 1,200,000,000 both "wrote" with no complaint and read back NULL.

import { describe, test, expect } from "./framework"
import {
    createDocument,
    embedBufferToHandle,
    MAX_ASSET_BYTES,
    isAssetTooLarge,
    assetTooLargeMessage,
} from "../src/document"

function makeDoc(tag: string) {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-asset-write-test")
    magerie.fs.mkdir(dir, true)
    const created = createDocument(magerie.fs.join(dir, `${tag}-${Date.now()}.mage`), tag)
    if (!created.ok) throw new Error(`createDocument: ${created.error.message}`)
    return created.value
}

describe("the asset size limit is named, not discovered", () => {
    test("MAX_ASSET_BYTES is SQLite's limit, not a number we invented", () => {
        // SQLITE_MAX_LENGTH's compile-time default. If someone raises it in the
        // amalgamation or via a define, this constant has to move with it or
        // the guard starts refusing writes the store would have accepted.
        expect(MAX_ASSET_BYTES).toBe(1_000_000_000)
    })

    test("the predicate is exact at the boundary", () => {
        expect(isAssetTooLarge(MAX_ASSET_BYTES - 1)).toBe(false)
        expect(isAssetTooLarge(MAX_ASSET_BYTES)).toBe(false)      // measured: 900MB and 1e9 both fine
        expect(isAssetTooLarge(MAX_ASSET_BYTES + 1)).toBe(true)   // measured: this one vanished
        expect(isAssetTooLarge(0)).toBe(false)
    })

    test("the message names the size and the limit, so the user can act", () => {
        const m = assetTooLargeMessage(1_200_000_000)
        // Not a bare "failed": a person seeing this has to know what to do.
        expect(m.includes("1.2 GB")).toBe(true)
        expect(m.includes("954 MB")).toBe(true)
    })
})

describe("writeAsset reports failure instead of swallowing it", () => {
    test("an over-limit write returns false and stores nothing", () => {
        const h = makeDoc("too-big")
        try {
            // Exactly one byte past the limit - the cheapest allocation that
            // still exercises the real path rather than the predicate alone.
            const data = new Uint8Array(MAX_ASSET_BYTES + 1)
            data[0] = 1
            const ok = h.writeAsset("huge.bin", "importedImage", data.buffer)
            expect(ok).toBe(false)
            // And it really is not there - the half that made this silent.
            expect(h.readAsset("huge.bin")).toBeNull()
            // The document must not claim an asset it does not hold.
            expect(h.document.assets.some(a => a.id === "huge.bin")).toBe(false)
        } finally {
            h.close()
        }
    })

    test("THE CONTROL: a normal write returns true and round-trips", () => {
        // Without this the case above passes if writeAsset returned false for
        // everything, which would break every document instead.
        const h = makeDoc("normal")
        try {
            const data = new Uint8Array([1, 2, 3, 4, 5])
            expect(h.writeAsset("fine.bin", "importedImage", data.buffer)).toBe(true)
            expect(h.readAsset("fine.bin")!.byteLength).toBe(5)
            expect(h.document.assets.some(a => a.id === "fine.bin")).toBe(true)
        } finally {
            h.close()
        }
    })

    test("a large-but-legal asset still stores: the guard is a cliff edge, not a cap", () => {
        // The document may be gigabytes. The limit is on ONE
        // asset, and this pins that a big legal asset is unaffected.
        const h = makeDoc("legal-large")
        try {
            const data = new Uint8Array(16 * 1024 * 1024)   // 16 MB, written as small as a big asset reads (#1158)
            data[data.length - 1] = 7
            expect(h.writeAsset("big-but-fine.bin", "importedImage", data.buffer)).toBe(true)
            expect(h.readAsset("big-but-fine.bin")!.byteLength).toBe(data.length)
        } finally {
            h.close()
        }
    })
})

describe("embedFile / embedBuffer refuse to hand back a ref for bytes that were not written", () => {
    // These are the functions every drop and paste path goes through, and they
    // return `string | null`. Returning the ref regardless of whether the write
    // landed is what turned a store failure into a node built around nothing.

    test("embedBuffer returns null when the write fails", () => {
        const h = makeDoc("embed-buffer")
        try {
            const data = new Uint8Array(MAX_ASSET_BYTES + 1)
            // Exercised through the same helper DocumentContext uses, so the
            // context and the runtime twin cannot drift.
            const ref = embedBufferToHandle(h, data.buffer, "wav")
            expect(ref).toBeNull()
        } finally {
            h.close()
        }
    })

    test("THE CONTROL: embedBuffer returns a resolvable ref for a normal buffer", () => {
        const h = makeDoc("embed-buffer-ok")
        try {
            const ref = embedBufferToHandle(h, new Uint8Array([9, 9, 9]).buffer, "png")
            expect(ref !== null).toBe(true)
            expect(h.readAsset(ref!)!.byteLength).toBe(3)
        } finally {
            h.close()
        }
    })
})
