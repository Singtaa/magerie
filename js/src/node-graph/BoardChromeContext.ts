// Hide UI (#848): true while the board's chrome is hidden, read by chrome
// that hides itself (every node kind's title pill) rather than a prop through
// each kind.

import { createContext, useContext } from "react"

export const BoardChromeHiddenContext = createContext(false)

export function useBoardChromeHidden(): boolean {
    return useContext(BoardChromeHiddenContext)
}
