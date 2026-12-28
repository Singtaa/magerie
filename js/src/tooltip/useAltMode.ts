// Alt-key modifier tracker for the tooltip HUD.
//
// Source of truth is the native modifier observer (keybindings'
// subscribeModifiers), subscribed by TooltipProvider. This hook just exposes the resulting boolean to the HUD
// without re-rendering every other Tooltip wrapper in the tree. The
// pointer-event fallback in useTooltip seeds the initial state on first
// hover (the native observer only fires on transitions).

import { useEffect, useState } from "react"

/**
 * Subscribe to a single boolean (Alt held) updated externally via the
 * provider. Each subscriber gets its own state-mirror to avoid forcing all
 * Tooltip wrappers to re-render when Alt toggles — only the HUD does.
 */
export function useAltMode(subscribe: (cb: (alt: boolean) => void) => () => void): boolean {
    const [alt, setAlt] = useState(false)
    useEffect(() => subscribe(setAlt), [subscribe])
    return alt
}
