// Finds `{ $asset: hash }` markers in packaged node params, at any depth.

import type { PackagedNode, PackagedSubgraph, AssetMarker } from "./types"

export function isAssetMarker(value: unknown): value is AssetMarker {
    return typeof value === "object" && value !== null && "$asset" in value
        && typeof (value as { $asset: unknown }).$asset === "string"
}

/** `path` is where the marker sits, e.g. `"layers[2].texture"`. */
export function walkAssetMarkers(
    value: unknown,
    visitor: (marker: AssetMarker, path: string) => void,
    path: string = "",
): void {
    if (value === null || value === undefined) return

    if (isAssetMarker(value)) {
        visitor(value, path)
        return
    }

    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            walkAssetMarkers(value[i], visitor, path ? `${path}[${i}]` : `[${i}]`)
        }
        return
    }

    if (typeof value === "object") {
        for (const key of Object.keys(value as Record<string, unknown>)) {
            const child = (value as Record<string, unknown>)[key]
            walkAssetMarkers(child, visitor, path ? `${path}.${key}` : key)
        }
    }
}

/** Params, and subgraph interiors recursively. */
export function walkNodeMarkers(
    node: PackagedNode,
    visitor: (marker: AssetMarker, nodeId: string, path: string) => void,
): void {
    walkAssetMarkers(node.params, (m, p) => visitor(m, node.id, p))
    if (node.subgraph) {
        walkSubgraphMarkers(node.subgraph, visitor)
    }
}

function walkSubgraphMarkers(
    subgraph: PackagedSubgraph,
    visitor: (marker: AssetMarker, nodeId: string, path: string) => void,
): void {
    for (const n of subgraph.nodes) {
        walkNodeMarkers(n, visitor)
    }
}

/**
 * `value` with every string that IS an old node id swapped for its new one,
 * deep, keys included: a param naming another node (a layer's filter, a
 * clip's signal graph, a Baker's filter list) follows the copy when that node
 * was copied too, and keeps naming the original when it was not (#894). Whole
 * values only, never a substring: a script's text that contains an id stays
 * as written. Node ids are UUIDs, so no other string matches. Unchanged
 * branches are returned as they are.
 */
export function remapNodeIdValues<T>(value: T, idMap: ReadonlyMap<string, string>): T {
    if (idMap.size === 0) return value
    if (typeof value === "string") return (idMap.get(value) ?? value) as T
    if (Array.isArray(value)) {
        let changed = false
        const out = value.map(v => {
            const next = remapNodeIdValues(v, idMap)
            if (next !== v) changed = true
            return next
        })
        return (changed ? out : value) as T
    }
    if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
        let changed = false
        const out: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            const key = idMap.get(k) ?? k
            const next = remapNodeIdValues(v, idMap)
            if (key !== k || next !== v) changed = true
            out[key] = next
        }
        return (changed ? out : value) as T
    }
    return value
}
