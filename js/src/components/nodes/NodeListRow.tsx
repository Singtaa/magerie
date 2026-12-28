// Row chrome only (Pressable, hover/selected/drop-target look, click to
// select, right-click menu, drag handle); content comes through `leading`,
// `children` and `trailing`. Styled like a node, since it began in the
// Layers popover on an Image node.

import React, { useCallback, useRef } from "react"
import { View } from "../../primitives"
import { Pressable } from "../Pressable"
import { Icon } from "../Icon"
import { useColors, useNodeGraph } from "../../theme"
import type { DragHandleProps } from "../reorderable-list"
import type { PointerEvent } from "../../styles"
import type { NodeListRowProps } from "./types"

export const NODE_LIST_ROW_HEIGHT = 50
const NODE_LIST_ROW_PADDING_X = 8
export const NODE_LIST_ROW_GAP = 8
const NODE_LIST_ROW_DRAG_HANDLE_WIDTH = 16
const NODE_LIST_ROW_DRAG_HANDLE_HEIGHT = 24

export function NodeListRow({
    testID,
    selected = false,
    dropTarget = false,
    dragHandleProps,
    leading,
    children,
    trailing,
    onSelect,
    onContextMenu,
    rowHeight = NODE_LIST_ROW_HEIGHT,
}: NodeListRowProps) {
    const colors = useColors()
    const ng = useNodeGraph()

    const handlePress = useCallback(() => {
        onSelect?.()
    }, [onSelect])

    const handlePointerDown = useCallback((e: PointerEvent) => {
        // Left-click is Pressable's onPress, on release.
        if (e.button === 2 && onContextMenu) {
            e.stopPropagation()
            onContextMenu({ x: e.x, y: e.y })
        }
    }, [onContextMenu])

    return (
        <Pressable
            testID={testID}
            onPress={handlePress}
            onPointerDown={handlePointerDown}
            style={{
                height: rowHeight,
                flexDirection: "row",
                alignItems: "center",
                paddingHorizontal: NODE_LIST_ROW_PADDING_X,
                gap: NODE_LIST_ROW_GAP,
                backgroundColor: colors.nodeBackground,
                borderWidth: ng.nodeBorderWidth,
                borderColor: dropTarget ? colors.accent
                    : selected ? colors.nodeSelected : colors.nodeBorder,
                borderRadius: ng.nodeBorderRadius,
                boxShadow: dropTarget
                    ? `inset 0 1px 2 ${colors.nodeTopHighlight}, 0 0 8px ${colors.accent}`
                    : `inset 0 1px 2 ${colors.nodeTopHighlight}`,
                overflow: "hidden",
            }}
        >
            {dragHandleProps && (
                <View
                    {...dragHandleProps}
                    style={{
                        width: NODE_LIST_ROW_DRAG_HANDLE_WIDTH,
                        height: NODE_LIST_ROW_DRAG_HANDLE_HEIGHT,
                        alignItems: "center",
                        justifyContent: "center",
                        // Cancels the row padding, so the grip hugs the leading edge.
                        marginLeft: -4,
                    }}
                >
                    <Icon name="ui-grip-vertical" size={12} color={colors.textSecondary} />
                </View>
            )}
            {leading}
            <View style={{ flex: 1, flexDirection: "row", alignItems: "center" }}>
                {children}
            </View>
            {trailing}
        </Pressable>
    )
}
