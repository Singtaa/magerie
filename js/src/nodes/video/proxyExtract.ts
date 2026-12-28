// Embedded media extraction: a legacy in-doc proxy (VideoProxyParams.proxyRef,
// an assets/<id> ref, from before proxies moved to the OS cache, #1086) and
// baked mattes and posters. The native playback engine
// only takes file paths, so on first use we extract the embedded bytes to a
// transient temp file and hand the engine that path. The write is guarded by a
// module-level Map (per doc-session) plus an fs.exists check, so it runs once
// per proxy per session - acceptable at doc-open - unless the temp file goes
// away under the session (the OS cleans its temp folder), when the next use
// writes it again rather than hand the engine a dead path (#819). The bytes go
// to a part file renamed into place, so a write cut short (a crash, a full
// disk) is never the file a later use or session adopts (#901).
//
// This lives in nodes/video (NOT the js/src/video leaf) because it touches
// magerie.fs. The temp path is NEVER stored in params (asset-ref invariant).

/** Extracted temp path per proxyRef, for this doc-session. */
const extractedByRef = new Map<string, string>()

/** FNV-1a over the ref string - a stable, collision-resistant temp filename. */
function hashRef(ref: string): string {
    let h = 2166136261 >>> 0
    for (let i = 0; i < ref.length; i++) {
        h ^= ref.charCodeAt(i)
        h = Math.imul(h, 16777619) >>> 0
    }
    return h.toString(16).padStart(8, "0")
}

/** Resolve an embedded asset ref (video proxy OR audio source) to a playable
 *  temp file path, extracting the bytes on first use. `extension` gives the temp
 *  file a suffix the native decoder recognizes (".mp4" for proxies, ".m4a"/
 *  ".mp3" for audio). Returns undefined on any failure. (#415 rev) */
export function ensureAssetExtracted(
    readAsset: (ref: string) => ArrayBuffer | null,
    assetRef: string,
    extension: string,
): string | undefined {
    if (!assetRef) return undefined
    const cacheKey = `${assetRef}|${extension}`
    const fs = magerie.fs
    if (!fs) return undefined
    const cached = extractedByRef.get(cacheKey)
    if (cached && fs.exists(cached)) return cached

    const dir = fs.join(fs.tempDir, "magerie-video-proxies")
    const path = fs.join(dir, `${hashRef(cacheKey)}${extension}`)
    if (fs.exists(path)) {
        extractedByRef.set(cacheKey, path)
        return path
    }
    const bytes = readAsset(assetRef)
    if (!bytes) return undefined
    fs.mkdir(dir, true)
    // Keeps the extension: the name is only ever renamed, never decoded.
    const part = fs.join(dir, `${hashRef(cacheKey)}.part${extension}`)
    if (!fs.writeFileBuffer(part, bytes).ok || !fs.rename(part, path).ok) return undefined
    extractedByRef.set(cacheKey, path)
    return path
}

/** Video-proxy specialization (extracts with an .mp4 suffix). */
export function ensureProxyExtracted(
    readAsset: (ref: string) => ArrayBuffer | null,
    proxyRef: string,
): string | undefined {
    return ensureAssetExtracted(readAsset, proxyRef, ".mp4")
}
