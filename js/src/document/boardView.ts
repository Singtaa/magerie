// Reads workspace.view, which is untrusted: an older file has none, a damaged
// or hand-edited one anything. Only a complete, finite, positive-scale view
// counts; anything else means "none" and the board opens fitted. Never fall
// back to { 0, 0, 1 }: that opens a real board at an arbitrary spot.

import type { BoardView, SavedSubgraphLevel } from "./types"

export function parseBoardView(raw: unknown): BoardView | undefined {
    if (!raw || typeof raw !== "object") return undefined
    const { centerX, centerY, scale } = raw as Record<string, unknown>
    if (typeof centerX !== "number" || !Number.isFinite(centerX)) return undefined
    if (typeof centerY !== "number" || !Number.isFinite(centerY)) return undefined
    if (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0) return undefined
    return { centerX, centerY, scale }
}

/** workspace.subgraphPath, outermost first. Stops at the first level without
 *  a node id (what is past it cannot be placed); a damaged view drops only
 *  the view, and that level fits. Empty: the Main Board. */
export function parseSubgraphPath(raw: unknown): SavedSubgraphLevel[] {
    if (!Array.isArray(raw)) return []
    const levels: SavedSubgraphLevel[] = []
    for (const entry of raw) {
        if (!entry || typeof entry !== "object") break
        const { nodeId, view } = entry as Record<string, unknown>
        if (typeof nodeId !== "string" || nodeId.length === 0) break
        const parsed = parseBoardView(view)
        levels.push(parsed ? { nodeId, view: parsed } : { nodeId })
    }
    return levels
}
