// The shared chrome of every colour picker, plus the viewport clamp: callers
// only estimate the position (recents rows and DirectWrite change the real
// height), so the shell measures itself and nudges back inside the
// container.

import React, { useCallback, useRef, useState } from "react"
import { View } from "../primitives"
import { useOverlay } from "../theme"
import type { LayoutEvent } from "../styles"
import { COLOR_PICKER_GAP, COLOR_PICKER_POPOVER_PADDING, COLOR_PICKER_POPOVER_WIDTH } from "./ColorPickerPanel"

export interface ColorPickerPopoverProps {
    /** Container-local (`computeColorPickerPosition`). */
    left: number
    top: number
    /** `titlebar` matches the titlebar dropdowns. Default `omni`. */
    variant?: "omni" | "titlebar"
    /** Clamped inside this. Default "app-root". */
    containerTestID?: string
    /** Default fits the panel at its default wheel size. */
    width?: number
    testID?: string
    children: React.ReactNode
}

export function ColorPickerPopover({
    left,
    top,
    variant = "omni",
    containerTestID = "app-root",
    width = COLOR_PICKER_POPOVER_WIDTH,
    testID,
    children,
}: ColorPickerPopoverProps) {
    const overlay = useOverlay()

    // Always clamp from `requested`, never the clamped value, so layout passes
    // are idempotent and can't walk the box inward frame by frame.
    const requestedRef = useRef({ left, top })
    const [pos, setPos] = useState({ left, top })
    if (requestedRef.current.left !== left || requestedRef.current.top !== top) {
        requestedRef.current = { left, top }
        setPos({ left, top })
    }

    const handleLayout = useCallback((e: LayoutEvent) => {
        if (e.width <= 0 || e.height <= 0) return
        const containerEl = magerie.findElementByTestId?.(containerTestID) as
            { getScreenRect?: () => { width: number; height: number } } | undefined
        const container = containerEl?.getScreenRect?.()
        if (!container) return

        const requested = requestedRef.current
        const clamp = (want: number, size: number, extent: number) =>
            Math.max(COLOR_PICKER_GAP, Math.min(want, extent - size - COLOR_PICKER_GAP))
        const next = {
            left: clamp(requested.left, e.width, container.width),
            top: clamp(requested.top, e.height, container.height),
        }
        setPos(prev => (prev.left === next.left && prev.top === next.top) ? prev : next)
    }, [containerTestID])

    return (
        <View
            testID={testID}
            onLayout={handleLayout}
            style={{
                position: "absolute",
                left: pos.left,
                top: pos.top,
                // Definite: the recents row wraps, and wrap needs a definite width or it
                // stretches the box to ~460px in one line.
                width,
                backgroundColor: variant === "titlebar" ? overlay.titlebarDropdownBackground : overlay.omniBackground,
                borderWidth: 1,
                borderColor: variant === "titlebar" ? overlay.titlebarDropdownBorder : overlay.omniBorder,
                borderRadius: 12,
                backdropBlur: variant === "titlebar" ? 24 : overlay.omniBackdropBlur,
                boxShadow: variant === "titlebar" ? "0 2px 10px rgba(0,0,0,0.25)" : overlay.omniShadow,
                padding: COLOR_PICKER_POPOVER_PADDING,
            }}
            onPointerDown={(e: { stopPropagation: () => void }) => e.stopPropagation()}
        >
            {children}
        </View>
    )
}
