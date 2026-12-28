// A boolean property ("Shown") as an ordinary row: its label in the label
// column, the switch at the value column's start; the whole row presses.

import React from "react"
import { Text } from "../../primitives"
import { Pressable } from "../Pressable"
import { Switch } from "../Switch"
import { useColors, useSizing, useSpacing, useTypography } from "../../theme"
import { PROPERTY_LABEL_WIDTH } from "./PropertyRow"
import type { PropertySwitchProps } from "./types"

export function PropertySwitch({ label, value, onChange, testID }: PropertySwitchProps) {
    const colors = useColors()
    const sizing = useSizing()
    const spacing = useSpacing()
    const t = useTypography()
    return (
        <Pressable testID={testID} onPress={() => onChange(!value)} style={{ flexDirection: "row", alignItems: "center", height: sizing.controlHeight, marginBottom: spacing.xs }}>
            <Text testID={testID ? `${testID}-label` : undefined} numberOfLines={1} style={{ width: PROPERTY_LABEL_WIDTH, paddingRight: spacing.sm, fontSize: t.fontSizeMd, color: colors.textSecondary }}>{label}</Text>
            {/* Straight after the label column: the value column's start. */}
            <Switch value={value} onChange={onChange} testID={testID ? `${testID}-switch` : undefined} />
        </Pressable>
    )
}
