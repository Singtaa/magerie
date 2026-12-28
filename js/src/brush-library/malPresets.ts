// MAL brush nodes as `BrushPreset` rows for the BrushPicker. A MAL brush
// renders like one authored in the user's document (`brushNodeToPreset`),
// with the metadata of a "Library / built-in / public" preset. MAL is one of
// the picker's sources, so the adapter lives with the picker's presets
// (#926 A3).

import { brushNodeToPreset } from "./useBrushLibrary"
import { dedupePresetsByNodeId } from "./dedupe"
import type { BrushPreset } from "./types"
import type { GraphNode } from "../graph-model"
import type { BrushNodeParams } from "../document"
import { MAL_PRESET_PREFIX, MAL_BRUSH_CATEGORY } from "../mal"
import type { MalRegistry } from "../mal"

/**
 * Convert one MAL brush node to a `BrushPreset`. The preset id is
 * `mal:<nodeId>` so it never collides with `node:<nodeId>` (live graph
 * brushes) or library presets, and stays stable across documents.
 *
 * When a `registry` is supplied, `shapeAssetPath` and `grainAssetPath`
 * are resolved by walking the brush's in-shape / in-grain connections
 * inside MAL and extracting the upstream Image blobs to temp files.
 * Without a registry both stay undefined: the brush renders as a
 * procedural circle with no grain (used by tests / situations where the
 * textures aren't needed).
 */
export function malBrushNodeToPreset(node: GraphNode, registry?: MalRegistry): BrushPreset {
    const params = (node.params ?? {}) as unknown as BrushNodeParams
    const base = brushNodeToPreset(node.id, params, node.label)
    const shapeAssetPath = registry?.getBrushShapePath(node.id) ?? undefined
    const grainAssetPath = registry?.getBrushGrainPath(node.id) ?? undefined
    return {
        ...base,
        id: `${MAL_PRESET_PREFIX}${node.id}`,
        category: MAL_BRUSH_CATEGORY,
        isBuiltIn: true,
        isPublic: true,
        source: "builtin",
        definition: { ...base.definition, shapeAssetPath, grainAssetPath },
    }
}

/** Convenience: every brush in `registry` mapped through `malBrushNodeToPreset`. */
export function getMalBrushPresets(registry: MalRegistry): BrushPreset[] {
    return registry.getAllBrushes().map(node => malBrushNodeToPreset(node, registry))
}

/**
 * Filter MAL presets that would duplicate brush nodes already present in
 * the user's graph. The "MAL opened as a regular doc" case is the obvious
 * trigger — the user-doc handle and the MAL singleton both surface the
 * exact same brush node ids — but it's also a generic safety net for any
 * one-off id collision (e.g. someone copied an MAL brush into their doc
 * preserving the id).
 *
 * Thin wrapper around the library-agnostic `dedupePresetsByNodeId`
 * (brush-library/dedupe.ts). The User Library (#75) has no wrapper of
 * its own; callers use the helper directly.
 */
export function dedupeMalAgainstGraph(
    malPresets: readonly BrushPreset[],
    nodeIdsInGraph: ReadonlySet<string>,
): BrushPreset[] {
    return dedupePresetsByNodeId(malPresets, nodeIdsInGraph, MAL_PRESET_PREFIX)
}
