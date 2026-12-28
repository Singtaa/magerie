// User Library — Registry
//
// Read-only in-memory index over an opened User Library `.mage`
// `DocumentHandle`. The shape is identical to MAL's read surface; the
// only addition is a `libId` field so the polymorphic resolver can
// dispatch a `userLib:<libId>|<id>` ref to the correct file when the
// user has multiple libraries.
//
// User Library is curated through file management — the user opens a
// library file as a regular doc to edit it, drops new `.mage` files
// into the folder, deletes ones they no longer want. There is no
// in-app mutation surface; this registry has no `addAsset` /
// `removeAsset` methods.

import type { DocumentHandle } from "../document"
import type { Connection, GraphNode } from "../graph-model"
import {
    extractBlobToTemp,
    findBrushShapeBlobId,
    findBrushGrainBlobId,
    LIBRARY_ASSET_TYPES,
} from "../library"
import type {
    LibraryAssetMeta,
    LibraryAssetType,
} from "../library"
import type { UserLibraryRegistry } from "./types"

const ASSET_TYPES: ReadonlySet<LibraryAssetType> = new Set(LIBRARY_ASSET_TYPES)

/** Subdirectory under the OS temp dir where User Library blobs are extracted. */
const TEMP_SUBDIR = "magerie-userLib"

export function buildUserLibraryRegistry(
    handle: DocumentHandle,
    sourcePath: string,
    libId: string,
): UserLibraryRegistry {
    const docNodes = handle.document.graph.nodes as unknown as GraphNode[]
    const docConnections = handle.document.graph.connections as Connection[]

    // Index ALL top-level nodes — we need access to upstream Image
    // nodes when resolving brush shape textures, even when those
    // upstreams aren't themselves exported.
    const allNodesById = new Map<string, GraphNode>()
    for (const node of docNodes) allNodesById.set(node.id, node)

    // Index every top-level exported asset. Non-asset node types and
    // assets that aren't exported are ignored — User Library is a
    // publishing surface, same as MAL.
    const metas: LibraryAssetMeta[] = []
    const nodeById = new Map<string, GraphNode>()
    const brushes: GraphNode[] = []

    for (const node of docNodes) {
        if (!node.exported) continue
        if (!ASSET_TYPES.has(node.type as LibraryAssetType)) continue
        const meta: LibraryAssetMeta = {
            id: node.id,
            type: node.type as LibraryAssetType,
            label: node.label,
        }
        metas.push(meta)
        nodeById.set(node.id, node)
        if (meta.type === "brush") brushes.push(node)
    }

    // Cache of blob id → resolved temp path. We separate this from
    // MAL's cache by including the libId in the temp filename so two
    // libraries with the same blob id don't stomp each other.
    const tempPathCache = new Map<string, string>()

    const tempFilenameForBlob = (blobId: string): string => `${libId}__${blobId}`

    return {
        sourcePath,
        libId,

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
            return nodeById.get(id) ?? null
        },

        getAllBrushes(): GraphNode[] {
            return brushes.slice()
        },

        getAllNodes(): readonly GraphNode[] {
            return docNodes
        },

        getAllConnections(): readonly Connection[] {
            return docConnections
        },

        readBlob(blobId: string): ArrayBuffer | null {
            return handle.readAsset(blobId)
        },

        extractBlobToTemp(blobId: string): string | null {
            return extractBlobToTemp(blobId, {
                handle,
                cache: tempPathCache,
                subdir: TEMP_SUBDIR,
                fileNameStrategy: tempFilenameForBlob,
            })
        },

        getBrushShapePath(brushId: string): string | null {
            const blobId = findBrushShapeBlobId(brushId, docConnections, allNodesById)
            if (!blobId) return null
            return extractBlobToTemp(blobId, {
                handle,
                cache: tempPathCache,
                subdir: TEMP_SUBDIR,
                fileNameStrategy: tempFilenameForBlob,
            })
        },

        getBrushGrainPath(brushId: string): string | null {
            const blobId = findBrushGrainBlobId(brushId, docConnections, allNodesById)
            if (!blobId) return null
            return extractBlobToTemp(blobId, {
                handle,
                cache: tempPathCache,
                subdir: TEMP_SUBDIR,
                fileNameStrategy: tempFilenameForBlob,
            })
        },

        has(id: string): boolean {
            return nodeById.has(id)
        },

        close(): void {
            handle.close()
        },
    }
}
