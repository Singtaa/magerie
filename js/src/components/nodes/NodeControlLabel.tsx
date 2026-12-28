import React from "react"
import { Text } from "../../primitives"
import { View } from "../../primitives"
import { useColors, useTypography } from "../../theme"
import { Tooltip } from "../../tooltip"
import type { NodeControlLabelProps } from "./types"

export function NodeControlLabel({ label, width, tooltip }: NodeControlLabelProps) {
    const colors = useColors()
    const typo = useTypography()

    // The tooltip wraps the label only, so the control shows no dwell HUD
    // during a drag or click.
    const text = (
        <Tooltip title={tooltip?.title} description={tooltip?.description} disabled={!tooltip}
                 style={{ alignSelf: "flex-start" }}>
            <Text style={{
                // textMuted is 2.79:1 on the node body, under AA.
                color: colors.textSecondary,
                fontSize: typo.fontSizeLg,
            }}>
                {label}
            </Text>
        </Tooltip>
    )

    if (width !== undefined) {
        return <View style={{ width }}>{text}</View>
    }
    return <View style={{ flex: 1 }}>{text}</View>
}
