// The board's pointer, for the Action Bar's show-on-approach.
//
// NodeGraph emits from its capture-phase pointer move (which no child's
// stopPropagation can hide a move from) and from pointer leave; the bar
// subscribes and decides near / far itself, so a pointer move never renders
// the board.

import type { ActionBarPointer, ActionBarPointerSource } from "./types"

export function createActionBarPointerFeed(): ActionBarPointerSource {
    const listeners = new Set<(pointer: ActionBarPointer) => void>()
    return {
        subscribe(listener) {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
        },
        emit(pointer) {
            for (const listener of listeners) listener(pointer)
        },
    }
}
