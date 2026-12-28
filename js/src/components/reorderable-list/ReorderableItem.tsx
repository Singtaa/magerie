// Primitive props only, so React.memo compares cheaply.

import React from "react"
import { View } from "../../primitives"

interface ReorderableItemProps {
    children: React.ReactNode
    itemHeight: number
    displacement: number
    isGhost: boolean
    isAnyDragging: boolean
    /** Settling after a reorder: snap. */
    noTransformTransition: boolean
    testID?: string
}

function ReorderableItemInner({
    children,
    itemHeight,
    displacement,
    isGhost,
    isAnyDragging,
    noTransformTransition,
    testID,
}: ReorderableItemProps) {
    const opacity = isGhost ? 0 : 1

    const transition = (isGhost || noTransformTransition)
        ? "none"
        : isAnyDragging
            ? "transform 150ms"
            : "none"

    // Keeps hover off the other items during a drag.
    const pointerEvents = (isAnyDragging && !isGhost) ? "none" as const : "auto" as const

    return (
        <View
            testID={testID}
            style={{
                height: itemHeight,
                opacity,
                transition,
                transform: [{ translateY: displacement }],
                pointerEvents,
            }}
        >
            {children}
        </View>
    )
}

export const ReorderableItem = React.memo(ReorderableItemInner)
