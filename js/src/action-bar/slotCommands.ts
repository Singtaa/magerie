// The App's commands a slot may hold that the board does not run itself
// (an extension's). A context rather than a NodeGraph prop: the bar reads
// which cannot run now, and the board's replay reads how to run them.

import { createContext, useContext } from "react"
import type { SlotCommandHost } from "./types"

const SlotCommandsContext = createContext<SlotCommandHost | null>(null)

/** Provides the host to every bar and board below it. */
export const SlotCommandsProvider = SlotCommandsContext.Provider

/** The host above, or null with none (an example, a test). */
export function useSlotCommands(): SlotCommandHost | null {
    return useContext(SlotCommandsContext)
}
