// A painted node's paintVersion: the window's count of its paint commits
// (strokes, fills, layer edits), sent to the engine so it re-reads the
// node's pixels. The count is the window's, never saved: a take begun after
// a stroke counts on from it, and the document it starts from holds none. So
// a replay starts each node where the take's count started (its first
// paintVersion, less the commit that made it), and its commits send the
// take's values.

const versions = new Map<string, number>()
let start: ReadonlyMap<string, number> = new Map()

/** The node's next paint version: one more than its last. */
export function nextPaintVersion(nodeId: string): number {
    const version = (versions.get(nodeId) ?? start.get(nodeId) ?? 0) + 1
    versions.set(nodeId, version)
    return version
}

/** A node gone from the board: its count with it. */
export function forgetPaintVersion(nodeId: string): void {
    versions.delete(nodeId)
}

/** A replay from a take's start: every count afresh, each node's from where
 *  the take's began (`counts`, by node id). */
export function startPaintVersions(counts: ReadonlyMap<string, number>): void {
    versions.clear()
    start = counts
}
