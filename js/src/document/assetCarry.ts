// An `assets/<id>` ref means something only in its own document, and
// copy/paste can cross documents (File > Open in place keeps the clipboard
// and closes the source first). So a copy reads the bytes of every embedded
// ref (assetRefWalk.ts), and a paste into a DIFFERENT document stages them
// under fresh ids and rewrites the refs.
//
// A large asset (a video held in the document) is never read into JS: given
// an `extract`, the copy asks for a file holding its bytes, written on a
// worker (the OS video cache's copy, which a Video node already has for
// playback), and the paste stages that file on a worker too.
//
// Painted layers and Flipbook frames are found by asset name, not ref, and
// travel by the clonePaintedTextures GPU clone.

import { generateAssetId } from "./types"
import { assetIdFromRef, assetRefFor } from "../assets"
import type { AssetType, AssetReference, AssetLocation, AssetCarryDestination, AssetCarrySource, CarriedAssets, CarriedFile, AssetRefNode } from "./types"
import { collectEmbeddedAssetIds, mapNodeAssetRefs } from "./assetRefWalk"

/** Bigger than this, an asset travels as a file (`extract`), not JS bytes. */
const CARRY_IN_JS_MAX_BYTES = 8 * 1024 * 1024

/** A ref whose blob is missing is skipped: it already dangled. `extract`
 *  writes a large asset's bytes to a file off the main thread. */
export function carryNodeAssets(
    nodes: readonly AssetRefNode[],
    source: AssetCarrySource,
    extract?: (at: AssetLocation) => Promise<string>,
): CarriedAssets {
    const types = new Map(source.document.assets.map(a => [a.id, a.type]))
    const blobs = new Map<string, { data: ArrayBuffer; type: AssetType }>()
    const files = new Map<string, CarriedFile>()
    for (const id of collectEmbeddedAssetIds(nodes)) {
        const type = types.get(id) ?? "importedImage"
        const at = extract ? source.locateAsset?.(id) ?? null : null
        if (extract && at && (at.size ?? 0) > CARRY_IN_JS_MAX_BYTES) {
            files.set(id, { type, hash: at.hash, path: extract(at) })
            continue
        }
        const data = source.readAsset(id)
        if (data) blobs.set(id, { data, type })
    }
    return { source, blobs, files }
}

/** Rewrites `nodes` in place. A no-op into the source document. `landed`:
 *  the refs rewritten. `ready`: null when every one landed at once, else
 *  whether the carried files were staged (false: one is gone), which the
 *  nodes must wait for. */
export function landCarriedAssets(
    nodes: readonly AssetRefNode[],
    carried: CarriedAssets,
    dest: AssetCarryDestination,
): { landed: number; ready: Promise<boolean> | null } {
    if (dest === carried.source || (carried.blobs.size === 0 && carried.files.size === 0)) return { landed: 0, ready: null }
    const landed = new Map<string, string>()
    const staging: Promise<boolean>[] = []
    mapNodeAssetRefs(nodes, ref => {
        const sourceId = assetIdFromRef(ref)
        if (!sourceId) return ref
        const done = landed.get(sourceId)
        if (done) return done
        const file = carried.files.get(sourceId)
        if (file && dest.stageFileAsync) {
            const destId = generateAssetId(file.type, extensionOf(sourceId))
            staging.push(file.path.then(path => path ? dest.stageFileAsync!(destId, file.type, path) : false))
            const next = assetRefFor(destId)
            landed.set(sourceId, next)
            return next
        }
        const blob = carried.blobs.get(sourceId)
        if (!blob) return ref
        const destId = generateAssetId(blob.type, extensionOf(sourceId))
        // Staged like any paste (#1081): the file changes at the next save.
        if (!dest.stageAsset(destId, blob.type, blob.data)) return ref
        const next = assetRefFor(destId)
        landed.set(sourceId, next)
        return next
    })
    return { landed: landed.size, ready: staging.length > 0 ? Promise.all(staging).then(oks => oks.every(Boolean)) : null }
}

function extensionOf(assetId: string): string {
    const dot = assetId.lastIndexOf(".")
    return dot >= 0 ? assetId.slice(dot + 1) : "bin"
}
