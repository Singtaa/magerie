// Magerie Asset Library — Registry
//
// In-memory index over an opened MAL DocumentHandle. Built once at app
// startup. Surfaces metadata for every top-level exported asset, eagerly
// pulls brush nodes (so the BrushPicker has them on hand), and routes blob
// reads to the underlying handle for lazy image / subgraph resolution.

import type { DocumentHandle } from "../document"
import type { GraphNode, Connection } from "../graph-model"
import { extractBlobToTemp, findBrushShapeBlobId, findBrushGrainBlobId, LIBRARY_ASSET_TYPES } from "../library"
import type { MalAssetMeta, MalAssetType, MalRegistry } from "./types"

const ASSET_TYPES: ReadonlySet<MalAssetType> = new Set(LIBRARY_ASSET_TYPES)

/** Subdirectory under the OS temp dir where MAL blobs are extracted. */
const TEMP_SUBDIR = "magerie-mal"

/** MAL ids are author-controlled and already include an extension where
 *  it matters (e.g. `paper-001.png`); the blob id IS the filename. */
function malTempFilename(blobId: string): string {
    return blobId
}

export function buildMalRegistry(handle: DocumentHandle, sourcePath: string): MalRegistry {
    const docNodes = handle.document.graph.nodes as unknown as GraphNode[]
    const docConnections = handle.document.graph.connections as Connection[]
    // Index ALL top-level nodes by id (not just assets) — we need access
    // to the upstream Image nodes when resolving brush shape textures,
    // and those images may not themselves be exported.
    const allNodesById = new Map<string, GraphNode>()
    for (const node of docNodes) {
        allNodesById.set(node.id, node)
    }

    // Index every top-level exported asset node we recognize. Non-asset
    // node types (and assets that aren't exported) are ignored — MAL is
    // strictly a publishing surface.
    const metas: MalAssetMeta[] = []
    const nodeById = new Map<string, GraphNode>()
    const brushes: GraphNode[] = []

    for (const node of docNodes) {
        if (!node.exported) continue
        if (!ASSET_TYPES.has(node.type as MalAssetType)) continue
        const meta: MalAssetMeta = {
            id: node.id,
            type: node.type as MalAssetType,
            label: node.label,
        }
        metas.push(meta)
        nodeById.set(node.id, node)
        if (meta.type === "brush") brushes.push(node)
    }

    // Cache of blob id → resolved temp path so successive extracts of the
    // same blob (e.g. an Image control re-rendering) skip the re-write.
    const tempPathCache = new Map<string, string>()

    return {
        sourcePath,

        list(): MalAssetMeta[] {
            return metas.slice()
        },

        listByType(type: MalAssetType): MalAssetMeta[] {
            return metas.filter(m => m.type === type)
        },

        getMeta(id: string): MalAssetMeta | null {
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
                fileNameStrategy: malTempFilename,
            })
        },

        getBrushShapePath(brushId: string): string | null {
            const blobId = findBrushShapeBlobId(brushId, docConnections, allNodesById)
            if (!blobId) return null
            return extractBlobToTemp(blobId, {
                handle,
                cache: tempPathCache,
                subdir: TEMP_SUBDIR,
                fileNameStrategy: malTempFilename,
            })
        },

        getBrushGrainPath(brushId: string): string | null {
            const blobId = findBrushGrainBlobId(brushId, docConnections, allNodesById)
            if (!blobId) return null
            return extractBlobToTemp(blobId, {
                handle,
                cache: tempPathCache,
                subdir: TEMP_SUBDIR,
                fileNameStrategy: malTempFilename,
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
