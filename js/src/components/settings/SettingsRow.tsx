// For controls the specific Settings* rows don't cover (a button, a
// thumbnail picker).

import React from "react"
import { View } from "../../primitives"
import { Text } from "../../primitives"
import { BodyText } from "../../primitives"
import { Pressable } from "../Pressable"
import { useColors, useFullScreenTypography, useSpacing, FULL_SCREEN_ROW_HEIGHT } from "../../theme"
import type { SettingsRowProps } from "./types"

export function SettingsRow({ label, description, onPress, testID, controlMinWidth, children }: SettingsRowProps) {
    const colors = useColors()
    const typo = useFullScreenTypography()
    const sp = useSpacing()

    // Off-token on purpose: 4 is cramped, 8 too loose for stacked row text.
    const labelDescGap = 6

    // With a control minimum, both halves start from it and grow equally: the
    // same half/half split while the control fits in half the row, and a wrap
    // (the control on its own full-width line) once it doesn't. The slot's
    // vertical padding is the gap after a wrap; on one line it sits inside
    // the row's minHeight.
    const wraps = controlMinWidth !== undefined
    const itemFlex = wraps
        ? { flexGrow: 1, flexShrink: 1, flexBasis: controlMinWidth }
        : { flex: 1 }
    const rowWrap = wraps ? { flexWrap: "wrap" as const } : null
    const labelBlock = (
        <View style={{ ...itemFlex, flexDirection: "column", gap: labelDescGap }}>
            <Text testID={testID ? `${testID}-label` : undefined} style={{
                color: colors.textPrimary,
                fontSize: typo.fontSizeLg,
            }}>
                {label}
            </Text>
            {description && (
                // BodyText: a wrapped last line's descender must count in the box.
                <BodyText testID={testID ? `${testID}-description` : undefined} style={{
                    color: colors.textSecondary,
                    fontSize: typo.fontSizeSm,
                }}>
                    {description}
                </BodyText>
            )}
        </View>
    )

    const content = (
        <>
            {labelBlock}
            <View style={{
                ...itemFlex,
                ...(wraps ? { minWidth: controlMinWidth, paddingVertical: sp.xs } : null),
                flexDirection: "row",
                alignItems: "center",
            }}>
                {children}
            </View>
        </>
    )

    if (onPress) {
        return (
            <Pressable
                testID={testID}
                onPress={onPress}
                style={{
                    flexDirection: "row",
                    ...rowWrap,
                    alignItems: description ? "flex-start" : "center",
                    minHeight: FULL_SCREEN_ROW_HEIGHT,
                    paddingVertical: description ? sp.sm : 0,
                }}
            >
                {content}
            </Pressable>
        )
    }

    return (
        <View
            testID={testID}
            style={{
                flexDirection: "row",
                ...rowWrap,
                alignItems: description ? "flex-start" : "center",
                minHeight: FULL_SCREEN_ROW_HEIGHT,
                paddingVertical: description ? sp.sm : 0,
            }}
        >
            {content}
        </View>
    )
}
