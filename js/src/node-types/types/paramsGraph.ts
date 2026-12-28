// Graph (Subgraph) node parameter shapes
//
// Type-only, no runtime imports, so the document <-> nodes cycle stays broken
// (#434). Re-exported through index.ts.

/**
 * One I/O port on a Subgraph wrapper, identified by the inner node's UUID: it
 * dies with that node. Its POSITION is per wrapper, so two wrappers sharing an
 * internal graph (`instanceOf`) order ports independently; its LABEL follows
 * the inner node, so a rename shows on both.
 */
export interface PortSlot {
    /** Also the port id: `in-<nodeId>` / `out-<nodeId>`. */
    nodeId: string
    /** The inner node's label, refreshed on every reconcile: a port and the
     *  node it exports have one name. Rename through `renameSubgraphPort`;
     *  writing this field alone is a cache the next commit overwrites. */
    label: string
    /** From the inner node's `getExportablePortInfo`. */
    type: import("../../graph-model").PortType
    /** Recomputed from the inner node's connections on reconcile. */
    direction: "input" | "output"
    /** Image outputs only: also expose the image as an asset to the parent,
     *  as `AssetSlot.reExported` does for assets. */
    reExported?: boolean
}

/**
 * One asset row on a Subgraph wrapper (a Brush, Subgraph, or Image without
 * I/O) shown to the parent board. Identity as PortSlot.
 */
export interface AssetSlot {
    nodeId: string
    /** Wrapper-local. */
    label: string
    type: "brush" | "image" | "subgraph"
    /** Surfaces one layer further up, to the wrapper's parent (scanAssets). */
    reExported: boolean
}

export interface SubgraphParams {
    /** Display order; reconciled against the inner graph on commit. */
    portSlots: PortSlot[]
    /** Display order; reconciled against the inner graph on commit. */
    assetSlots: AssetSlot[]
}
