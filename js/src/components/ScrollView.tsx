import React, { useState, useCallback, useRef, useEffect } from "react"
import { View } from "../primitives"
import type { ViewStyle, StyleProp, ScrollEvent, LayoutEvent } from "../styles"

export interface ScrollViewProps {
    style?: StyleProp<ViewStyle>
    contentContainerStyle?: StyleProp<ViewStyle>
    children?: React.ReactNode

    horizontal?: boolean

    // Max scroll offset (legacy).
    contentWidth?: number
    contentHeight?: number
    // Total content size; max offsets come from the measured viewport.
    contentSize?: { width: number; height: number }

    scrollEnabled?: boolean
    initialScrollX?: number
    initialScrollY?: number

    onScroll?: (event: { x: number; y: number; deltaX: number; deltaY: number }) => void
    onScrollBegin?: () => void
    onScrollEnd?: () => void
    onLayout?: (event: LayoutEvent) => void

    testID?: string
}

/** Scrolls by translating an inner container under overflow:hidden. Content
 *  size is measured unless `contentSize` is given. */
export function ScrollView({
    style,
    contentContainerStyle,
    children,
    horizontal = false,
    contentWidth,
    contentHeight,
    contentSize,
    scrollEnabled = true,
    initialScrollX = 0,
    initialScrollY = 0,
    onScroll,
    onScrollBegin,
    onScrollEnd,
    onLayout,
    testID,
}: ScrollViewProps) {
    const scrollXRef = useRef(initialScrollX)
    const scrollYRef = useRef(initialScrollY)

    const [viewportSize, setViewportSize] = useState<{ width: number; height: number } | null>(null)

    const [measuredContentSize, setMeasuredContentSize] = useState<{ width: number; height: number } | null>(null)

    const [, setRenderCount] = useState(0)

    const effectiveContentSize = contentSize ?? measuredContentSize

    const maxScrollX = effectiveContentSize && viewportSize
        ? Math.max(0, effectiveContentSize.width - viewportSize.width)
        : contentWidth
    const maxScrollY = effectiveContentSize && viewportSize
        ? Math.max(0, effectiveContentSize.height - viewportSize.height)
        : contentHeight

    const handleLayout = useCallback((event: LayoutEvent) => {
        setViewportSize({ width: event.width, height: event.height })
        onLayout?.(event)
    }, [onLayout])

    const handleContentLayout = useCallback((event: LayoutEvent) => {
        setMeasuredContentSize({ width: event.width, height: event.height })
    }, [])

    const isScrollingRef = useRef(false)
    const scrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    const handleScroll = useCallback((event: ScrollEvent) => {
        if (!scrollEnabled) return

        if (!isScrollingRef.current) {
            isScrollingRef.current = true
            onScrollBegin?.()
        }

        if (scrollTimeoutRef.current) {
            clearTimeout(scrollTimeoutRef.current)
        }

        scrollTimeoutRef.current = setTimeout(() => {
            isScrollingRef.current = false
            onScrollEnd?.()
        }, 150)

        // Inverted for natural scrolling.
        const deltaX = horizontal ? -event.deltaX : 0
        const deltaY = horizontal ? 0 : -event.deltaY

        let newX = scrollXRef.current + deltaX
        let newY = scrollYRef.current + deltaY

        newX = Math.max(0, newX)
        newY = Math.max(0, newY)
        if (maxScrollX !== undefined) {
            newX = Math.min(newX, maxScrollX)
        }
        if (maxScrollY !== undefined) {
            newY = Math.min(newY, maxScrollY)
        }

        scrollXRef.current = newX
        scrollYRef.current = newY

        onScroll?.({
            x: newX,
            y: newY,
            deltaX: event.deltaX,
            deltaY: event.deltaY,
        })

        // Offsets live in refs: re-render to apply them.
        setRenderCount(n => n + 1)
    }, [scrollEnabled, horizontal, maxScrollX, maxScrollY, onScroll, onScrollBegin, onScrollEnd])

    useEffect(() => {
        return () => {
            if (scrollTimeoutRef.current) {
                clearTimeout(scrollTimeoutRef.current)
            }
        }
    }, [])

    const containerStyle: ViewStyle = {
        overflow: "hidden",
        ...(typeof style === "object" && style ? style : {}),
    }

    // Absolute so it doesn't size the container; stretched across the
    // non-scrolling axis.
    const contentStyle: ViewStyle = {
        position: "absolute",
        left: 0,
        top: 0,
        ...(horizontal ? { bottom: 0 } : { right: 0 }),
        transform: [
            { translateX: -scrollXRef.current },
            { translateY: -scrollYRef.current },
        ],
        ...(typeof contentContainerStyle === "object" && contentContainerStyle ? contentContainerStyle : {}),
    }

    return (
        <View style={containerStyle} onScroll={handleScroll} onLayout={handleLayout} testID={testID}>
            <View style={contentStyle} onLayout={handleContentLayout}>
                {children}
            </View>
        </View>
    )
}

export default ScrollView
