// Keycap - the ONE key / count pill: a short label on a filled box.
//
// Every key chip in the app (count badge, tooltip shortcut chip,
// ShortcutHint badge, ShortcutDisplay chips) renders through this. Hand-built View + Text pills drifted apart for months, each
// re-tuned by eye; the geometry lives here once:
//
//   - The box has a FIXED height per size and centers its content, so the
//     single-line cap-trimmed label is cap-centered by layout, not padding.
//     Room above and below the glyphs is equal by construction (the Mac text
//     engine keeps a fallback glyph like ⌘ on the primary font's baseline;
//     measured in js/tests/keycap-ink.test.tsx).
//   - minWidth = height, so a one-character key is a square or a circle.
//
// Sizes (height / font):
//   xs  16 / fontSizeXs   count badges, board measurement pills
//   sm  18 / fontSizeSm   tooltip shortcut chip, ShortcutHint badge
//   md  20 / fontSizeMd   (no user today)
//   lg  24 / fontSizeSm   Settings / Omni key rows (ShortcutDisplay)

import React from "react"
import { View, Text } from "../primitives"
import { useColors, useSizing, useSpacing, useTypography } from "../theme"
import type { KeycapProps, KeycapSize } from "./types"

const HEIGHT: Record<KeycapSize, number> = { xs: 16, sm: 18, md: 20, lg: 24 }

export function Keycap({
    label,
    children,
    size = "sm",
    shape = "rounded",
    backgroundColor,
    color,
    borderColor,
    fontWeight,
    fontFamily,
    testID,
    textTestID,
    style,
}: KeycapProps) {
    const colors = useColors()
    const typo = useTypography()
    const sizing = useSizing()
    const sp = useSpacing()

    const height = HEIGHT[size]
    const fontSize = size === "xs" ? typo.fontSizeXs : size === "md" ? typo.fontSizeMd : typo.fontSizeSm
    const paddingHorizontal = size === "xs" ? sp.xs : size === "sm" ? 6 : sp.sm
    const borderRadius = shape === "round" ? sizing.radiusFull : size === "md" ? sizing.radiusMd : sizing.radiusSm

    return (
        <View
            testID={testID}
            style={[
                {
                    height,
                    minWidth: height,
                    paddingHorizontal,
                    borderRadius,
                    backgroundColor: backgroundColor ?? colors.surfaceHover,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                },
                borderColor ? { borderWidth: 1, borderColor } : null,
                style,
            ]}
        >
            {label !== undefined ? (
                <Text
                    testID={textTestID}
                    numberOfLines={1}
                    style={{
                        // Layout rounds a text box out to whole points,
                        // wider than its glyphs: centre them in it.
                        textAlign: "center",
                        fontSize,
                        color: color ?? colors.text,
                        ...(fontWeight !== undefined ? { fontWeight } : {}),
                        ...(fontFamily ? { fontFamily } : {}),
                    }}
                >
                    {label}
                </Text>
            ) : children}
        </View>
    )
}
