// Asset Ref → File Path resolution
//
// `params.assetRef` strings come in several flavors (embedded, mal,
// userLib, raw external path), routed by `parseAssetRefString` from
// `./serialize.ts`. This helper turns one into a real disk path for
// loaders that only know how to read from a file (chiefly
// `gpu.loadImageFromFile`).
//
// Embedded `assets/<id>` refs never reach this function: the Image
// node executor and ImageControl read embedded bytes via DocumentHandle.
// readAsset and pass them straight to `gpu.loadImageFromBytes`, with no
// disk detour. The remaining cases are MAL / User Library bundled blobs
// (which the registries extract to tempDir on demand) and raw external
// paths from legacy `.mage` files.

import { parseAssetRefString } from "../graph-model"
import type { AssetRefExtractors } from "./types"

/**
 * Resolve an asset ref string to a filesystem path that can be passed
 * to `loadImageFromFile`. Returns null when the ref points at a source
 * we have no extractor for, or when extraction itself failed.
 */
export function resolveAssetRefToPath(
    refStr: string,
    extractors: AssetRefExtractors,
): string | null {
    const ref = parseAssetRefString(refStr)
    if (!ref) return null

    switch (ref.kind) {
        case "mal":
            return extractors.extractMalBlob?.(ref.id) ?? null
        case "userLib":
            return extractors.extractUserLibBlob?.(ref.libId, ref.id) ?? null
        case "embedded":
            // Embedded refs are handled by the bytes path now (executor +
            // ImageControl). If callers still hand one to this resolver
            // there's nothing useful to return — they should switch to
            // `handle.readAsset` + `gpu.loadImageFromBytes`.
            return null
        case "external":
            return ref.path
        case "proxy":
            // Proxy support isn't wired yet — large-file proxy records
            // are a separate roadmap item.
            return null
    }
}

