import React, { useMemo } from "react"
import { View } from "../primitives"
import { Keycap } from "../keycap"
import { Text } from "../primitives"
import { useCommandShortcut, formatShortcutForDisplay } from "../keybindings"
import { useColors } from "../theme"
import type { ViewStyle, TextStyle, StyleProp } from "../styles"

export interface ShortcutHintProps {
    /** e.g. "Cmd+S"; wins over `commandType`. */
    shortcut?: string
    commandType?: string
    label?: string
    style?: StyleProp<TextStyle>
    labelStyle?: StyleProp<TextStyle>
    /** As a keycap. */
    badge?: boolean
    testID?: string
}

const defaultShortcutStyle: TextStyle = {
    fontSize: 11,
}

const defaultLabelBaseStyle: TextStyle = {
    fontSize: 11,
}

const rowStyle: ViewStyle = {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
}

export function ShortcutHint({
    shortcut: directShortcut,
    commandType,
    label,
    style,
    labelStyle,
    badge = false,
    testID,
}: ShortcutHintProps) {
    const colors = useColors()

    const defaultLabelStyle = useMemo<TextStyle>(() => ({
        ...defaultLabelBaseStyle,
        color: colors.textSecondary,
    }), [colors.textSecondary])

    const registryShortcut = useCommandShortcut(commandType ?? "")

    const shortcut = directShortcut ?? registryShortcut

    if (!shortcut) {
        return null
    }

    const displayShortcut = formatShortcutForDisplay(shortcut)

    if (badge) {
        return (
            <Keycap
                testID={testID}
                label={`${label ? `${label} ` : ""}${displayShortcut}`}
                backgroundColor={colors.surface}
                color={colors.textSecondary}
            />
        )
    }

    if (label) {
        return (
            <View testID={testID} style={rowStyle}>
                <Text style={[defaultLabelStyle, labelStyle]}>
                    {label}
                </Text>
                <Text style={[defaultShortcutStyle, { color: colors.textMuted }, style]}>
                    {displayShortcut}
                </Text>
            </View>
        )
    }

    return (
        <Text testID={testID} style={[defaultShortcutStyle, { color: colors.textMuted }, style]}>
            {displayShortcut}
        </Text>
    )
}

export default ShortcutHint
