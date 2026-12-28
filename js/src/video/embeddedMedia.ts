// A video the document holds (the Video node), played from the OS video
// cache. The engines take only paths, so the bytes are written out of the
// .mage once per machine by a worker, a chunk at a time, under a key that is
// their SHA-256 ("e-<hash>", src/core/video/ProxyCache.h ExtractEmbedded):
// never stale, shared by every document holding the same bytes, trimmed with
// the proxies. JS never holds the video.

import type { EmbeddedMediaLocation } from "./types"

function videoBinding(): typeof magerie.video | undefined {
    return typeof magerie !== "undefined" ? magerie.video : undefined
}

/** The cache key of the bytes with this SHA-256: keep it in a trim. */
export function embeddedMediaKey(hash: string): string {
    return hash ? `e-${hash}` : ""
}

/** The cached file for these bytes, or "" (not written out yet). Two stats. */
function findEmbeddedMedia(hash: string): string {
    const key = embeddedMediaKey(hash)
    if (!key) return ""
    return videoBinding()?.findProxyByKey?.(key, "") ?? ""
}

const extracting = new Map<string, Promise<string>>()

/** The playable path of an embedded video: the cached file, or one written
 *  out now on a worker (every ask for the same bytes joins it). "" when it
 *  cannot be: no such asset, other bytes, no binding. */
export function embeddedMediaPath(at: EmbeddedMediaLocation): Promise<string> {
    if (!at.hash) return Promise.resolve("")
    const hit = findEmbeddedMedia(at.hash)
    if (hit) return Promise.resolve(hit)
    const running = extracting.get(at.hash)
    if (running) return running
    const video = videoBinding()
    if (!video?.extractEmbedded) return Promise.resolve("")
    const job = new Promise<string>((resolve) => {
        video.extractEmbedded!(at.path, at.id, at.hash, (path) => {
            extracting.delete(at.hash)
            resolve(path)
        })
    })
    extracting.set(at.hash, job)
    return job
}
