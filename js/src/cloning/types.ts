// Cloning types. The helpers return graph data plus the blob copies the
// caller performs; they touch no runtime engine.

import type { GraphNode, Connection } from "../graph-model"
import type { AssetType } from "../document"
import type { AssetRef } from "../assets"

export interface BrushCloneOptions {
    /** World space. The dependency Image nodes go to its left. */
    position?: { x: number; y: number }
    /**
     * Instance the dependency Image nodes against this library ref instead
     * of deep-cloning them: an `instanceOf` back-ref and a `mal:<id>` texture
     * ref, no bytes copied. The Brush node and its previewThumbnail are
     * cloned either way. Pass only refs every install resolves (`mal:`);
     * userLib / embedded sources clone, for portability.
     */
    instanceRef?: AssetRef
}

/** One blob the caller copies: `readAsset(sourceAssetId)` then
 *  `writeAsset(destAssetId, type, bytes)`. */
export interface AssetTransfer {
    /** Bare asset id in the source blobstore. */
    sourceAssetId: string
    /** Bare asset id to write into the destination blobstore. */
    destAssetId: string
    /** For `handle.writeAsset`. */
    type: AssetType
    /**
     * The bytes live in another User Library file (a userLib subgraph whose
     * interior names a different file's Image): read through
     * `getUserLibrarySingletonByLibId(sourceLibId)`. A saved .mage may carry
     * no `userLib:` ref, so the bytes are copied now. Absent: the action's
     * own registry.
     */
    sourceLibId?: string
}

export interface BrushCloneResult {
    /** The brush first, then its dependency Image clones. */
    nodes: GraphNode[]
    connections: Connection[]
    /** Copy these before adding the nodes: each names a new asset id the
     *  cloned params already use. */
    assetTransfers: AssetTransfer[]
}

export type { GraphNode, Connection }

/** Shape of a Subgraph node's interior sidecar. */
export interface SubgraphSidecar {
    nodes?: GraphNode[]
    connections?: Connection[]
    actionBar?: unknown
}

/** The slice of node-graph's NodeCreationOptions used here: structural, so
 *  cloning never value-imports node-graph (#316). */
export interface CloneNodeCreationOptions {
    type: string
    x: number
    y: number
    label?: string
    params?: Record<string, unknown>
    width?: number
    height?: number
}

export interface SubgraphPortableCloneOptions {
    /** World space. Default: the source's position. */
    position?: { x: number; y: number }
    /** Makes the wrapper (fresh id and ports): node-graph's
     *  `createGraphNode`, injected so this module stays below node-graph
     *  (#316). */
    createNode: (options: CloneNodeCreationOptions) => GraphNode
    /**
     * `"portable"` (default): the clone lands in another document, so every
     * embedded / User Library ref is rewritten to a fresh id and its bytes
     * queued in `assetTransfers`. `"keep"`: the clone stays in the source's
     * own document (Make Unique), so the refs already resolve and are kept;
     * nothing is queued (fresh ids there would name blobs nobody writes).
     */
    assets?: "portable" | "keep"
}

export interface SubgraphPortableCloneResult {
    /** The interior rides as its `subgraph` sidecar, with fresh ids. */
    node: GraphNode
    assetTransfers: AssetTransfer[]
}

export interface PortableRefResult {
    newRef: string
    /** Transfer to queue; null when the source ref passes through. */
    transfer: AssetTransfer | null
}
