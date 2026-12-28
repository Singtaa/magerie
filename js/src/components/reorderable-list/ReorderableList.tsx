// Fixed-height rows; a drag is a ghost (the row keeps its slot) plus an overlay.

import React, { useMemo } from "react"
import { View } from "../../primitives"
import { ReorderableItem } from "./ReorderableItem"
import { useReorderDrag } from "./useReorderDrag"
import type { ReorderableListProps, ReorderableRenderItemInfo } from "./types"

function defaultKeyExtractor<T>(item: T, index: number): string {
    if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>
        if (typeof obj.key === "string") return obj.key
        if (typeof obj.id === "string") return obj.id
        if (typeof obj.id === "number") return String(obj.id)
    }
    return String(index)
}

export function ReorderableList<T>({
    data,
    renderItem,
    keyExtractor = defaultKeyExtractor,
    itemHeight,
    onReorder,
    dragHandle = false,
    style,
    testID,
}: ReorderableListProps<T>) {
    const {
        state,
        containerProps,
        getItemPointerDown,
        getHandlePointerDown,
        getDisplacement,
    } = useReorderDrag({
        itemCount: data.length,
        itemHeight,
        dragHandle,
        onReorder,
    })

    const isDragging = state.phase === "dragging"
    const isSettling = state.phase === "settling"
    const isAnyDragging = isDragging || isSettling
    const settlingAfterReorder = isSettling // items snap while settling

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

    const overlay = isDragging && state.sourceIndex !== null ? (
        <View
            testID={`${testID || "reorderable"}-overlay`}
            style={{
                position: "absolute",
                left: 0,
                right: 0,
                top: state.sourceIndex * itemHeight + state.dragOffsetY,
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
                height: data.length * itemHeight,
                overflow: isAnyDragging ? "visible" : "hidden",
                ...(typeof style === "object" && style ? style : {}),
            }}
            {...containerProps}
        >
            {items}
            {overlay}
        </View>
    )
}
