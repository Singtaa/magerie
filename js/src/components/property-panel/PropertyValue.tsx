// A row's value: one box (text, a colour's swatch, a choice's chevron), or
// one box an axis. A press hands back the box's screen rect; the caller
// owns the menu or picker it opens.

import React, { useRef } from "react"
import { View, Text } from "../../primitives"
import { Pressable } from "../Pressable"
import { Icon } from "../Icon"
import { useColors, useSizing, useSpacing, useTypography } from "../../theme"
import type { PropertyAnchor, PropertyAxesProps, PropertyValueProps } from "./types"

type RectSource = { getScreenRect?: () => PropertyAnchor } | null

function useBoxStyle(tight: boolean) {
    const colors = useColors()
    const sizing = useSizing()
    const spacing = useSpacing()
    const pad = tight ? spacing.xs : spacing.sm
    return {
        flex: 1,
        height: sizing.controlHeight,
        borderRadius: sizing.radiusSm,
        backgroundColor: colors.backgroundTertiary,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        paddingLeft: pad,
        paddingRight: pad,
        gap: spacing.sm,
    }
}

/** A box that presses with its rect: the rect is read at press-in, where the
 *  event names the element. */
function Box({ testID, style, onPress, children }: { testID?: string; style: object; onPress?: (anchor: PropertyAnchor) => void; children: React.ReactNode }) {
    const rect = useRef<PropertyAnchor | null>(null)
    if (!onPress) return <View testID={testID} style={style}>{children}</View>
    return (
        <Pressable
            testID={testID}
            style={style}
            onPressIn={e => { rect.current = (e.currentTarget as RectSource)?.getScreenRect?.() ?? null }}
            onPress={() => { if (rect.current) onPress(rect.current) }}
        >
            {children}
        </Pressable>
    )
}

export function PropertyValue({ text, swatch, choice, onPress, testID }: PropertyValueProps) {
    const colors = useColors()
    const sizing = useSizing()
    const t = useTypography()
    const box = useBoxStyle(false)
    return (
        <Box testID={testID} style={box} onPress={onPress}>
            {swatch !== undefined && <View testID={testID ? `${testID}-swatch` : undefined} style={{ width: sizing.iconSizeSm, height: sizing.iconSizeSm, borderRadius: sizing.radiusSm, backgroundColor: swatch }} />}
            <Text testID={testID ? `${testID}-text` : undefined} numberOfLines={1} style={{ flex: 1, fontSize: t.fontSizeMd, color: colors.text }}>{text}</Text>
            {choice && <Icon name="ui-chevron-down" size={sizing.iconSizeSm} color={colors.textSecondary} />}
        </Box>
    )
}

export function PropertyAxes({ values, onPress, testID }: PropertyAxesProps) {
    const colors = useColors()
    const spacing = useSpacing()
    const t = useTypography()
    const box = useBoxStyle(true)
    return (
        <View style={{ flex: 1, flexDirection: "row", gap: spacing.xs }}>
            {values.map((v, i) => (
                <Box key={i} testID={testID ? `${testID}-${i}` : undefined} style={box} onPress={onPress && (anchor => onPress(i, anchor))}>
                    <Text numberOfLines={1} style={{ flex: 1, fontSize: t.fontSizeMd, color: colors.text }}>{v}</Text>
                </Box>
            ))}
        </View>
    )
}
