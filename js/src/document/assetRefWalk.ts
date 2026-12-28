// A node names blobs by string: `assets/<id>` (this document's BlobStore) or
// `userLib:<libId>|<id>` (a User Library file). They sit in node params at
// any depth and under any key, in a subgraph's interior (stored sidecar,
// nested to any level), and in each subgraph's own Action Bar (a User Library
// brush slot's snapshot keeps its shape and grain there).
//
// Every path that moves nodes between blobstores walks here (User Library
// subgraph drop in cloning/cloneSubgraph.ts, cross-document paste in
// node-graph/crossDocAssets.ts); the save GC (assetReachability.ts) reads the
// same strings.
//
// No allow-list of keys: a node type that stores a ref under a new key is
// still found. Typed AssetRef objects (`{ kind, id }`, a slot's identity) are
// not strings and are not visited; a slot's `presetId` is visited (it can be
// `userLib:`), so a visitor that rewrites refs must leave Action Bar
// `userLib:` strings alone (they name a brush, not a blob).

import { assetIdFromRef, isEmbeddedAssetRef } from "../assets"
import type { AssetRefNode, AssetRefSite, AssetRefVisitor } from "./types"

const USER_LIB_PREFIX = "userLib:"

function isAssetRefString(value: string): boolean {
    return isEmbeddedAssetRef(value) || value.startsWith(USER_LIB_PREFIX)
}

/** Writes only a changed string, so a read-only visit never touches its
 *  input, frozen or not; a rewriting visit mutates in place, so callers
 *  deep-clone first. */
export function mapAssetRefStrings(
    value: unknown,
    site: AssetRefSite,
    visit: AssetRefVisitor,
): void {
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            const v = value[i]
            if (typeof v === "string") {
                if (isAssetRefString(v)) {
                    const next = visit(v, site, String(i))
                    if (next !== v) value[i] = next
                }
            } else {
                mapAssetRefStrings(v, site, visit)
            }
        }
        return
    }
    if (value === null || typeof value !== "object") return
    const obj = value as Record<string, unknown>
    for (const key of Object.keys(obj)) {
        const v = obj[key]
        if (typeof v === "string") {
            if (isAssetRefString(v)) {
                const next = visit(v, site, key)
                if (next !== v) obj[key] = next
            }
        } else {
            mapAssetRefStrings(v, site, visit)
        }
    }
}

/** Params, sidecar interiors (recursively) and each sidecar's Action Bar.
 *  Mutates in place, like `mapAssetRefStrings`. */
export function mapNodeAssetRefs(nodes: readonly AssetRefNode[], visit: AssetRefVisitor): void {
    for (const node of nodes) {
        if (node.params !== undefined) mapAssetRefStrings(node.params, "param", visit)
        const sidecar = node.subgraph as { nodes?: unknown; actionBar?: unknown } | undefined
        if (!sidecar || typeof sidecar !== "object") continue
        if (Array.isArray(sidecar.nodes)) mapNodeAssetRefs(sidecar.nodes as AssetRefNode[], visit)
        if (sidecar.actionBar !== undefined) mapAssetRefStrings(sidecar.actionBar, "actionBar", visit)
    }
}

export function collectEmbeddedAssetIds(nodes: readonly AssetRefNode[]): Set<string> {
    const ids = new Set<string>()
    mapNodeAssetRefs(nodes, ref => {
        const id = assetIdFromRef(ref)
        if (id) ids.add(id)
        return ref
    })
    return ids
}
