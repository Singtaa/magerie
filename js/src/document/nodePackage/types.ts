// The portable JSON form of a graph fragment or document: the .mage graph
// model, with content-addressed asset refs instead of ids and paths.

import type { NodeType } from "../nodeParams"
import type { DocumentMeta, ViewportState } from "../types"
import type { Connection, GraphNode } from "../../graph-model"

/** Bump when the format changes, not for per-node migrations. */
export const NODE_PACKAGE_VERSION = 1

/** Nodes and connections inline; asset blobs by content hash, fetched
 *  separately. */
export interface NodePackage {
    version: number

    kind: "fragment" | "document"

    /** e.g. "Blur", "3 nodes", "Untitled.mage". */
    label: string

    /** Top-level, for display without a walk. */
    nodeCount: number

    nodes: PackagedNode[]

    /** Both endpoints in `nodes`. */
    connections: PackagedConnection[]

    /** Every hash referenced anywhere, deduplicated: what to upload or fetch. */
    assets: PackagedAssetRef[]

    /** kind "document" only. */
    meta?: DocumentMeta

    /** kind "document" only. */
    layout?: PackageLayout
}

/** `MageGraphNode` plus geometry. Ports are not stored: import rebuilds them
 *  from the definition. */
export interface PackagedNode {
    /** Rewritten on import. */
    id: string

    type: NodeType

    label: string

    /** World space. */
    x: number
    y: number

    width?: number
    height?: number

    /** Radians. */
    rotation?: number

    /** Asset refs are `{ $asset: hash }` markers. */
    params: Record<string, unknown>

    /** definition.paramsVersion at serialize time. */
    paramsVersion: number

    hidden?: boolean

    minimal?: boolean

    /** Only when the manager is in this package too. */
    managedBy?: string

    /** Marked for cross-document import. */
    exported?: boolean

    /** Only when the source is in this package too. */
    instanceOf?: string

    subgraph?: PackagedSubgraph

    /** One-line description of the content, from the definition's
     *  `getInlineSummary` or a generic params dump. Content only: consumers wrap
     *  it as `[<type> "<label>": <summary>]`. Absent from older packages. */
    summary?: string
}

/** Both endpoints in this package: external ones are dropped, as in copy/paste. */
export interface PackagedConnection {
    /** Rewritten on import. */
    id: string
    fromNodeId: string
    fromPortId: string
    toNodeId: string
    toPortId: string
    /** System-managed (e.g. an Import satellite's). */
    managed?: boolean
}

export interface PackagedSubgraph {
    nodes: PackagedNode[]
    connections: PackagedConnection[]
    /** SubgraphInternalGraph.actionBar, opaque. Absent = empty bar. */
    actionBar?: unknown
}

export interface PackagedAssetRef {
    /** SHA-256 hex of the bytes. */
    hash: string
    mimeType: string
    size: number
    /** For fast hover previews. */
    thumbHash?: string
    /** Base64, only below INLINE_ASSET_THRESHOLD: rides in the package. */
    inline?: string
}

/** Marks which params import must resolve: `{ $asset: "abc123..." }`. */
export interface AssetMarker {
    $asset: string
}

export interface PackageLayout {
    viewport: ViewportState
    nodes: Record<string, PackageNodeLayout>
}

export interface PackageNodeLayout {
    x: number
    y: number
    width?: number
    height?: number
    collapsed?: boolean
    color?: string
}

export const MAX_FRAGMENT_NODES = 100

export interface PackageFromNodesOptions {
    nodes: GraphNode[]
    connections: Connection[]
    selectedNodeIds: Iterable<string>
    /** Default: the node's label for one node, "N nodes" for more. */
    label?: string
    /**
     * Metadata by hash; only hashes that appear in the packaged params (as
     * `{ $asset: hash }` markers) reach `pkg.assets`. The caller uploads the
     * blobs and swaps the params to markers BEFORE packaging.
     */
    assetsByHash?: Map<string, PackagedAssetRef>
}

export interface ImportPackageOptions {
    /** World coords for the package's bounding-box top-left. */
    dropPosition?: { x: number; y: number }
}

export interface ImportResult {
    nodes: GraphNode[]
    connections: Connection[]
    /** Old node id -> new, for the package's own (top-level) nodes. */
    idMap: Map<string, string>
    /** Old node id -> new for every node the import renamed, inside
     *  Subgraphs too: what the paint clone (clonePaintedTextures) reads, or a
     *  pasted Subgraph's inner Images come out blank (#894). */
    cloneIdMap: Map<string, string>
    /** Old node id -> (old layer id -> new), for nodes with layers at any
     *  depth. */
    layerIdMaps: Map<string, Map<string, string>>
    /** Old node id -> its frame ids, for Flipbooks at any depth. The copy
     *  keeps the ids; the clone copies each frame's pixels across. */
    frameIds: Map<string, string[]>
}

export type AssetResult<T> =
    | { ok: true; data: T }
    | { ok: false; error: string; code: string }
