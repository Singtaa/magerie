// The board selection's data model; node-graph's UI hooks own the state.

import type { SelectionState } from "./types"

export function createEmptySelection(): SelectionState {
    return {
        nodeIds: new Set(),
        connectionIds: new Set(),
    }
}

export function isSelectionEmpty(selection: SelectionState): boolean {
    return selection.nodeIds.size === 0 && selection.connectionIds.size === 0
}

export function getSelectionCount(selection: SelectionState): number {
    return selection.nodeIds.size + selection.connectionIds.size
}
