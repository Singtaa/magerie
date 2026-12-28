// The option list shared by every dropdown; positioning is the caller's
// (Select under its trigger, DropdownOverlay in screen space). Option height
// 26 is the standard interactive row.

import React from "react"
import { View } from "../../primitives"
import { Text } from "../../primitives"
import { Pressable } from "../Pressable"
import { ScrollView } from "../ScrollView"
import { Icon } from "../Icon"
import { useColors, useSizing, useShadows, useTypography } from "../../theme"
import type { SelectMenuProps, SelectOption } from "./types"

export const SELECT_OPTION_HEIGHT = 26
const SELECT_MENU_MAX_HEIGHT = 300
const SELECT_MENU_MIN_WIDTH = 80
const OPTION_PADDING_X = 8
const MENU_BORDER = 1
const ICON_SIZE = 16
const ICON_GAP = 8

/** The menu's outer height for `optionCount` rows. */
export function selectMenuHeight(optionCount: number, rowHeight: number, maxHeight = SELECT_MENU_MAX_HEIGHT): number {
    return Math.min(optionCount * rowHeight, maxHeight) + 2 * MENU_BORDER
}

/** The outer width that shows the longest label whole. */
export function selectMenuFitWidth(options: ReadonlyArray<SelectOption>, fontSize: number): number {
    let widest = 0
    for (const option of options) {
        const m = magerie.measureText(option.label, { fontSize })
        if (m) widest = Math.max(widest, m.width + (option.icon ? ICON_SIZE + ICON_GAP : 0))
    }
    return Math.max(SELECT_MENU_MIN_WIDTH, Math.ceil(widest) + 2 * (OPTION_PADDING_X + MENU_BORDER))
}

export function SelectMenu({
    options,
    currentValue,
    onSelect,
    optionHeight,
    fontSize,
    maxHeight = SELECT_MENU_MAX_HEIGHT,
    width,
    testID,
}: SelectMenuProps) {
    const colors = useColors()
    const sz = useSizing()
    const shadows = useShadows()
    const typo = useTypography()

    const rowHeight = optionHeight ?? sz.controlHeight
    const labelSize = fontSize ?? typo.fontSizeMd
    const contentHeight = options.length * rowHeight
    const menuHeight = Math.min(contentHeight, maxHeight)
    const needsScroll = contentHeight > maxHeight

    const renderOption = (option: SelectOption) => (
        <Pressable
            key={option.value}
            testID={testID ? `${testID}-option-${option.value}` : undefined}
            onPress={() => onSelect(option.value)}
            style={({ hovered }) => ({
                height: rowHeight,
                paddingHorizontal: OPTION_PADDING_X,
                backgroundColor: option.value === currentValue
                    ? (hovered ? colors.accentFillHover : colors.accentFill)
                    : (hovered ? colors.backgroundTertiary : "transparent"),
                flexDirection: "row",
                alignItems: "center",
            })}
        >
            {option.icon && (
                <Icon
                    name={option.icon}
                    size={ICON_SIZE}
                    color={colors.text}
                    testID={testID ? `${testID}-option-${option.value}-icon` : undefined}
                    style={{ marginRight: ICON_GAP }}
                />
            )}
            {/* Fixed-height rows: a long label truncates, never wraps over
                its neighbours. */}
            <Text
                numberOfLines={1}
                testID={testID ? `${testID}-option-${option.value}-label` : undefined}
                style={{ flex: 1, color: colors.text, fontSize: labelSize, textOverflow: "ellipsis" }}
            >
                {option.label}
            </Text>
        </Pressable>
    )

    return (
        <View
            testID={testID}
            style={{
                width,
                minWidth: SELECT_MENU_MIN_WIDTH,
                height: selectMenuHeight(options.length, rowHeight, maxHeight),
                backgroundColor: colors.backgroundSecondary,
                borderRadius: sz.radiusSm,
                borderWidth: MENU_BORDER,
                borderColor: colors.backgroundTertiary,
                boxShadow: shadows.md,
                overflow: "hidden",
            }}
        >
            {needsScroll ? (
                <ScrollView style={{ height: menuHeight }}>
                    {options.map(renderOption)}
                </ScrollView>
            ) : (
                options.map(renderOption)
            )}
        </View>
    )
}
