// In-document assets extract to temp files once per session (#819).
//
// ensureAssetExtracted (proxies, frozen clips, baked video, embedded audio)
// writes an asset's bytes to a temp file on first use and caches the path for
// the session. The cache used to be trusted without a look at the file, so
// once the OS cleaned its temp folder under a long session every descriptor
// built after that carried a dead path: the Mac engine then showed nothing for
// the clip. A cache hit now checks the file is still there and writes it again
// when it is not. A file found at the path is adopted, so it must never be a
// write cut short (#901).

import { describe, test, expect, skip, stubNative, missing } from "./framework"
import { ensureAssetExtracted } from "../src/nodes"

function freshRef(): string {
    return `assets/test-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

describe("ensureAssetExtracted keeps its temp file", () => {
    test("a second use reads the cache without reading the asset again", () => {
        if (!magerie.fs) return skip(missing("fs"))
        const bytes = new Uint8Array([1, 2, 3, 4]).buffer
        let reads = 0
        const readAsset = () => { reads++; return bytes }
        const ref = freshRef()
        const first = ensureAssetExtracted(readAsset, ref, ".mp4")
        expect(first !== undefined && magerie.fs.exists(first)).toBe(true)
        expect(reads).toBe(1)
        expect(ensureAssetExtracted(readAsset, ref, ".mp4")).toBe(first)
        expect(reads).toBe(1)
        magerie.fs.delete(first!)
    })

    test("a temp file deleted under the session is written again, at the same path", () => {
        if (!magerie.fs) return skip(missing("fs"))
        const bytes = new Uint8Array([5, 6, 7, 8]).buffer
        let reads = 0
        const readAsset = () => { reads++; return bytes }
        const ref = freshRef()
        const first = ensureAssetExtracted(readAsset, ref, ".mp4")
        expect(first !== undefined).toBe(true)
        // The OS cleaning its temp folder.
        expect(magerie.fs.delete(first!).ok).toBe(true)
        expect(magerie.fs.exists(first!)).toBe(false)
        const second = ensureAssetExtracted(readAsset, ref, ".mp4")
        expect(second).toBe(first)
        expect(magerie.fs.exists(second!)).toBe(true)
        expect(reads).toBe(2)
        magerie.fs.delete(second!)
    })

    test("a write cut short is never adopted: the next use writes it whole (#901)", () => {
        if (!magerie.fs) return skip(missing("fs"))
        const bytes = new Uint8Array(4096).map((_, i) => i & 255).buffer
        const ref = freshRef()
        // A crash or a full disk partway through the extraction: the first
        // write puts down 100 bytes and fails.
        const fs = magerie.fs
        const write = fs.writeFileBuffer.bind(fs)
        let cuts = 0
        stubNative(fs, "writeFileBuffer", ((p: string, content: ArrayBuffer) => {
            if (cuts > 0 || !p.endsWith(".mp4")) return write(p, content)
            cuts++
            write(p, content.slice(0, 100))
            return { ok: false, error: { code: "EIO", message: "cut short (test)", path: p } }
        }) as typeof fs.writeFileBuffer)
        expect(ensureAssetExtracted(() => bytes, ref, ".mp4")).toBe(undefined)
        expect(cuts).toBe(1)
        const path = ensureAssetExtracted(() => bytes, ref, ".mp4")
        expect(path !== undefined).toBe(true)
        const got = magerie.fs.readFileBuffer(path!)
        expect(got.ok ? new Uint8Array(got.value) : null).toEqual(new Uint8Array(bytes))
        magerie.fs.delete(path!)
    })
})
