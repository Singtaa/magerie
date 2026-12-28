// Growing inputs' counts (NodeCapabilities.growingInputs) set from the
// saved wires, on each load path: a document level and the sidecars inside
// it (mage-format/convert.ts) and a package (nodePackage/package.ts: the
// clipboard, a dropped or library package). A board saved before a node's
// inputs grew (a Skeleton with Mesh 3 wired and no count, a Multi-Blend's
// "4" from its old dropdown) opens with every wired input shown and one
// spare, as the board's own wires keep it (node-graph/applyGraphAction.ts).
// It runs after the param migration, which may still write an old count.

import type { NodeRegistryReader } from "../node-types"
import { growingInputsChange, growingInputSpecs } from "../graph-model"

/** Sets, in place, each growing count at this level from the level's wires.
 *  Returns how many counts changed. */
export function setGrowingInputCounts(
    nodes: ReadonlyArray<Record<string, unknown>>,
    connections: ReadonlyArray<Record<string, unknown>>,
    registry: NodeRegistryReader,
): number {
    let ends: Array<{ toNodeId: string; toPortId: string }> | undefined
    let changed = 0
    for (const node of nodes) {
        for (const spec of growingInputSpecs(registry.get(String(node.type))?.capabilities?.growingInputs)) {
            ends ??= connections
                .filter(c => typeof c.toNodeId === "string" && typeof c.toPortId === "string")
                .map(c => ({ toNodeId: c.toNodeId as string, toPortId: c.toPortId as string }))
            const params = (node.params ?? {}) as Record<string, unknown>
            const change = growingInputsChange(params[spec.param], ends, String(node.id), spec)
            if (!change) continue
            const next = { ...params }
            if (change.value === undefined) delete next[spec.param]
            else next[spec.param] = change.value
            ;(node as { params?: Record<string, unknown> }).params = next
            changed++
        }
    }
    return changed
}
