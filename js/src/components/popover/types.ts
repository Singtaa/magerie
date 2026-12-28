import type React from "react"

export interface PopoverProps {
    children: React.ReactNode
    /** Called on Escape, and on backdrop press when self-positioned. */
    onClose: () => void
    /** Root testID; also the default focus target. */
    testID: string
    /** Screen-space top-left (`position: "fixed"`). Omit when a parent wrapper
     *  positions it: the card renders in flow. */
    position?: { x: number; y: number }
    /** Focused on mount instead of the container. Prior focus comes back on
     *  unmount either way. */
    initialFocusTestID?: string
    /** A click-catcher that closes it. Default: on when self-positioned (a
     *  positioning parent owns outside clicks). */
    backdrop?: boolean
    minWidth?: number
    maxWidth?: number
    /** Default 8 (horizontal 0). */
    paddingVertical?: number
    paddingHorizontal?: number
}
