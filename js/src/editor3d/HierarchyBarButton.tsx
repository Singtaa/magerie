// The Hierarchy panel's footer buttons (New Part, New Folder, a menu): an
// icon with its tooltip; a press gives its top left, for a menu opening
// upward from it.

import React from "react"
import { Icon, Pressable } from "../components"
import { Tooltip } from "../tooltip"
import { useColors, useSizing } from "../theme"
import type { HierarchyBarButtonProps } from "./types"

export function HierarchyBarButton({ testID, icon, tooltip, onPress, disabled }: HierarchyBarButtonProps) {
    const colors = useColors()
    const sizing = useSizing()
    return (
        <Tooltip id={tooltip}>
            <Pressable testID={testID} disabled={disabled}
                       onPress={() => {
                           const r = magerie.findElementByTestId(testID)?.getScreenRect()
                           onPress({ x: r?.x ?? 0, y: r?.y ?? 0 })
                       }}
                       style={({ hovered }) => ({
                           width: sizing.controlHeight, height: sizing.controlHeight, alignItems: "center" as const, justifyContent: "center" as const,
                           borderRadius: sizing.radiusSm, backgroundColor: hovered && !disabled ? colors.surfaceHover : "transparent", opacity: disabled ? 0.3 : 1,
                       })}>
                <Icon name={icon} size={sizing.iconSizeSm} color={colors.text} />
            </Pressable>
        </Tooltip>
    )
}
