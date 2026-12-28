// Addons — whole-file HTTP downloader (v0).
//
// Implements `Downloader` over the existing `magerie.http` binding, which is
// request/response only (no streaming, no resume, no incremental progress).
// Fine for the smallest models and for wiring the system end to end; it loads
// the whole file into one ArrayBuffer, so it is NOT suitable for ~1 GB models.
//
// The native streaming/resumable downloader (#343: net-new native work) replaces
// this behind the same `Downloader` interface — it will write to disk in chunks,
// hash during transfer, and resume partial files. Nothing else in the manager
// changes when it lands.

import type { FileSystemAPI } from "../fs"
import { mkdirp } from "./fsUtil"
import type { Downloader, DownloadOptions, DownloadResult } from "./types"

declare const magerie: { http?: { request: HttpRequestFn } } | undefined

type HttpRequestFn = (
    options: { url: string; method?: string; binaryResponse?: boolean; timeoutSeconds?: number },
    callback: (response: { ok: boolean; status: number; data?: ArrayBuffer; error?: string }) => void,
) => void

function httpGetBuffer(url: string): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
        if (typeof magerie === "undefined" || !magerie.http) {
            reject(new Error("magerie.http unavailable"))
            return
        }
        magerie.http.request({ url, method: "GET", binaryResponse: true, timeoutSeconds: 600 }, res => {
            if (!res.ok || !res.data) {
                reject(new Error(res.error || `HTTP ${res.status}`))
                return
            }
            resolve(res.data)
        })
    })
}

export class HttpDownloader implements Downloader {
    readonly resumable = false

    constructor(private readonly fs: FileSystemAPI) {}

    async fetchToFile(
        url: string,
        destPath: string,
        expectedBytes: number,
        opts?: DownloadOptions,
    ): Promise<DownloadResult> {
        if (opts?.signal?.cancelled) throw new Error("cancelled")
        const buf = await httpGetBuffer(url)
        if (opts?.signal?.cancelled) throw new Error("cancelled")
        if (expectedBytes > 0 && buf.byteLength !== expectedBytes) {
            throw new Error(`size mismatch: got ${buf.byteLength}, expected ${expectedBytes}`)
        }
        await mkdirp(this.fs, this.fs.dirname(destPath))
        const write = await this.fs.writeFileBuffer(destPath, buf)
        if (!write.ok) throw new Error(`write failed: ${write.error.message}`)
        // No incremental progress from whole-file HTTP; report completion.
        opts?.onProgress?.(buf.byteLength)
        return {}
    }
}
