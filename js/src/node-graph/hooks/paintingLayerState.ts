// Layer-aware painting helpers and the in-flight stroke registry.
//
// Extracted from usePainting.ts (#315 monolith ratchet): none of this is hook
// state - one pure reader over a node's params, and one module-level set that
// outlives any component - so it does not belong in a 2000-line hook file.

import type { GraphNode } from "../types"
import type { Layer } from "../../nodes"

/** Detect if an image node has layers and return the active layer info */
export function getActiveLayer(node: GraphNode): { layerId: string; layers: Layer[] } | null {
    if (node.type !== "image") return null
    const params = node.params as Record<string, unknown>
    const layers = params.layers as Layer[] | undefined
    const activeLayerId = params.activeLayerId as string | undefined
    if (!layers || layers.length === 0 || !activeLayerId) return null
    if (!layers.some(l => l.id === activeLayerId)) return null
    return { layerId: activeLayerId, layers }
}

/**
 * Module-level set of node IDs that have an active paint stroke in progress.
 * Used by ImageNode's playback native binding to suppress pipeline texture
 * updates during painting (prevents flicker from racing pipeline ticks).
 */
export const activePaintingNodeIds = new Set<string>()

/** Compatibility no-op: native paint sessions live in the C++ canvas
 *  registry, which persists across subgraph remounts (#147 R2). */
export function clearTransitionStorage(): void { /* no-op since #147 R2 */ }
