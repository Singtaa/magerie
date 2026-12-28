// The one uppercase micro-header style. For another colour pass `color`;
// don't re-inline the style.

import React from "react"
import { Text } from "../primitives"
import { useColors, useTypography } from "../theme"
import type { StyleProp, TextStyle } from "../styles"

const SECTION_LABEL_LETTER_SPACING = 0.5

export interface SectionLabelProps {
    children: string
    /** Default textSecondary: textMuted fails AA on node and panel grounds. */
    color?: string
    /** Margin / positioning overrides only; the type stays canonical. */
    style?: StyleProp<TextStyle>
    testID?: string
}

export function SectionLabel({ children, color, style, testID }: SectionLabelProps) {
    const colors = useColors()
    const typo = useTypography()

    return (
        <Text
            testID={testID}
            style={[
                {
                    color: color ?? colors.textSecondary,
                    fontSize: typo.fontSizeXs,
                    fontWeight: typo.fontWeightSemibold,
                    textTransform: "uppercase",
                    letterSpacing: SECTION_LABEL_LETTER_SPACING,
                },
                style,
            ]}
        >
            {children}
        </Text>
    )
}
