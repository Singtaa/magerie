import type { BoardKeys, BoardKeysAction } from "./types"
// One state, not two: the App's legacy root renders each setState on its own,
// so a render could see documentKey move for a document switch before
// documentSwitchKey did, take it for navigation, and keep the old history.

export const INITIAL_BOARD_KEYS: BoardKeys = { documentKey: 0, documentSwitchKey: 0 }

export function boardKeysReducer(keys: BoardKeys, action: BoardKeysAction): BoardKeys {
    switch (action.type) {
        case "navigate":
            return { ...keys, documentKey: keys.documentKey + 1 }
        case "open":
        case "new":
        case "recovery":
            return { documentKey: keys.documentKey + 1, documentSwitchKey: keys.documentSwitchKey + 1 }
    }
}
