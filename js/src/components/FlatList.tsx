// Native scroll plus JS windowing, so React reconciles only visible items
// and a buffer.

import React, { useCallback, useMemo, useState } from "react"
import { View } from "../primitives"
import type { ViewStyle, StyleProp, LayoutEvent } from "../styles"
import type { ItemLayout, ListRenderItemInfo } from "./types"

export interface FlatListProps<T> {
    data: ReadonlyArray<T>
    renderItem: (info: ListRenderItemInfo<T>) => React.ReactElement | null
    keyExtractor?: (item: T, index: number) => string
    getItemLayout?: (data: ReadonlyArray<T> | null, index: number) => ItemLayout
    itemHeight?: number
    itemWidth?: number
    horizontal?: boolean
    /** Items buffered beyond each edge of the visible window. */
    windowSize?: number
    /** Rendered before the first layout. */
    initialNumToRender?: number
    scrollEnabled?: boolean
    onScroll?: (event: { x: number; y: number; deltaX: number; deltaY: number }) => void
    onScrollBegin?: () => void
    onScrollEnd?: () => void
    onEndReached?: () => void
    onEndReachedThreshold?: number
    style?: StyleProp<ViewStyle>
    contentContainerStyle?: StyleProp<ViewStyle>
    ListHeaderComponent?: React.ReactElement | (() => React.ReactElement) | null
    ListFooterComponent?: React.ReactElement | (() => React.ReactElement) | null
    ListEmptyComponent?: React.ReactElement | (() => React.ReactElement) | null
    testID?: string
}

function defaultKeyExtractor<T>(item: T, index: number): string {
    if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>
        if (typeof obj.key === "string") return obj.key
        if (typeof obj.id === "string") return obj.id
        if (typeof obj.id === "number") return String(obj.id)
    }
    return String(index)
}

const SEPARATORS = {
    highlight: () => {},
    unhighlight: () => {},
    updateProps: () => {},
}

export function FlatList<T>({
    data,
    renderItem,
    keyExtractor = defaultKeyExtractor,
    itemHeight,
    itemWidth,
    horizontal = false,
    windowSize = 5,
    initialNumToRender = 20,
    scrollEnabled = true,
    onScroll,
    style,
    ListEmptyComponent,
    testID,
}: FlatListProps<T>) {
    const itemSize = horizontal ? (itemWidth || 100) : (itemHeight || 50)

    // Tracked in React from the deltas, to know which slice to reconcile.
    const [scrollOffset, setScrollOffset] = useState(0)
    const [containerExtent, setContainerExtent] = useState(0)

    const totalExtent = data.length * itemSize
    const contentSize = useMemo(() => ({
        width: horizontal ? totalExtent : 0,
        height: horizontal ? 0 : totalExtent,
    }), [totalExtent, horizontal])

    const handleScroll = useCallback((e: unknown) => {
        const event = e as { deltaX: number; deltaY: number }
        // The native box moves content by MINUS the delta (a negative deltaY
        // scrolls down); the window must follow or it drifts off the rows.
        const delta = -(horizontal ? event.deltaX : event.deltaY)
        setScrollOffset(prev => {
            const max = Math.max(0, totalExtent - containerExtent)
            return Math.max(0, Math.min(max, prev + delta))
        })
        onScroll?.({ x: 0, y: 0, deltaX: event.deltaX, deltaY: event.deltaY })
    }, [horizontal, totalExtent, containerExtent, onScroll])

    const handleLayout = useCallback((layout: LayoutEvent) => {
        const extent = horizontal ? layout.width : layout.height
        setContainerExtent(prev => (Math.abs(prev - extent) > 0.5 ? extent : prev))
    }, [horizontal])

    // The buffer keeps edges from flashing empty while React commits.
    const { startIndex, endIndex } = useMemo(() => {
        if (data.length === 0) return { startIndex: 0, endIndex: 0 }

        if (containerExtent <= 0) {
            return { startIndex: 0, endIndex: Math.min(data.length, initialNumToRender) }
        }

        const visibleCount = Math.ceil(containerExtent / itemSize)
        const firstVisible = Math.floor(scrollOffset / itemSize)
        const start = Math.max(0, firstVisible - windowSize)
        const end = Math.min(data.length, firstVisible + visibleCount + windowSize)
        return { startIndex: start, endIndex: end }
    }, [data.length, containerExtent, itemSize, scrollOffset, windowSize, initialNumToRender])

    const containerStyle: ViewStyle = {
        overflow: "hidden",
        ...(typeof style === "object" && style ? style : {}),
    }

    if (data.length === 0 && ListEmptyComponent) {
        const emptyElement = typeof ListEmptyComponent === "function"
            ? <ListEmptyComponent />
            : ListEmptyComponent
        return (
            <View testID={testID} style={containerStyle} onLayout={handleLayout}>
                {emptyElement}
            </View>
        )
    }

    // Direct children of the scroll container, for native culling.
    const visibleItems: React.ReactNode[] = []
    for (let index = startIndex; index < endIndex; index++) {
        const item = data[index]
        const key = keyExtractor(item, index)
        const offset = index * itemSize
        visibleItems.push(
            <View
                key={key}
                style={{
                    position: "absolute",
                    [horizontal ? "left" : "top"]: offset,
                    ...(horizontal
                        ? { top: 0, bottom: 0, width: itemSize }
                        : { left: 0, right: 0, height: itemSize }
                    ),
                }}
            >
                {renderItem({ item, index, separators: SEPARATORS })}
            </View>
        )
    }

    return (
        <View
            testID={testID}
            style={containerStyle}
            scrollEnabled={scrollEnabled}
            contentSize={contentSize}
            onLayout={handleLayout}
            onScroll={handleScroll}
        >
            {visibleItems}
        </View>
    )
}

export default FlatList
