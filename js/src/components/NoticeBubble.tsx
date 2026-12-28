// A one-line notice in the tooltip's material: why something did nothing.
// The board's refused wire drop (#1060) and the Action Bar's refused replay
// or bind say it this way. The caller places it (absolute left / top or
// bottom); it never takes the pointer.

import React from "react"
import { View, Text } from "../primitives"
import { useShadows, useSizing, useSpacing, useTooltipColors, useTypography } from "../theme"
import type { ViewStyle } from "../styles"

export interface NoticeBubbleProps {
    testID: string
    text: string
    /** Where it sits: absolute placement, a z order. */
    style?: ViewStyle
}

export function NoticeBubble({ testID, text, style }: NoticeBubbleProps) {
    const tooltip = useTooltipColors()
    const typo = useTypography()
    const sp = useSpacing()
    const sizing = useSizing()
    const shadows = useShadows()
    return (
        // eslint-disable-next-line magerie/no-hand-built-pill -- a sentence, not a key pill
        <View
            testID={testID}
            style={{
                position: "absolute",
                backgroundColor: tooltip.background,
                borderWidth: 1,
                borderColor: tooltip.border,
                borderRadius: sizing.radiusMd,
                boxShadow: shadows.md,
                paddingHorizontal: sp.md,
                paddingVertical: sp.sm,
                ...style,
                pointerEvents: "none",
            }}
        >
            <Text testID={`${testID}-text`} style={{ color: tooltip.text, fontSize: typo.fontSizeMd, fontWeight: typo.fontWeightMedium }}>
                {text}
            </Text>
        </View>
    )
}
