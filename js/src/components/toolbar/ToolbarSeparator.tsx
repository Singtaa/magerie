import React from "react"
import { View } from "../../primitives"
import { useColors } from "../../theme"
import type { ToolbarSeparatorProps } from "./types"

const SEPARATOR_INSET = 6

export function ToolbarSeparator({ orientation }: ToolbarSeparatorProps) {
    const colors = useColors()
    if (orientation === "vertical") {
        return (
            <View
                style={{
                    width: 1,
                    alignSelf: "stretch",
                    marginVertical: SEPARATOR_INSET,
                    backgroundColor: colors.border,
                }}
            />
        )
    }
    return (
        <View
            style={{
                height: 1,
                alignSelf: "stretch",
                marginHorizontal: SEPARATOR_INSET,
                backgroundColor: colors.border,
            }}
        />
    )
}
