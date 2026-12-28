// The 22x22 toggle in a NodeListRow's trailing cluster. dimWhenInactive is
// off by default: LayerRow's "f" filter toggle renders only with a filter and
// must not dim; it is active while the filter resolves.

import React from "react"
import { Pressable } from "../Pressable"
import { Text } from "../../primitives"
import { Icon } from "../Icon"
import { useColors, useTypography } from "../../theme"
import type { PointerEvent } from "../../styles"
import type { NodeListRowToggleProps } from "./types"

export const NODE_LIST_ROW_TOGGLE_SIZE = 22
const NODE_LIST_ROW_TOGGLE_RADIUS = 4

export function NodeListRowToggle({
    testID,
    icon,
    letter,
    iconSize = 14,
    active,
    dimWhenInactive = false,
    onPress,
    accent,
    glyphColor,
}: NodeListRowToggleProps) {
    const colors = useColors()
    const typo = useTypography()
    const fillColor = accent ?? colors.accentFill

    return (
        <Pressable
            testID={testID}
            // On pointer-down, stopped, so the row's right-click and double-click
            // bookkeeping never sees it (Pressable's onPress fires on release).
            onPointerDown={(e: PointerEvent) => {
                e.stopPropagation()
                onPress()
            }}
            style={({ hovered }) => ({
                width: NODE_LIST_ROW_TOGGLE_SIZE,
                height: NODE_LIST_ROW_TOGGLE_SIZE,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: NODE_LIST_ROW_TOGGLE_RADIUS,
                // surface equals nodeBackground and surfaceHover barely lifts it;
                // hoverOverlay stays visible over any row bg.
                backgroundColor: active
                    ? fillColor
                    : hovered ? colors.hoverOverlay : "transparent",
                opacity: !active && dimWhenInactive ? 0.4 : 1,
            })}
        >
            {icon ? (
                <Icon
                    name={icon}
                    size={iconSize}
                    color={glyphColor ?? colors.text}
                />
            ) : letter !== undefined ? (
                <Text style={{
                    fontSize: typo.fontSizeBase,
                    fontWeight: "semibold",
                    color: glyphColor ?? colors.text,
                }}>
                    {letter}
                </Text>
            ) : null}
        </Pressable>
    )
}
