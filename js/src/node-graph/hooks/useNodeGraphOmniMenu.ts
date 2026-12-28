// OmniMenu spawn state: open flag, world-space spawn position (null = viewport
// centre), mode (the search, or the Library panel), and a synchronous ref the
// cancel keybinding reads without waiting for a render. Selection handling stays in NodeGraph: it's
// application logic (node creation, import, commands), not menu state.

import { useCallback, useRef, useState } from "react"
import type { OmniMode } from "../OmniMenu"
import type { ConnectionDragState } from "../types"
import type { OmniMenuState, UseNodeGraphOmniMenuResult } from "./types"

export function useNodeGraphOmniMenu(): UseNodeGraphOmniMenuResult {
    const [omniState, setOmniState] = useState<OmniMenuState | null>(null)
    const omniOpenRef = useRef(false)

    const openOmni = useCallback((
        spawnPosition: OmniMenuState["spawnPosition"],
        mode: OmniMode = "nodes",
        wire?: ConnectionDragState,
    ) => {
        omniOpenRef.current = true
        setOmniState({ isOpen: true, spawnPosition, mode, wire })
    }, [])

    const closeOmni = useCallback(() => {
        // Every board press calls this: a set while closed still ran NodeGraph.
        if (!omniOpenRef.current) return
        omniOpenRef.current = false
        setOmniState(null)
        // Focus returns to the board through OmniMenu's useOverlayFocus on
        // unmount, so Tab / Delete keep working.
    }, [])

    return { omniState, omniOpenRef, openOmni, closeOmni }
}
