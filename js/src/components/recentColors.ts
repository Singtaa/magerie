// Recent colours for ColorPickerPanel. The kit doesn't know where they
// persist: settings' SettingsProvider supplies them (#926 A9).

import { createContext, useContext } from "react"
import type { RecentColorsValue } from "./types"

const RecentColorsContext = createContext<RecentColorsValue | null>(null)

export const RecentColorsProvider = RecentColorsContext.Provider

export function useRecentColorsOptional(): RecentColorsValue | null {
    return useContext(RecentColorsContext)
}
