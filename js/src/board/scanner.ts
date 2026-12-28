// Asset Scanner
// Walks a board and returns every node surfaced as a reusable asset:
//   1. Top-level exported Brush / Image / Subgraph nodes on this board.
//   2. For each Subgraph on this board, assets that bubble up through its
//      wrapper's `assetSlots[].reExported` flags AND `portSlots[].reExported`
//      flags (image-output ports can also re-export their image data) —
//      including nested re-exports (multi-layer promotion).
//
// Export crosses exactly one membrane per layer. To surface an asset N layers
// up, every intermediate Subgraph must explicitly re-export it. This keeps
// each layer's public surface intentional and locally-readable.

import type { Board, GraphNode, Connection } from "../graph-model"
import { BOARD_ASSET_TYPES } from "./types"
import type { ExportedAsset } from "./types"
import type { AssetSlot, PortSlot } from "../document"

const ASSET_TYPES = new Set<string>(BOARD_ASSET_TYPES)

/**
 * Scan a board for assets visible at this layer.
 *
 * @param board The board to scan (Main Document, Subgraph interior, etc.)
 * @returns Assets in document order: top-level exports first, then each
 *          Subgraph's re-exported (and recursively re-re-exported) assets.
 */
export function scanAssets(board: Board): ExportedAsset[] {
    const assets: ExportedAsset[] = []

    for (const node of board.nodes) {
        if (node.exported && ASSET_TYPES.has(node.type)) {
            assets.push({
                id: node.id,
                type: node.type as ExportedAsset["type"],
                label: node.label,
            })
        }

        if (node.type === "subgraph") {
            const exposedByChild = assetsExposedBy(node)
            if (exposedByChild.length === 0) continue
            const reExportedIds = collectReExportedIds(node)
            if (reExportedIds.size === 0) continue
            for (const nested of exposedByChild) {
                if (!reExportedIds.has(nested.id)) continue
                assets.push({
                    ...nested,
                    reExportedVia: [node.id, ...(nested.reExportedVia ?? [])],
                })
            }
        }
    }

    return assets
}

/**
 * Assets that a Subgraph node exposes at its own layer — recursively applies
 * the same scanner to the subgraph's interior. Returns an empty array when
 * the interior is missing or empty.
 */
function assetsExposedBy(subgraphNode: GraphNode): ExportedAsset[] {
    const internal = subgraphNode.subgraph as { nodes?: unknown; connections?: unknown } | undefined
    if (!internal || !Array.isArray(internal.nodes)) return []
    return scanAssets({
        nodes: internal.nodes as GraphNode[],
        connections: (Array.isArray(internal.connections) ? internal.connections : []) as Connection[],
    })
}

/**
 * Pull the set of node IDs the wrapper has flagged for re-export — drawn
 * from BOTH `assetSlots` (Brush / Subgraph / non-IO Image) AND `portSlots`
 * (image-output ports, whose image data can be exposed as an asset alongside
 * being a regular wire output). Tolerates missing arrays.
 */
function collectReExportedIds(subgraphNode: GraphNode): Set<string> {
    const params = subgraphNode.params as
        { assetSlots?: AssetSlot[]; portSlots?: PortSlot[] } | undefined
    const out = new Set<string>()
    for (const slot of params?.assetSlots ?? []) {
        if (slot.reExported) out.add(slot.nodeId)
    }
    for (const slot of params?.portSlots ?? []) {
        if (slot.reExported && slot.type === "image" && slot.direction === "output") {
            out.add(slot.nodeId)
        }
    }
    return out
}
