// Sizes: compact row (sm), vertical rail (md), PaintToolbar-class (lg).

import React from "react"
import { View } from "../../primitives"
import { Pressable } from "../Pressable"
import { Icon } from "../Icon"
import { useColors } from "../../theme"
import type { ToolbarButtonProps, ToolbarButtonSize } from "./types"

interface SizeSpec {
    button: number
    icon: number
    radius: number
}

export const TOOLBAR_BUTTON_SIZES: Record<ToolbarButtonSize, SizeSpec> = {
    sm: { button: 24, icon: 14, radius: 4 },
    md: { button: 36, icon: 20, radius: 6 },
    lg: { button: 44, icon: 20, radius: 10 },
}

const RAIL_THICKNESS = 2

export function ToolbarButton({
    icon,
    iconColor,
    size = "sm",
    activeStyle = "fill",
    active = false,
    onPress,
    testID,
}: ToolbarButtonProps) {
    const colors = useColors()
    const spec = TOOLBAR_BUTTON_SIZES[size]

    const defaultIconColor = active ? colors.text : colors.textMuted
    const resolvedIconColor = iconColor ?? defaultIconColor

    return (
        <Pressable
            testID={testID}
            onPress={onPress}
            style={({ hovered, pressed }) => {
                let background: string
                if (activeStyle === "fill") {
                    // The fill carries the icon, so accentFill. The alpha keeps active
                    // lighter than pressed.
                    background = pressed
                        ? colors.accentFill
                        : active
                            ? hovered ? colors.accentFill + "cc" : colors.accentFill + "66"
                            : hovered
                                ? colors.backgroundTertiary
                                : "transparent"
                } else {
                    background = pressed
                        ? colors.surfacePressed
                        : hovered
                            ? colors.backgroundTertiary
                            : "transparent"
                }
                return {
                    width: spec.button,
                    height: spec.button,
                    borderRadius: spec.radius,
                    justifyContent: "center" as const,
                    alignItems: "center" as const,
                    overflow: "hidden" as const,
                    backgroundColor: background,
                }
            }}
        >
            {active && activeStyle === "rail" && (
                <View
                    style={{
                        position: "absolute",
                        left: 0,
                        top: 6,
                        bottom: 6,
                        width: RAIL_THICKNESS,
                        // An indicator with nothing on top: identity accent.
                        backgroundColor: colors.accent,
                        borderRadius: 1,
                    }}
                />
            )}
            <Icon name={icon} size={spec.icon} color={resolvedIconColor} />
        </Pressable>
    )
}
