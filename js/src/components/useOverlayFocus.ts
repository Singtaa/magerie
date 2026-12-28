// Keys go to the single focused element. An overlay that takes focus must
// hand it back on close, or element-bound board shortcuts (NodeGraph's
// Tab-opens-Omni) stay dead until the next click. Captures the prior focus,
// self-focuses, and restores on unmount.

import { useEffect, useRef } from "react"
import type { UseOverlayFocusOptions } from "./types"

export function useOverlayFocus(
    selfTestId: string,
    options: UseOverlayFocusOptions = {},
): void {
    const { refreshHover = false, selfFocus = true } = options

    // Refs, so the mount-only effect has no deps.
    const selfIdRef = useRef(selfTestId)
    selfIdRef.current = selfTestId
    const refreshRef = useRef(refreshHover)
    refreshRef.current = refreshHover

    const prevFocusRef = useRef<string | undefined>(undefined)

    useEffect(() => {
        const prev = magerie?.getFocusedTestId?.()
        // A same-id overlay restacking must not restore to the closing element.
        prevFocusRef.current = prev === selfIdRef.current ? undefined : prev
        return () => {
            const restore = prevFocusRef.current
            if (restore) {
                magerie?.setFocusByTestId?.(restore)
                if (refreshRef.current) magerie?.refreshHoverState?.()
            }
        }
    }, [])

    // A frame after mount, once layout settles.
    useEffect(() => {
        if (!selfFocus) return
        const timer = setTimeout(() => {
            magerie?.setFocusByTestId?.(selfTestId)
            if (refreshHover) magerie?.refreshHoverState?.()
        }, 16)
        return () => clearTimeout(timer)
    }, [selfTestId, refreshHover, selfFocus])
}
