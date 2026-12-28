// Addons — native streaming/resumable downloader.
//
// Implements `Downloader` over the native `magerie.http.download` binding, which
// streams to disk in chunks, hashes during transfer, resumes partial files via
// HTTP Range, and reports incremental progress. This is the production path for
// large model files (the whole-file HttpDownloader loads everything into one
// ArrayBuffer and is unsuitable for ~1 GB models). See #343.

import type { FileSystemAPI } from "../fs"
import { mkdirp } from "./fsUtil"
import type { Downloader, DownloadOptions, DownloadResult } from "./types"

interface NativeDownloadResult {
    ok: boolean
    status: number
    bytesWritten: number
    sha256?: string
    error?: string
}

type HttpDownloadFn = (
    options: { url: string; destPath: string; resume?: boolean; timeoutSeconds?: number; headers?: Record<string, string> },
    callbacks: { onProgress?: (received: number, total: number) => void; onComplete: (result: NativeDownloadResult) => void },
) => { cancel(): void }

declare const magerie: { http?: { download?: HttpDownloadFn } } | undefined

/** True if the native streaming download binding is present. */
export function hasNativeDownloader(): boolean {
    return typeof magerie !== "undefined" && !!magerie.http && typeof magerie.http.download === "function"
}

export class NativeStreamingDownloader implements Downloader {
    readonly resumable = true

    constructor(private readonly fs: FileSystemAPI, private readonly resume = true) {}

    async fetchToFile(
        url: string,
        destPath: string,
        expectedBytes: number,
        opts?: DownloadOptions,
    ): Promise<DownloadResult> {
        if (!hasNativeDownloader()) throw new Error("magerie.http.download unavailable")
        if (opts?.signal?.cancelled) throw new Error("cancelled")
        // The native sink does not create parent dirs; ensure them here.
        await mkdirp(this.fs, this.fs.dirname(destPath))

        return new Promise<DownloadResult>((resolve, reject) => {
            let settled = false
            const handle = magerie!.http!.download!(
                { url, destPath, resume: this.resume },
                {
                    onProgress: opts?.onProgress ? received => opts.onProgress!(received) : undefined,
                    onComplete: res => {
                        settled = true
                        if (!res.ok) {
                            reject(new Error(res.error || `HTTP ${res.status}`))
                            return
                        }
                        if (expectedBytes > 0 && res.bytesWritten !== expectedBytes) {
                            reject(new Error(`size mismatch: got ${res.bytesWritten}, expected ${expectedBytes}`))
                            return
                        }
                        resolve({ sha256: res.sha256 })
                    },
                },
            )
            // Bridge the plain CancelSignal to the native cancel handle: the
            // signal has no flip event, so poll it until the download settles.
            const signal = opts?.signal
            if (signal) {
                const poll = () => {
                    if (settled) return
                    if (signal.cancelled) {
                        handle.cancel()
                        return
                    }
                    setTimeout(poll, 150)
                }
                setTimeout(poll, 150)
            }
        })
    }
}
