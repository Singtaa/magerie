// textSecondary must clear WCAG AA on a node body (#556).
//
// colors.textSecondary is the sanctioned token for readable secondary text
// and node bodies use it for every NodeSliderRow label and
// value plus the fontSizeXs hint lines under node controls. It was #a0a0a0 on
// a #3c3c3c nodeBackground: 4.22:1, under the 4.5:1 AA threshold for normal
// text. That is a THEME-TOKEN shortfall, not a per-call-site bug, so this pins
// the token relationship directly rather than one node's chrome - a per-node
// assertion would leave the other nodes free to regress.
//
// The grounds are all dark (nodeBackground/surface #3c3c3c, background
// #292929), so lifting the token can only raise contrast; there is no light
// ground where the same change would cost readability.

import { describe, test, expect, mountTestHarness, expectElement } from "./framework"
import React from "react"
import { View, Text } from "magerie-react"
import { ThemeProvider, carbonTheme } from "../src/theme"

const { colors, typography } = carbonTheme

/** Secondary text on a ground, at the size node chrome actually uses. */
function Sample({ ground, fontSize, id }: { ground: string; fontSize: number; id: string }) {
    return (
        <ThemeProvider>
            <View testID={`${id}-ground`} style={{ backgroundColor: ground, padding: 8 }}>
                <Text testID={id} style={{ color: colors.textSecondary, fontSize }}>
                    Opacity 100%
                </Text>
            </View>
        </ThemeProvider>
    )
}

describe("node-body text contrast (#556)", () => {
    test("textSecondary on nodeBackground meets AA at slider-row size", () => {
        mountTestHarness(
            <Sample ground={colors.nodeBackground} fontSize={typography.fontSizeSm} id="secondary-node-sm" />,
        )
        expectElement("secondary-node-sm").toMeetWCAG("AA")
    })

    test("textSecondary on nodeBackground meets AA at hint-line size", () => {
        // The fontSizeXs hint lines under node controls are the smallest place
        // this token lands, so they are the strictest case: too small to earn
        // the 3.0 large-text allowance.
        mountTestHarness(
            <Sample ground={colors.nodeBackground} fontSize={typography.fontSizeXs} id="secondary-node-xs" />,
        )
        expectElement("secondary-node-xs").toMeetWCAG("AA")
    })

    test("the fix does not regress the darker app background", () => {
        // background (#292929) already passed at 5.56:1. Pinned so a later
        // token change cannot trade one ground for the other.
        mountTestHarness(
            <Sample ground={colors.background} fontSize={typography.fontSizeSm} id="secondary-bg" />,
        )
        expectElement("secondary-bg").toMeetWCAG("AA")
    })

    test("the text scale stays monotonic and distinguishable", () => {
        // Lifting textSecondary toward textPrimary is the obvious way to clear
        // AA and the obvious way to flatten the hierarchy. Guard both.
        const lum = (hex: string) => parseInt(hex.slice(1, 3), 16)
        const primary = lum(colors.textPrimary)
        const secondary = lum(colors.textSecondary)
        const muted = lum(colors.textMuted)
        expect(primary > secondary).toBe(true)
        expect(secondary > muted).toBe(true)
        // Keep a visible step on both sides; 20 is well under the 30-40 the
        // scale actually uses, so this fails only on real flattening.
        expect(primary - secondary >= 20).toBe(true)
        expect(secondary - muted >= 20).toBe(true)
    })
})
