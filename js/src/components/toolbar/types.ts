// Shells for compact horizontal bars and vertical rails. Floating frosted
// pills (PaintToolbar, LassoToolbar) stay bespoke: docs/ui-toolbar.md.

import type React from "react"

/** Each implies the button box, icon size and radius. */
export type ToolbarButtonSize = "sm" | "md" | "lg"

/** "fill": tinted accent background. "rail": 2px accent bar on the leading
 *  edge, for a vertical rail. */
export type ToolbarButtonActiveStyle = "fill" | "rail"

export interface ToolbarProps {
    direction: "row" | "column"
    /** Height for a row, width for a column. */
    extent?: number
    /** Default backgroundSecondary (row) or background (column). */
    backgroundColor?: string
    /** 1px on the trailing edge. */
    divider?: boolean
    /** Default 4. */
    gap?: number
    /** Default depends on direction. */
    paddingHorizontal?: number
    paddingVertical?: number
    testID?: string
    children: React.ReactNode
}

export interface ToolbarButtonProps {
    icon: string
    /** Otherwise it follows the active state. */
    iconColor?: string
    size?: ToolbarButtonSize
    activeStyle?: ToolbarButtonActiveStyle
    active?: boolean
    onPress: () => void
    testID?: string
}

export interface ToolbarSeparatorProps {
    /** "vertical" inside a row toolbar. */
    orientation: "vertical" | "horizontal"
}
