// Only the primary button presses (onPressIn/Out, onPress, the pressed look).
// Every button reaches onPointerDown/Up, so a consumer can open its own menu
// on a right-click; a context click (contextClick.ts) never also presses.

import React, { useState, useCallback, useRef } from "react"
import type { ViewStyle, StyleProp, PointerEvent, LayoutEvent } from "../styles"
import { isPrimaryPress } from "./contextClick"
import type { PressableStateCallbackType, PressableStyle } from "./types"

export interface PressableProps {
    style?: PressableStyle
    children?: React.ReactNode | ((state: PressableStateCallbackType) => React.ReactNode)

    onPress?: () => void
    onPressIn?: (event: PointerEvent) => void
    onPressOut?: (event: PointerEvent) => void

    onPointerEnter?: (event: PointerEvent) => void
    onPointerLeave?: (event: PointerEvent) => void
    /** Use `onPointerEnter` / `onPointerLeave`. `never`, not deleted: an
     *  unknown prop is reported only when nothing else on the element errs. */
    onHoverIn?: never
    onHoverOut?: never

    onPointerDown?: (event: PointerEvent) => void
    onPointerUp?: (event: PointerEvent) => void
    onPointerMove?: (event: PointerEvent) => void
    /** Capture lost (alt-tab, a modal): no pointer-up will come, so a drag
     *  started in onPointerDown ends here. onPress does not fire. */
    onLostPointerCapture?: (event: PointerEvent) => void
    onLayout?: (event: LayoutEvent) => void

    disabled?: boolean

    testID?: string
}

/** `style` and `children` may be functions of `{ hovered, pressed }`. */
export function Pressable({
    style,
    children,
    onPress,
    onPressIn,
    onPressOut,
    onPointerEnter,
    onPointerLeave,
    onPointerDown,
    onPointerUp,
    onPointerMove,
    onLostPointerCapture,
    onLayout,
    disabled = false,
    testID,
}: PressableProps) {
    const [isHovered, setIsHovered] = useState(false)
    const [isPressed, setIsPressed] = useState(false)

    // Synchronous down/up (tests) arrives before React state updates.
    const isPressedRef = useRef(false)

    const state: PressableStateCallbackType = {
        pressed: isPressed && !disabled,
        hovered: isHovered && !disabled,
    }

    const resolvedStyle = typeof style === "function" ? style(state) : style

    const resolvedChildren = typeof children === "function" ? children(state) : children

    const handlePointerEnter = useCallback((event: PointerEvent) => {
        if (disabled) return
        setIsHovered(true)
        onPointerEnter?.(event)
    }, [disabled, onPointerEnter])

    const handlePointerLeave = useCallback((event: PointerEvent) => {
        setIsHovered(false)
        setIsPressed(false)
        isPressedRef.current = false
        onPointerLeave?.(event)
    }, [onPointerLeave])

    const handlePointerDown = useCallback((event: PointerEvent) => {
        if (disabled) return
        if (isPrimaryPress(event)) {
            isPressedRef.current = true
            setIsPressed(true)
            onPressIn?.(event)
        }
        onPointerDown?.(event)
    }, [disabled, onPressIn, onPointerDown])

    const handlePointerUp = useCallback((event: PointerEvent) => {
        const wasPressed = isPressedRef.current
        isPressedRef.current = false
        setIsPressed(false)
        if (isPrimaryPress(event)) onPressOut?.(event)
        onPointerUp?.(event)

        // Not when the pointer left and came back, and only for the pressing
        // button.
        if (wasPressed && !disabled && isPrimaryPress(event)) {
            onPress?.()
        }
    }, [disabled, onPress, onPressOut, onPointerUp])

    const handleLostPointerCapture = useCallback((event: PointerEvent) => {
        isPressedRef.current = false
        setIsPressed(false)
        onLostPointerCapture?.(event)
    }, [onLostPointerCapture])

    return (
        <magerie-box
            style={resolvedStyle}
            onPointerEnter={handlePointerEnter}
            onPointerLeave={handlePointerLeave}
            onPointerDown={handlePointerDown}
            onPointerUp={handlePointerUp}
            onPointerMove={onPointerMove}
            onLostPointerCapture={handleLostPointerCapture}
            onLayout={onLayout}
            testID={testID}
            inactive={disabled}
        >
            {resolvedChildren}
        </magerie-box>
    )
}

export default Pressable
