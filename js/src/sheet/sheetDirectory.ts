// One native workbook per Spreadsheet node, by node id (#1088).
//
// The workbook outlives its component: the board remounts nodes (a Subgraph
// level change, a reload of the view) and an undone delete brings a node
// back under the same id, so tying the workbook to a mount would lose it.
// A node's workbook is therefore made on first use and kept while the
// document is open, deleted nodes included (an undo may revive them), and
// every workbook goes when the document does (releaseAllSheets).
//
// An opened document parks each saved workbook's bytes by node id
// (parkSheetBytes); the first use loads them, so opening reads nothing it
// does not show. Bytes that do not load leave the node an empty workbook and
// mark it, so a save never overwrites the saved one with it (hasUnloadable).

const byNode = new Map<string, string>()
const parked = new Map<string, () => ArrayBuffer | null>()
const unloadable = new Set<string>()
const listeners = new Set<(nodeId: string) => void>()

/** Calls `fn` with the node id after a change to what a node's workbook
 *  holds (an edit, its undo, an import); returns the unsubscribe. */
export function onSheetChange(fn: (nodeId: string) => void): () => void {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
}

/** Says the node's workbook changed. Whoever edits a workbook calls it
 *  (spreadsheet's commitSheetChange and seedSpreadsheetFromPaste). */
export function noteSheetChanged(nodeId: string): void {
    for (const fn of [...listeners]) fn(nodeId)
}

function load(nodeId: string): string | null {
    const read = parked.get(nodeId)
    if (!read) return null
    parked.delete(nodeId)
    const bytes = read()
    const id = bytes ? magerie.sheet?.fromBytes(bytes) ?? null : null
    if (id === null) {
        unloadable.add(nodeId)
        console.warn(`spreadsheet: the saved workbook of node ${nodeId} did not load (${magerie.sheet?.lastError() || "no bytes"}); it is kept as saved`)
        return null
    }
    byNode.set(nodeId, id)
    return id
}

/** The node's workbook id: its saved one on first use, else a new empty one;
 *  null if the engine failed (magerie.sheet.lastError says why). */
export function sheetForNode(nodeId: string): string | null {
    const known = byNode.get(nodeId) ?? load(nodeId)
    if (known !== null && known !== undefined) return known
    const id = magerie.sheet?.create() ?? null
    if (id !== null) byNode.set(nodeId, id)
    return id
}

/** The node's workbook id if it has one, without making or loading it. */
export function peekSheetForNode(nodeId: string): string | undefined {
    return byNode.get(nodeId)
}

/** The node's workbook id if it has one or its saved bytes load; never makes
 *  an empty one (a save writes what exists). */
export function liveSheetForNode(nodeId: string): string | undefined {
    return byNode.get(nodeId) ?? load(nodeId) ?? undefined
}

/** True when the node's saved workbook did not load: a save must keep it. */
export function hasUnloadable(nodeId: string): boolean {
    return unloadable.has(nodeId)
}

/** Gives the node a workbook made elsewhere (an imported file), freeing one
 *  it had. */
export function adoptWorkbook(nodeId: string, sheetId: string): void {
    const old = byNode.get(nodeId)
    if (old !== undefined && old !== sheetId) magerie.sheet?.release(old)
    parked.delete(nodeId)
    unloadable.delete(nodeId)
    byNode.set(nodeId, sheetId)
    noteSheetChanged(nodeId)
}

/** Parks a saved workbook's bytes for its node; read on the node's first use. */
export function parkSheetBytes(nodeId: string, read: () => ArrayBuffer | null): void {
    parked.set(nodeId, read)
}

/** Releases every node's workbook and parked bytes: the document closed or
 *  another opened. */
export function releaseAllSheets(): void {
    for (const id of byNode.values()) magerie.sheet?.release(id)
    byNode.clear()
    parked.clear()
    unloadable.clear()
}
