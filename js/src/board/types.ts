// Board asset types. The Board shape itself is graph-model's (a data-model
// type). See js/src/board/README.md for the unification rationale.

import type { AssetSlot, PortSlot } from "../document"

/**
 * Node types a board surfaces as reusable assets. Single source of truth for
 * the `BoardAssetType` union and the membership Set used by the scanner /
 * reconciler, so adding a kind updates both together. Mirrors
 * `library/LIBRARY_ASSET_TYPES`; kept separate because `library/` already
 * value-imports `board/` (merging would cycle the module graph).
 */
export const BOARD_ASSET_TYPES = ["brush", "image", "subgraph"] as const
export type BoardAssetType = (typeof BOARD_ASSET_TYPES)[number]

/**
 * An exported node surfaced as a reusable asset (Brush / Image / Subgraph).
 * Distinct from `AssetReference` in document/types.ts, which points to a binary blob.
 * An ExportedAsset points to a node; that node may or may not own blobs.
 */
export interface ExportedAsset {
    /** Node UUID (stable across save/load) */
    id: string
    /** Node type — Brush / Image / Subgraph */
    type: BoardAssetType
    /** Display label from the node */
    label: string
    /**
     * Source lineage: if this asset was surfaced via a Subgraph's `assetSlots[].reExported` / `portSlots[].reExported`
     * list, this is the chain of Subgraph node IDs above it (outermost first).
     * Empty for top-level exports.
     */
    reExportedVia?: string[]
}

export interface SubgraphSlotState {
    portSlots: PortSlot[]
    assetSlots: AssetSlot[]
}
