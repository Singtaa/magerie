// keycap/ shape file: the Keycap props.

import type React from "react"
import type { ViewStyle, StyleProp, FontWeight } from "../styles"

/** Height / font step; see Keycap.tsx for the table. */
export type KeycapSize = "xs" | "sm" | "md" | "lg"

export interface KeycapProps {
    /** The key text, already formatted for display ("⌘1", "Tab", "3").
     *  Omit when passing `children` (an icon). */
    label?: string
    /** Non-text content (ShortcutDisplay's ⌘ / ⌫ icons), centered like a label. */
    children?: React.ReactNode
    /** Default "sm". */
    size?: KeycapSize
    /** "rounded" (default): radiusSm (radiusMd at md). "round": a full pill. */
    shape?: "rounded" | "round"
    /** Default colors.surfaceHover. */
    backgroundColor?: string
    /** Label color. Default colors.text. */
    color?: string
    /** A 1px border in this color. Paint-only: the fixed height means it
     *  never crowds the label. */
    borderColor?: string
    fontWeight?: FontWeight
    fontFamily?: string
    testID?: string
    /** testID of the label Text (tests read the key text through it). */
    textTestID?: string
    /** Placement only (position, margins, pointerEvents). Geometry and
     *  colors come from the props above. */
    style?: StyleProp<ViewStyle>
}
