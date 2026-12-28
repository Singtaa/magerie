// "Reset to Defaults" on a node's right-click menu (the
// Creature nodes need a way back to their dials' defaults). A node opts in
// with `capabilities.resetToDefaults`; the board commits the writes as one
// step (handleParamsChange, through the menu's commitParams). The Material Light's "Reset to Defaults" button
// is the same reset for its four light dials.

import { nodeRegistry } from "../nodes"
import type { GraphNode } from "./types"

/** True when the node's definition offers the reset. */
export function offersResetToDefaults(node: GraphNode): boolean {
    const def = nodeRegistry.get(node.type)
    return def?.capabilities?.resetToDefaults === true && typeof def.getDefaultParams === "function"
}

/** What the reset writes on `node`: each of its definition's defaults that
 *  differs from the node's value now. Empty when none differs or the node
 *  does not offer the reset. */
export function resetEntries(node: GraphNode): Array<{ paramKey: string; value: unknown }> {
    if (!offersResetToDefaults(node)) return []
    const defaults = nodeRegistry.get(node.type)!.getDefaultParams!() as Record<string, unknown>
    const params = (node.params ?? {}) as Record<string, unknown>
    return Object.keys(defaults)
        .filter(k => JSON.stringify(params[k]) !== JSON.stringify(defaults[k]))
        .map(k => ({ paramKey: k, value: defaults[k] }))
}
