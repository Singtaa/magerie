import React from "react"
import { View } from "../primitives"
import { Text } from "../primitives"
import { Keycap } from "../keycap"
import { useKeybindingsRuntimeState, formatShortcutForDisplay } from "../keybindings"
import { useColors } from "../theme"
import type { ViewStyle, TextStyle, StyleProp } from "../styles"
import type { ShortcutHintItem } from "./types"

export interface KeyboardHintsProps {
    /** The set for the caller's current mode. */
    hints: ShortcutHintItem[]
    maxHints?: number
    style?: StyleProp<ViewStyle>
    testID?: string
}

const containerStyle: ViewStyle = {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
}

const hintStyle: ViewStyle = {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
}

const labelTextStyle: TextStyle = {
    fontSize: 11,
}

const hiddenStyle: ViewStyle = {
    opacity: 0,
}

const visibleStyle: ViewStyle = {
    opacity: 1,
}

function HintItem({ shortcut, label }: ShortcutHintItem) {
    const colors = useColors()
    const displayShortcut = formatShortcutForDisplay(shortcut)
    return (
        <View style={hintStyle}>
            <Keycap label={displayShortcut} size="xs" color={colors.textSecondary} />
            {label && <Text style={[labelTextStyle, { color: colors.textMuted }]}>{label}</Text>}
        </View>
    )
}

/** The caller's shortcuts; blanked while a text input has focus, since
 *  shortcuts are suppressed then. */
export function KeyboardHints({
    hints,
    maxHints = 4,
    style,
    testID,
}: KeyboardHintsProps) {
    // Re-render on text-input focus changes.
    const isTextInputFocused = useKeybindingsRuntimeState().isTextInputFocused

    const displayHints = hints.slice(0, maxHints)

    if (isTextInputFocused) {
        return (
            <View testID={testID} style={[containerStyle, hiddenStyle, style]}>
                {/* Same layout, so nothing shifts. */}
                {displayHints.map((hint, index) => (
                    <HintItem key={`${hint.shortcut}-${index}`} {...hint} />
                ))}
            </View>
        )
    }

    if (displayHints.length === 0) {
        return null
    }

    return (
        <View testID={testID} style={[containerStyle, visibleStyle, style]}>
            {displayHints.map((hint, index) => (
                <HintItem key={`${hint.shortcut}-${index}`} {...hint} />
            ))}
        </View>
    )
}

/** A plain row of hints that stays while typing (e.g. OmniMenu). */
export interface InlineHintsProps {
    hints: ShortcutHintItem[]
    style?: StyleProp<ViewStyle>
    testID?: string
}

export function InlineHints({ hints, style, testID }: InlineHintsProps) {
    if (hints.length === 0) return null

    return (
        <View testID={testID} style={[containerStyle, style]}>
            {hints.map((hint, index) => (
                <HintItem key={`${hint.shortcut}-${index}`} {...hint} />
            ))}
        </View>
    )
}

export default KeyboardHints
