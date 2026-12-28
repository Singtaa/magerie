// What an asset ref becomes in a clone. A saved `.mage` must be
// self-contained except for `mal:` refs (MAL ships with every install), so a
// clone from a User Library source translates each ref:
//
//   - `assets/<id>`               (embedded in the source library)
//                                 → `assets/<freshId>` + queue an
//                                   AssetTransfer that reads from the
//                                   action's registry.
//   - `userLib:<libId>|<id>`      (cross-library — same source library
//                                 by libId, or another userLib file)
//                                 → `assets/<freshId>` + queue an
//                                   AssetTransfer with `sourceLibId`
//                                   set so the host reads from the
//                                   right registry.
//   - `mal:<id>`                  → pass through verbatim (allowed).
//   - external path / proxy ref   → pass through (until the planned
//                                   Proxy mechanism for large assets).
//
// cloneBrush and cloneSubgraph route every `assetRef` / `previewThumbnail`
// through here, so the rule lives in one place.

import { generateAssetId } from "../document"
import type { AssetType } from "../document"
import { parseAssetRefString, assetRefFor } from "../assets"
import type { AssetTransfer, PortableRefResult } from "./types"

/** `type` is the destination AssetType: `importedImage` for an `assetRef`,
 *  `thumbnail` for a `previewThumbnail`. */
export function processPortableAssetRef(
    refStr: string | undefined | null,
    type: AssetType,
): PortableRefResult {
    if (!refStr) return { newRef: "", transfer: null }
    const parsed = parseAssetRefString(refStr)
    if (!parsed) return { newRef: refStr, transfer: null }

    switch (parsed.kind) {
        case "embedded": {
            const sourceAssetId = parsed.id
            const destAssetId = generateAssetId(type, extOf(sourceAssetId))
            return {
                newRef: assetRefFor(destAssetId),
                transfer: { sourceAssetId, destAssetId, type },
            }
        }
        case "userLib": {
            // Cross-library: embedded in the destination. The host reads
            // through `getUserLibrarySingletonByLibId(sourceLibId)`.
            const sourceAssetId = parsed.id
            const destAssetId = generateAssetId(type, extOf(sourceAssetId))
            return {
                newRef: assetRefFor(destAssetId),
                transfer: {
                    sourceAssetId,
                    destAssetId,
                    type,
                    sourceLibId: parsed.libId,
                },
            }
        }
        case "mal":
            // Every install resolves it.
            return { newRef: refStr, transfer: null }
        case "external":
        case "proxy":
            return { newRef: refStr, transfer: null }
    }
}

function extOf(assetId: string): string {
    const dot = assetId.lastIndexOf(".")
    return dot >= 0 ? assetId.slice(dot + 1) : "bin"
}
