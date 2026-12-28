// Shared by context/DocumentContext and app/ (callers above the provider), so
// both keep the one rule: a ref is returned only when the bytes were stored
// (an over-limit asset otherwise yields an `assets/<id>` naming nothing).
// Every embed stages (#1068, #1081): the bytes wait outside the file until
// the next save that still references them, so Don't Save leaves the file
// as it was.

import { generateAssetId } from "./types"
import { assetRefFor } from "../assets"
import type { DocumentHandle } from "./types"

/** Embed a file the person chose; its path is kept as the reimport hint.
 *  Null when it cannot be read OR cannot be stored. */
export function embedFileToHandle(handle: DocumentHandle | null, externalPath: string): string | null {
    return embedPath(handle, externalPath, externalPath)
}

/** Embed a file Magerie wrote itself (a render or bake output, a proxy, the
 *  clipboard image). Its path is scratch, so no reimport hint is kept. */
export function embedGeneratedFileToHandle(handle: DocumentHandle | null, path: string): string | null {
    return embedPath(handle, path, undefined)
}

function embedPath(handle: DocumentHandle | null, path: string, originalPath: string | undefined): string | null {
    if (!handle || typeof magerie === "undefined" || !magerie.fs) return null
    const result = magerie.fs.readFileBuffer(path)
    if (!result.ok) return null
    const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase()
    const assetId = generateAssetId("importedImage", ext)
    if (!handle.stageAsset(assetId, "importedImage", result.value, originalPath)) return null
    return assetRefFor(assetId)
}

/** embedGeneratedFileToHandle off the main thread (#1084 P2): what every
 *  render and bake hands its output over with. Resolves null when it cannot
 *  be stored. */
export function embedGeneratedFileAsync(handle: DocumentHandle | null, path: string): Promise<string | null> {
    if (!handle || typeof magerie === "undefined" || !magerie.fs) return Promise.resolve(null)
    const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase()
    const assetId = generateAssetId("importedImage", ext)
    return handle.stageFileAsync(assetId, "importedImage", path).then(ok => ok ? assetRefFor(assetId) : null)
}

/** embedFileToHandle off the main thread: a worker hashes and stages the file
 *  a chunk at a time, so a video the person pastes is never read whole into
 *  JS. Its path is kept as the reimport hint. Resolves null when it cannot be
 *  stored (unreadable, over MAX_ASSET_BYTES, a store failure). */
export function embedFileAsync(handle: DocumentHandle | null, externalPath: string): Promise<string | null> {
    if (!handle || typeof magerie === "undefined" || !magerie.fs) return Promise.resolve(null)
    const ext = externalPath.slice(externalPath.lastIndexOf(".") + 1).toLowerCase()
    const assetId = generateAssetId("importedImage", ext)
    return handle.stageFileAsync(assetId, "importedImage", externalPath, externalPath).then(ok => ok ? assetRefFor(assetId) : null)
}

/** Embed an in-memory buffer. Null when it cannot be stored. */
export function embedBufferToHandle(
    handle: DocumentHandle | null,
    data: ArrayBuffer,
    extension: string,
): string | null {
    if (!handle) return null
    const assetId = generateAssetId("importedImage", extension.toLowerCase())
    if (!handle.stageAsset(assetId, "importedImage", data)) return null
    return assetRefFor(assetId)
}
