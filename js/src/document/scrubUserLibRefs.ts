// A saved `.mage` depends only on itself (`assets/<id>`) and MAL (`mal:<id>`).
// A `userLib:` ref breaks on another machine or once the library file is
// renamed or deleted, so `DocumentHandle.save()` clears any here, loudly:
// params to "", `instanceOf` to undefined (rendered as a placeholder).

import type { DocumentGraph, AnyDocumentNode } from "./types"

/** In place. Returns the cleared count, for one summary warning. */
export function scrubUserLibRefs(graph: DocumentGraph): number {
    let cleared = 0
    if (graph.nodes) {
        for (const node of graph.nodes as AnyDocumentNode[]) {
            cleared += scrubNode(node)
        }
    }
    return cleared
}

const REF_PARAM_KEYS = ["assetRef", "previewThumbnail"] as const

function scrubNode(node: AnyDocumentNode): number {
    let cleared = 0
    const nodeId = (node as { id?: string }).id ?? "?"

    const params = (node as unknown as { params?: Record<string, unknown> }).params
    if (params) {
        for (const key of REF_PARAM_KEYS) {
            const v = params[key]
            if (typeof v === "string" && v.startsWith("userLib:")) {
                console.warn(
                    `[scrubUserLibRefs] cleared userLib ref on node "${nodeId}".${key}: "${v}". ` +
                    `Saved .mage docs must not depend on User Library files.`,
                )
                params[key] = ""
                cleared++
            }
        }
    }

    const instanceOf = (node as { instanceOf?: string }).instanceOf
    if (typeof instanceOf === "string" && instanceOf.startsWith("userLib:")) {
        console.warn(
            `[scrubUserLibRefs] cleared userLib instanceOf on node "${nodeId}": "${instanceOf}".`,
        )
        ;(node as { instanceOf?: string }).instanceOf = undefined
        cleared++
    }

    const sidecar = (node as { subgraph?: { nodes?: AnyDocumentNode[] } }).subgraph
    if (sidecar?.nodes) {
        for (const child of sidecar.nodes) {
            cleared += scrubNode(child)
        }
    }
    return cleared
}
