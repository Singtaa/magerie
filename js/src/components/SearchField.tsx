// A search field: the magnifier, the text, and a clear (X) button at the
// right while there is text. The X empties the field and
// keeps the focus in it; Escape with text does the same, and Escape on an
// empty field goes on to the owner's onKeyDown (a menu closes, as before).
// The owner lays the field out (its row, background, inset); the field fills
// that row. One home, so every search in the app clears the same way.

import React, { useCallback } from "react"
import { View } from "../primitives"
import { TextInput } from "./TextInput"
import { Pressable } from "./Pressable"
import { Icon } from "./Icon"
import { useColors, useSizing, useSpacing } from "../theme"
import type { SearchFieldProps } from "./types"

export function SearchField({
    testID, value, onChangeText, placeholder, onKeyDown, autoFocus,
    fontSize, fontWeight, height, iconSize, gap, textColor, placeholderColor, iconColor,
}: SearchFieldProps) {
    const colors = useColors()
    const sizing = useSizing()
    const sp = useSpacing()
    const icon = iconSize ?? sizing.iconSizeSm
    const text = textColor ?? colors.text
    const hint = placeholderColor ?? colors.textSecondary
    const glyph = iconColor ?? hint
    const rowHeight = height ?? sizing.controlHeight

    const clear = useCallback(() => {
        onChangeText("")
        magerie.setFocusByTestId(testID)
    }, [onChangeText, testID])

    return (
        <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: gap ?? sp.xs, height: rowHeight }}>
            <Icon name="ui-search" size={icon} color={glyph} />
            <TextInput
                testID={testID}
                value={value}
                placeholder={placeholder}
                autoFocus={autoFocus}
                onChangeText={onChangeText}
                onKeyDown={e => {
                    if (e.key === "Escape" && value !== "") {
                        e.preventDefault()
                        e.stopPropagation()
                        clear()
                        return
                    }
                    onKeyDown?.(e)
                }}
                style={{
                    flex: 1, height: rowHeight, paddingHorizontal: 0, fontSize, fontWeight,
                    color: text, backgroundColor: "transparent", focusedBorderColor: "transparent",
                    cursorColor: text, placeholderColor: hint,
                }}
            />
            {value !== "" && (
                <Pressable testID={`${testID}-clear`} onPress={clear}
                           style={({ hovered }) => ({ width: icon + sp.xs, height: icon + sp.xs, alignItems: "center", justifyContent: "center", opacity: hovered ? 1 : 0.7 })}>
                    <Icon name="ui-close" size={icon} color={glyph} />
                </Pressable>
            )}
        </View>
    )
}
