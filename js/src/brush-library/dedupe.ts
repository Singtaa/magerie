// Brush preset dedupe — library-agnostic helper.
//
// When a library exposes a brush whose underlying GraphNode id already
// appears in the user's graph, the picker would otherwise show two rows
// for the same brush (the live one + the library copy). This filter
// drops library-side duplicates by stripping the library's id prefix
// (e.g. "mal:", "userLib:") and skipping anything whose bare node id is
// already in the graph.
//
// Each library passes its own prefix; the function itself doesn't know
// or care which library it's filtering.

import type { BrushPreset } from "./types"

export function dedupePresetsByNodeId(
    presets: readonly BrushPreset[],
    nodeIdsInGraph: ReadonlySet<string>,
    prefix: string,
): BrushPreset[] {
    return presets.filter(p => {
        const nodeId = p.id.startsWith(prefix) ? p.id.slice(prefix.length) : p.id
        return !nodeIdsInGraph.has(nodeId)
    })
}
