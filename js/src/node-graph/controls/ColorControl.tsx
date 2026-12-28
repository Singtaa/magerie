// Row chrome (label, hover background, optional border) around the
// NodeColorEditor shell, which owns the picker, hex parsing and live preview.

import React, { useState } from "react"
import { View, Text, NodeColorEditor } from "../../components"
import { parseColorString as _parseColorString } from "../../components"
import { useColors, useNodeGraph, useTypography } from "../../theme"
import { Tooltip } from "../../tooltip"
import type { ChangePhase } from "../../utils"

export interface ColorControlProps {
    label: string
    /** Hover tooltip on the label. */
    tooltip?: { title: string; description: string }
    value: string // hex color
    /** Fixed label width in pixels for alignment across multiple color controls */
    labelWidth?: number
    /** Offer None (fully transparent) in the picker. */
    allowNone?: boolean
    /** testID of the label (default "color-label"); NodeParameters makes it
     *  unique per param. */
    labelTestID?: string
    /** "live" for the preview, "commit" for the final pick. */
    onChange: (value: string, phase?: ChangePhase) => void
}

/** Re-exported for backwards compat - canonical definition lives in NodeColorEditor. */
export const parseColorString = _parseColorString

export function ColorControl({
    label,
    tooltip,
    value,
    labelWidth,
    allowNone,
    labelTestID = "color-label",
    onChange,
}: ColorControlProps) {
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    const [isHovered, setIsHovered] = useState(false)

    return (
        <View
            style={{ marginBottom: 8 }}
            onPointerDown={(e: any) => e.stopPropagation()}
        >
            <View
                style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    height: 26,
                    backgroundColor: isHovered ? colors.backgroundTertiary : colors.background,
                    borderRadius: 4,
                    borderWidth: ng.controlBorderWidth || undefined,
                    borderColor: ng.controlBorderWidth ? ng.controlBorderColor : undefined,
                    paddingHorizontal: 8,
                    overflow: "hidden",
                }}
                onPointerEnter={() => setIsHovered(true)}
                onPointerLeave={() => setIsHovered(false)}
            >
                {/* The label yields when the row is tight (truncates); the hex
                    value side is fixed-content and must never clip (#419).
                    Without labelWidth the label hugs its content (flexShrink,
                    NOT flex: 1 — growing would split the row 50/50 with the
                    grow-1 editor and push the swatch to the row middle, and an
                    8-digit alpha hex then clipped at the right edge). */}
                <Tooltip title={tooltip?.title} description={tooltip?.description} disabled={!tooltip}
                         style={labelWidth ? { width: labelWidth } : { flexShrink: 1, minWidth: 0 }}>
                    <Text
                        testID={labelTestID}
                        numberOfLines={1}
                        style={{
                            // textSecondary, as NodeControlLabel and slider
                            // labels: textMuted is under AA on nodes.
                            color: colors.textSecondary,
                            fontSize: typo.fontSizeLg,
                        }}
                    >
                        {label}
                    </Text>
                </Tooltip>

                <NodeColorEditor
                    value={value}
                    onChange={onChange}
                    align="end"
                    testIDPrefix="color"
                    allowNone={allowNone}
                />
            </View>
        </View>
    )
}
