// The floating card: one look, focus capture/restore, Escape to close, and
// pointer events stopped at the card so they don't reach the board.
// Parent-positioned by default (renders in flow); pass `position` to render
// fixed with a click-catcher behind. A fixed card never opens off the
// window: measured first, then moved the least to sit inside it
// (keepInWindow), on every OS whatever its text measures.

import React, { useCallback } from "react"
import { View } from "../../primitives"
import { useOverlayFocus } from "../useOverlayFocus"
import { useWindowFit } from "../useWindowFit"
import { keepInWindow } from "../menuPlacement"
import { useMenuColors, useShadows, useSizing, useSpacing } from "../../theme"
import type { PointerEvent } from "../../styles"
import type { PopoverProps } from "./types"

const POPOVER_BACKDROP_BLUR = 16

export function Popover({
    children,
    onClose,
    testID,
    position,
    initialFocusTestID,
    backdrop,
    minWidth,
    maxWidth,
    paddingVertical,
    paddingHorizontal,
}: PopoverProps) {
    const menu = useMenuColors()
    const shadows = useShadows()
    const sz = useSizing()
    const sp = useSpacing()

    useOverlayFocus(initialFocusTestID ?? testID)

    const handleKeyDown = useCallback((e: { key: string; preventDefault: () => void; stopPropagation: () => void }) => {
        if (e.key === "Escape") {
            e.preventDefault()
            e.stopPropagation()
            onClose()
        }
    }, [onClose])

    const showBackdrop = backdrop ?? position !== undefined
    const fit = useWindowFit()
    const at = position && fit.measured ? keepInWindow(position, fit.measured.card, fit.measured.window) : null

    const card = (
        <View
            testID={testID}
            focusable={true}
            onKeyDown={handleKeyDown}
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
            onLayout={position ? fit.onCardLayout : undefined}
            style={{
                ...(position ? { position: "fixed", left: at?.x ?? position.x, top: at?.y ?? position.y, opacity: at ? 1 : 0 } : null),
                minWidth,
                maxWidth,
                backgroundColor: menu.background,
                backdropBlur: POPOVER_BACKDROP_BLUR,
                borderRadius: sz.radiusLg,
                borderWidth: 1,
                borderColor: menu.border,
                boxShadow: shadows.md,
                paddingVertical: paddingVertical ?? sp.sm,
                paddingHorizontal: paddingHorizontal ?? 0,
            }}
        >
            {children}
        </View>
    )

    if (!showBackdrop && !position) return card

    // The window's size comes from the backdrop; with none, from a View
    // that lets every press through.
    return (
        <>
            <View
                testID={showBackdrop ? `${testID}-backdrop` : undefined}
                style={{ position: "fixed", left: 0, top: 0, right: 0, bottom: 0, ...(showBackdrop ? null : { pointerEvents: "none" as const }) }}
                onPointerDown={showBackdrop ? onClose : undefined}
                onLayout={position ? fit.onWindowLayout : undefined}
            />
            {card}
        </>
    )
}
