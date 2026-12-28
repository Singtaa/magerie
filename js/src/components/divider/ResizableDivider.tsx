import React, { useState, useCallback, useRef } from "react"
import { View } from "../../primitives"
import { useColors } from "../../theme"
import type { PointerEvent } from "../../styles"
import type { ResizableDividerProps } from "./types"

export function ResizableDivider({
    direction,
    size,
    onSizeChange,
    minSize = 100,
    maxSize = 800,
    thickness = 6,
}: ResizableDividerProps) {
    const colors = useColors()
    const [isHovered, setIsHovered] = useState(false)
    const [isActive, setIsActive] = useState(false)

    const isDraggingRef = useRef(false)
    const dragStartPosRef = useRef(0)
    const dragStartSizeRef = useRef(0)

    const handlePointerDown = useCallback((e: PointerEvent) => {
        if (e.button !== 0) return
        isDraggingRef.current = true
        dragStartPosRef.current = direction === "vertical" ? e.x : e.y
        dragStartSizeRef.current = size
        setIsActive(true)
        magerie.findElementByTestId("resizable-divider")?.setPointerCapture?.()
    }, [direction, size])

    const handlePointerMove = useCallback((e: PointerEvent) => {
        if (!isDraggingRef.current) return
        const pos = direction === "vertical" ? e.x : e.y
        const delta = pos - dragStartPosRef.current
        const newSize = Math.max(
            minSize,
            Math.min(maxSize, dragStartSizeRef.current + delta)
        )
        onSizeChange(newSize)
    }, [direction, minSize, maxSize, onSizeChange])

    const handlePointerUp = useCallback(() => {
        if (isDraggingRef.current) {
            isDraggingRef.current = false
            setIsActive(false)
            magerie.findElementByTestId("resizable-divider")?.releasePointerCapture?.()
        }
    }, [])

    const isVertical = direction === "vertical"

    return (
        <View
            testID="resizable-divider"
            style={{
                [isVertical ? "width" : "height"]: thickness,
                // Idle is colors.border: borderSubtle is invisible on Carbon, and the
                // split must stay findable.
                backgroundColor: isActive
                    ? colors.accent
                    : isHovered
                        ? colors.surfaceHover
                        : colors.border,
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerEnter={() => setIsHovered(true)}
            onPointerLeave={() => setIsHovered(false)}
        />
    )
}
