// Addons — NativeStreamingDownloader adapter tests.
//
// Mocks magerie.http.download (the native binding) so we can verify the JS
// adapter's contract: sha pass-through, size-mismatch rejection, error mapping,
// progress forwarding, and cancel-before-start. The real native streaming /
// resume / hashing is verified separately (manual smoke against a live URL).

import { describe, describeIf, test, expect, beforeEach, afterEach, stubNative } from "./framework"
import { NativeStreamingDownloader } from "../src/addons"
import { getFS, hasNativeFS } from "../src/fs"
import type { FileSystemAPI } from "../src/fs"

declare const magerie: { http?: Record<string, unknown> } | undefined

const NATIVE = hasNativeFS() && typeof magerie !== "undefined" && !!magerie.http

interface DownloadCallbacks {
    onProgress?: (received: number, total: number) => void
    onComplete: (result: { ok: boolean; status: number; bytesWritten: number; sha256?: string; error?: string }) => void
}
type DownloadFn = (options: { url: string; destPath: string }, callbacks: DownloadCallbacks) => { cancel(): void }

describeIf(NATIVE, "addons/NativeStreamingDownloader", () => {
    let fs: FileSystemAPI
    let cacheDir: string
    let counter = 0

    beforeEach(() => {
        fs = getFS()
        cacheDir = fs.join(fs.tempDir, `magerie-native-dl-test-${Date.now()}-${counter++}`)
    })
    afterEach(async () => {
        await fs.deleteRecursive(cacheDir)
    })

    function mockDownload(fn: DownloadFn): void {
        stubNative(magerie!.http as Record<string, unknown>, "download", fn as unknown)
    }

    test("resolves with the native sha256 and forwards progress", async () => {
        const progress: number[] = []
        mockDownload((_options, cb) => {
            cb.onProgress?.(40, 100)
            cb.onProgress?.(100, 100)
            cb.onComplete({ ok: true, status: 200, bytesWritten: 100, sha256: "abc123" })
            return { cancel() {} }
        })
        const dl = new NativeStreamingDownloader(fs)
        const res = await dl.fetchToFile("http://x/f", fs.join(cacheDir, "a/f.bin"), 100, {
            onProgress: n => progress.push(n),
        })
        expect(res.sha256).toBe("abc123")
        expect(progress).toContain(40)
        expect(progress).toContain(100)
        // parent dir was created
        expect(await fs.exists(fs.join(cacheDir, "a"))).toBe(true)
    })

    test("rejects on size mismatch", async () => {
        mockDownload((_o, cb) => {
            cb.onComplete({ ok: true, status: 206, bytesWritten: 99, sha256: "x" })
            return { cancel() {} }
        })
        const dl = new NativeStreamingDownloader(fs)
        let err: Error | null = null
        try {
            await dl.fetchToFile("http://x/f", fs.join(cacheDir, "f.bin"), 100)
        } catch (e) {
            err = e as Error
        }
        expect(err !== null).toBe(true)
        expect(err!.message).toContain("size mismatch")
    })

    test("maps a native error to a rejection", async () => {
        mockDownload((_o, cb) => {
            cb.onComplete({ ok: false, status: 500, bytesWritten: 0, error: "boom" })
            return { cancel() {} }
        })
        const dl = new NativeStreamingDownloader(fs)
        let err: Error | null = null
        try {
            await dl.fetchToFile("http://x/f", fs.join(cacheDir, "f.bin"), 0)
        } catch (e) {
            err = e as Error
        }
        expect(err !== null).toBe(true)
        expect(err!.message).toContain("boom")
    })

    test("cancel-before-start rejects without invoking the binding", async () => {
        let called = false
        mockDownload((_o, _cb) => {
            called = true
            return { cancel() {} }
        })
        const dl = new NativeStreamingDownloader(fs)
        let err: Error | null = null
        try {
            await dl.fetchToFile("http://x/f", fs.join(cacheDir, "f.bin"), 0, { signal: { cancelled: true } })
        } catch (e) {
            err = e as Error
        }
        expect(err !== null).toBe(true)
        expect(err!.message).toContain("cancelled")
        expect(called).toBe(false)
    })
})
