// One app-level overlay slot. Popovers mounted inside NodeGraph are clipped
// by its overflow and compete with its pointer handlers, so board pan and
// box-select fire through them. A sibling of NodeGraph in the popover layer
// (#1044) blocks board events and draws above dialogs and toasts; this context
// hands that slot to any component.

import React, { createContext, useCallback, useContext, useMemo, useState } from "react"
import { AppLayer } from "../primitives"

type OverlayElement = React.ReactElement | null

interface AppOverlayContextValue {
    /** `null` clears. */
    setOverlay: (el: OverlayElement) => void
}

const AppOverlayContext = createContext<AppOverlayContextValue | null>(null)

/** Null without the provider (bare test harnesses): fall back inline. */
export function useAppOverlay(): AppOverlayContextValue | null {
    return useContext(AppOverlayContext)
}

export function AppOverlayProvider({ children }: { children: React.ReactNode }) {
    const [overlay, setOverlay] = useState<OverlayElement>(null)
    const setOverlayCb = useCallback((el: OverlayElement) => setOverlay(el), [])
    const value = useMemo<AppOverlayContextValue>(
        () => ({ setOverlay: setOverlayCb }),
        [setOverlayCb],
    )
    return (
        <AppOverlayContext.Provider value={value}>
            {children}
            <AppLayer name="popover">{overlay}</AppLayer>
        </AppOverlayContext.Provider>
    )
}
