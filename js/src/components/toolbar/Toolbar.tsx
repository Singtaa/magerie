// For floating frosted pills use a bespoke container: the divider and extent
// here fight the pill chrome.

import React from "react"
import { View } from "../../primitives"
import { useColors } from "../../theme"
import type { ToolbarProps } from "./types"

export const TOOLBAR_ROW_HEIGHT = 32
export const TOOLBAR_COLUMN_WIDTH = 48
const TOOLBAR_DEFAULT_GAP = 4
const TOOLBAR_ROW_PADDING_X = 8
const TOOLBAR_COLUMN_PADDING_Y = 8

export function Toolbar({
    direction,
    extent,
    backgroundColor,
    divider = false,
    gap = TOOLBAR_DEFAULT_GAP,
    paddingHorizontal,
    paddingVertical,
    testID,
    children,
}: ToolbarProps) {
    const colors = useColors()
    const isRow = direction === "row"

    const resolvedExtent = extent ?? (isRow ? TOOLBAR_ROW_HEIGHT : TOOLBAR_COLUMN_WIDTH)
    const resolvedBackground = backgroundColor ?? (isRow ? colors.backgroundSecondary : colors.background)
    const resolvedPaddingX = paddingHorizontal ?? (isRow ? TOOLBAR_ROW_PADDING_X : 0)
    const resolvedPaddingY = paddingVertical ?? (isRow ? 0 : TOOLBAR_COLUMN_PADDING_Y)

    // The outer box carries the extent, so the testID rect includes the divider.
    return (
        <View
            testID={testID}
            style={{
                ...(isRow
                    ? { height: resolvedExtent }
                    : { width: resolvedExtent }),
                flexDirection: isRow ? "column" : "row",
            }}
        >
            <View
                style={{
                    flex: 1,
                    flexDirection: isRow ? "row" : "column",
                    alignItems: "center",
                    paddingHorizontal: resolvedPaddingX,
                    paddingVertical: resolvedPaddingY,
                    backgroundColor: resolvedBackground,
                    gap,
                }}
            >
                {children}
            </View>
            {divider && (
                <View
                    style={isRow
                        ? { height: 1, backgroundColor: colors.border }
                        : { width: 1, backgroundColor: colors.border }
                    }
                />
            )}
        </View>
    )
}
