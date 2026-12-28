// Every property is this one row: the label column, the value column, and
// the key mark's slot. The section header and the switch row share the
// column so a panel's values line up.

import React from "react"
import { View, Text } from "../../primitives"
import { Pressable } from "../Pressable"
import { Icon } from "../Icon"
import { SectionLabel } from "../SectionLabel"
import { useColors, useSizing, useSpacing, useTypography } from "../../theme"
import type { PropertyRowProps, PropertySectionProps } from "./types"

/** The label column's width. */
export const PROPERTY_LABEL_WIDTH = 120

/** The key mark's slot: the glyph and a control gap before it. */
function usePropertyKeySlot(): number {
    const sizing = useSizing()
    const spacing = useSpacing()
    return sizing.iconSizeSm + spacing.sm
}

export function PropertyRow({ label, keyMark, keySlot = true, onKey, labelWidth = PROPERTY_LABEL_WIDTH, testID, children }: PropertyRowProps) {
    const colors = useColors()
    const sizing = useSizing()
    const spacing = useSpacing()
    const t = useTypography()
    const keySlotWidth = usePropertyKeySlot()
    const slot = keySlot || keyMark !== undefined
    const glyph = keyMark && <Icon name="ui-key" size={sizing.iconSizeSm} color={keyMark === "on" ? colors.accent : colors.textSecondary} />
    return (
        <View testID={testID} style={{ flexDirection: "row", alignItems: "center", height: sizing.controlHeight, marginBottom: spacing.xs }}>
            <Text testID={testID ? `${testID}-label` : undefined} numberOfLines={1} style={{ width: labelWidth, paddingRight: spacing.sm, fontSize: t.fontSizeMd, color: colors.textSecondary }}>{label}</Text>
            <View style={{ flex: 1, flexDirection: "row", alignItems: "center" }}>{children}</View>
            {slot && <View style={{ width: keySlotWidth, alignItems: "flex-end" }}>
                {glyph && onKey
                    ? <Pressable testID={testID ? `${testID}-key` : undefined} onPress={onKey} style={{ hitSlop: spacing.xs }}>{glyph}</Pressable>
                    : glyph && <View testID={testID ? `${testID}-key` : undefined}>{glyph}</View>}
            </View>}
        </View>
    )
}

export function PropertySection({ title, testID }: PropertySectionProps) {
    const spacing = useSpacing()
    return <SectionLabel testID={testID} style={{ marginTop: spacing.sm, marginBottom: spacing.sm }}>{title}</SectionLabel>
}
