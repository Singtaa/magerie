// One rounded card in a properties column: an object's name and kind, then
// its sections and rows.

import React from "react"
import { View, Text } from "../../primitives"
import { Keycap } from "../../keycap"
import { useColors, useSizing, useSpacing, useTypography } from "../../theme"
import type { PropertyCardProps, PropertyTitleProps } from "./types"

/** The card's header, alone: a floating panel's title in its own frame. */
export function PropertyTitle({ title, type, testID }: PropertyTitleProps) {
    const colors = useColors()
    const spacing = useSpacing()
    const t = useTypography()
    return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, marginBottom: spacing.md }}>
            <Text testID={testID} numberOfLines={1} style={{ flexShrink: 1, fontSize: t.fontSizeXl, fontWeight: t.fontWeightSemibold, color: colors.text }}>{title}</Text>
            {type !== undefined && <Keycap label={type} size="md" />}
        </View>
    )
}

export function PropertyCard({ title, type, fill, testID, children }: PropertyCardProps) {
    const colors = useColors()
    const sizing = useSizing()
    const spacing = useSpacing()
    return (
        <View testID={testID} style={{
            backgroundColor: colors.backgroundSecondary,
            borderRadius: sizing.radiusMd,
            borderWidth: 1,
            borderColor: colors.border,
            overflow: "hidden",
            padding: spacing.md,
            ...(fill ? { flex: 1 } : null),
        }}>
            {title !== undefined && <PropertyTitle title={title} type={type} testID={testID ? `${testID}-title` : undefined} />}
            {children}
        </View>
    )
}
