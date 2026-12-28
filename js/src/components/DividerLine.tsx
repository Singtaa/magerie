// Not Divider.tsx: it would collide with the `divider/` folder on
// case-insensitive filesystems.
//
// colors.border is the only token that shows as a divider on Carbon
// (borderSubtle disappears).

import React from "react"
import { View } from "../primitives"
import { useColors } from "../theme"

export interface DividerProps {
    /** Default "horizontal" (a row separator). */
    orientation?: "horizontal" | "vertical"
    /** From both ends. */
    inset?: number
    /** Across the line: top/bottom for horizontal. */
    margin?: number
    /** For surfaces with their own separator token. */
    color?: string
    testID?: string
}

export function Divider({
    orientation = "horizontal",
    inset = 0,
    margin = 0,
    color,
    testID,
}: DividerProps) {
    const colors = useColors()
    const horizontal = orientation === "horizontal"

    return (
        <View
            testID={testID}
            style={{
                backgroundColor: color ?? colors.border,
                ...(horizontal
                    ? {
                        height: 1,
                        alignSelf: "stretch",
                        marginLeft: inset,
                        marginRight: inset,
                        marginTop: margin,
                        marginBottom: margin,
                    }
                    : {
                        width: 1,
                        alignSelf: "stretch",
                        marginTop: inset,
                        marginBottom: inset,
                        marginLeft: margin,
                        marginRight: margin,
                    }),
            }}
        />
    )
}
