import React, { useCallback, useMemo, useRef } from "react"
import { View } from "../../primitives"
import { ReorderableItem } from "./ReorderableItem"
import { useReorderDrag } from "./useReorderDrag"
import { useAutoScroll } from "./useAutoScroll"
import type { ScrollableReorderableListProps, ReorderableRenderItemInfo } from "./types"

function defaultKeyExtractor<T>(item: T, index: number): string {
    if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>
        if (typeof obj.key === "string") return obj.key
        if (typeof obj.id === "string") return obj.id
        if (typeof obj.id === "number") return String(obj.id)
    }
    return String(index)
}

export function ScrollableReorderableList<T>({
    data,
    renderItem,
    keyExtractor = defaultKeyExtractor,
    itemHeight,
    onReorder,
    dragHandle = false,
    viewportHeight,
    style,
    testID,
}: ScrollableReorderableListProps<T>) {
    const scrollTestId = `${testID || "reorderable"}-scroll`
    const contentHeight = data.length * itemHeight

    // useAutoScroll runs before useReorderDrag, so its onTick reaches
    // recalculateTarget through this ref.
    const recalculateTargetRef = useRef<() => void>(() => {})

    const autoScroll = useAutoScroll({
        scrollElementTestId: scrollTestId,
        viewportHeight,
        contentHeight,
        onTick: () => recalculateTargetRef.current(),
    })

    const handleDragMove = useCallback((containerY: number) => {
        autoScroll.updateCursorY(containerY)
    }, [autoScroll.updateCursorY])

    const {
        state,
        containerProps,
        getItemPointerDown,
        getHandlePointerDown,
        getDisplacement,
        scrollOffsetAtStart,
        recalculateTarget,
    } = useReorderDrag({
        itemCount: data.length,
        itemHeight,
        dragHandle,
        onReorder,
        onDragMove: handleDragMove,
        scrollElementTestId: scrollTestId,
    })

    recalculateTargetRef.current = recalculateTarget

    const isDragging = state.phase === "dragging"
    const isSettling = state.phase === "settling"
    const isAnyDragging = isDragging || isSettling
    const settlingAfterReorder = isSettling

    const prevPhaseRef = React.useRef(state.phase)
    if (state.phase !== prevPhaseRef.current) {
        if (state.phase === "dragging" && prevPhaseRef.current !== "dragging") {
            autoScroll.start()
        } else if (state.phase !== "dragging" && prevPhaseRef.current === "dragging") {
            autoScroll.stop()
        }
        prevPhaseRef.current = state.phase
    }

    const items = useMemo(() => {
        return data.map((item, index) => {
            const isItemDragging = isDragging && state.sourceIndex === index
            const isGhost = isItemDragging

            const info: ReorderableRenderItemInfo<T> = {
                item,
                index,
                isDragging: isItemDragging,
                isAnyDragging,
                dragHandleProps: dragHandle ? {
                    onPointerDown: getHandlePointerDown(index),
                    testID: `${testID || "reorderable"}-handle-${index}`,
                } : undefined,
            }

            return (
                <View
                    key={keyExtractor(item, index)}
                    style={{
                        position: "absolute",
                        top: index * itemHeight,
                        left: 0,
                        right: 0,
                        height: itemHeight,
                    }}
                    onPointerDown={getItemPointerDown(index)}
                >
                    <ReorderableItem
                        itemHeight={itemHeight}
                        displacement={getDisplacement(index)}
                        isGhost={isGhost}
                        isAnyDragging={isAnyDragging}
                        noTransformTransition={settlingAfterReorder}
                        testID={`${testID || "reorderable"}-item-${index}`}
                    >
                        {renderItem(info)}
                    </ReorderableItem>
                </View>
            )
        })
    }, [data, renderItem, keyExtractor, itemHeight, isDragging, isAnyDragging,
        state.sourceIndex, dragHandle, getItemPointerDown, getHandlePointerDown,
        getDisplacement, settlingAfterReorder, testID])

    // From scrollOffsetAtStart, not the live scroll, so it stays on the cursor.
    const overlay = isDragging && state.sourceIndex !== null ? (
        <View
            testID={`${testID || "reorderable"}-overlay`}
            style={{
                position: "absolute",
                left: 0,
                right: 0,
                top: state.sourceIndex * itemHeight - scrollOffsetAtStart + state.dragOffsetY,
                height: itemHeight,
                opacity: 0.95,
                pointerEvents: "none",
            }}
        >
            {renderItem({
                item: data[state.sourceIndex],
                index: state.sourceIndex,
                isDragging: true,
                isAnyDragging: true,
                dragHandleProps: dragHandle ? {
                    onPointerDown: () => {},
                    testID: `${testID || "reorderable"}-overlay-handle`,
                } : undefined,
            })}
        </View>
    ) : null

    return (
        <View
            testID={testID}
            style={{
                position: "relative",
                height: viewportHeight,
                overflow: "hidden",
                ...(typeof style === "object" && style ? style : {}),
            }}
            {...containerProps}
        >
            {/* Scrolls */}
            <View
                testID={scrollTestId}
                style={{ flex: 1 }}
                scrollEnabled={!isDragging}
                contentSize={{ width: 0, height: contentHeight }}
            >
                {items}
            </View>

            {/* Outside the scroller, so it stays at the cursor. */}
            {overlay}
        </View>
    )
}
