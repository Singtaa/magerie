// The node-body row convention (26px high, 8px under, 6px padding). With
// `onPress` the whole row is a Pressable, so the label flips a toggle.

import React from "react"
import { View } from "../../primitives"
import { Pressable } from "../Pressable"
import { NodeControlLabel } from "./NodeControlLabel"
import type { PointerEvent } from "../../styles"
import type { LayoutEvent } from "../../styles"
import type { NodeParamRowProps } from "./types"

export const NODE_PARAM_ROW_HEIGHT = 26
const NODE_PARAM_ROW_MARGIN_BOTTOM = 8
export const NODE_PARAM_ROW_PADDING_X = 6

export function NodeParamRow({
    label,
    tooltip,
    onPress,
    onLayout,
    testID,
    children,
}: NodeParamRowProps) {
    const style = {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        height: NODE_PARAM_ROW_HEIGHT,
        marginBottom: NODE_PARAM_ROW_MARGIN_BOTTOM,
        paddingHorizontal: NODE_PARAM_ROW_PADDING_X,
    }

    const inner = (
        <>
            {label !== undefined && <NodeControlLabel label={label} tooltip={tooltip} />}
            {children}
        </>
    )

    if (onPress) {
        const pressable = (
            <Pressable
                testID={testID}
                onPress={onPress}
                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                style={style}
            >
                {inner}
            </Pressable>
        )
        if (onLayout) {
            return <View onLayout={onLayout as (e: LayoutEvent) => void}>{pressable}</View>
        }
        return pressable
    }

    return (
        <View testID={testID} style={style} onLayout={onLayout as ((e: LayoutEvent) => void) | undefined}>
            {inner}
        </View>
    )
}
