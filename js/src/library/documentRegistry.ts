// Document Asset Registry
//
// A LibraryRegistry backed by the live working document rather than a
// separate .mage file. Lets the Omni "Library" tab (and, in Phase 3, the
// Brush picker) surface the current document's *exported* assets through
// the same contract MAL and User Library implement.
//
// Two inputs:
//   - the live Board (structure — what's exported, how brushes wire to
//     their shape Images), and
//   - the document's DocumentHandle (blob bytes for thumbnails / shape
//     textures). The handle is null for a brand-new unsaved draft, in
//     which case blob reads return null and thumbnails fall back to live
//     previews / icons.
//
// Unlike MAL / User Library (loaded once from a file, stable for the app
// lifetime), this registry mirrors mutable editor state. Callers rebuild
// it when the document's asset surface changes; it owns no resources and
// `close()` is a no-op — the DocumentHandle belongs to the app shell.
//
// `list()` is powered by `scanAssets`, so it's export-gated and respects
// the subgraph re-export membrane — the same "what this document
// publishes" rule the brush picker adopts in Phase 3.

import type { DocumentHandle } from "../document"
import type { Board, Connection, GraphNode } from "../graph-model"
import { forEachNodeDeep } from "../graph-model"
import { scanAssets } from "../board"
import { extractBlobToTemp, findBrushShapeBlobId, findBrushGrainBlobId } from "./blobExtraction"
import type { LibraryAssetMeta, LibraryAssetType, LibraryRegistry } from "./types"

/** Temp subdir for extracted doc blobs — kept distinct from MAL / User
 *  Library so same-id blobs across sources don't stomp each other. */
const TEMP_SUBDIR = "magerie-doc"

interface StoredSubgraph {
    nodes?: unknown
    connections?: unknown
}

/**
 * Index every node by id and collect every connection across the document
 * tree, subgraph interiors included. This lets `getNode` /
 * `getBrushShapePath` resolve assets that `scanAssets` surfaces from nested
 * subgraphs (via the re-export membrane), not just top-level ones. Node ids
 * are unique across the tree, so the order connections land in is free.
 */
function walkTree(
    nodes: readonly GraphNode[],
    connections: readonly Connection[],
    nodesById: Map<string, GraphNode>,
    allConnections: Connection[],
): void {
    allConnections.push(...connections)
    forEachNodeDeep(nodes, node => {
        if (!nodesById.has(node.id)) nodesById.set(node.id, node)
        const inner = (node as { subgraph?: StoredSubgraph }).subgraph
        if (inner && Array.isArray(inner.nodes) && Array.isArray(inner.connections)) {
            allConnections.push(...(inner.connections as Connection[]))
        }
    })
}

export function buildDocumentAssetRegistry(
    board: Board,
    handle: DocumentHandle | null,
): LibraryRegistry {
    const nodesById = new Map<string, GraphNode>()
    const allConnections: Connection[] = []
    walkTree(board.nodes, board.connections, nodesById, allConnections)

    const metas: LibraryAssetMeta[] = scanAssets(board).map(a => ({
        id: a.id,
        type: a.type,
        label: a.label,
    }))
    const brushes: GraphNode[] = []
    for (const meta of metas) {
        if (meta.type !== "brush") continue
        const node = nodesById.get(meta.id)
        if (node) brushes.push(node)
    }

    const allNodes = Array.from(nodesById.values())

    // Per-instance cache; a fresh registry (new document state) starts empty.
    const tempPathCache = new Map<string, string>()
    const tempFilenameForBlob = (blobId: string): string => blobId

    const extract = (blobId: string): string | null => {
        if (!handle) return null
        return extractBlobToTemp(blobId, {
            handle,
            cache: tempPathCache,
            subdir: TEMP_SUBDIR,
            fileNameStrategy: tempFilenameForBlob,
        })
    }

    return {
        sourcePath: handle?.documentPath ?? "(document)",

        list(): LibraryAssetMeta[] {
            return metas.slice()
        },

        listByType(type: LibraryAssetType): LibraryAssetMeta[] {
            return metas.filter(m => m.type === type)
        },

        getMeta(id: string): LibraryAssetMeta | null {
            return metas.find(m => m.id === id) ?? null
        },

        getNode(id: string): GraphNode | null {
            return nodesById.get(id) ?? null
        },

        getAllBrushes(): GraphNode[] {
            return brushes.slice()
        },

        getAllNodes(): readonly GraphNode[] {
            return allNodes
        },

        getAllConnections(): readonly Connection[] {
            return allConnections
        },

        readBlob(blobId: string): ArrayBuffer | null {
            return handle?.readAsset(blobId) ?? null
        },

        extractBlobToTemp(blobId: string): string | null {
            return extract(blobId)
        },

        getBrushShapePath(brushId: string): string | null {
            const blobId = findBrushShapeBlobId(brushId, allConnections, nodesById)
            if (!blobId) return null
            return extract(blobId)
        },

        getBrushGrainPath(brushId: string): string | null {
            const blobId = findBrushGrainBlobId(brushId, allConnections, nodesById)
            if (!blobId) return null
            return extract(blobId)
        },

        has(id: string): boolean {
            return nodesById.has(id)
        },

        close(): void {
            // The DocumentHandle is owned by the app shell, not this registry.
        },
    }
}
