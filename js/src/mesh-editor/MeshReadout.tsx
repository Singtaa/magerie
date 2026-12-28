// The readout (docs/design/3d-mesh.md 12 row 1): while a number drives a
// gizmo drag or a live op, a pill low in the viewport says what it does,
// "Move X  2.5 m". Extrude, Inset and Bevel show their amount while the
// pointer drives them too, with a hint that a number can be typed.
// The viewport sends the words.

import React, { useState } from "react"
import { GlassPill, Text, View } from "../components"
import { useColors, useOverlay, useSizing, useSpacing, useTypography } from "../theme"

/** `testID` names a second pill (the editor's notices) apart from the readout. */
function MeshReadout({ text, hint, testID = "mesh-editor-readout", lift = 0 }: { text: string | null; hint?: string | null; testID?: string; lift?: number }) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    if (!text) return null
    return (
        <View style={{ position: "absolute", left: 0, right: 0, bottom: spacing.xl + lift, alignItems: "center", pointerEvents: "box-none" }}>
            <GlassPill
                testID={testID}
                borderRadius={sizing.radiusLg}
                boxShadow={overlay.omniShadow}
                style={{ paddingHorizontal: spacing.md, paddingVertical: spacing.sm, pointerEvents: "none" }}
            >
                <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
                    <Text testID={`${testID}-text`} style={{ fontSize: typography.fontSizeLg, fontWeight: typography.fontWeightMedium, color: colors.text }}>
                        {text}
                    </Text>
                    {hint ? (
                        <Text testID={`${testID}-hint`} style={{ fontSize: typography.fontSizeMd, color: colors.textSecondary }}>
                            {hint}
                        </Text>
                    ) : null}
                </View>
            </GlassPill>
        </View>
    )
}

/** What the viewport's readout says now, null for nothing. */
export type ReadoutValue = { text: string; hint?: string } | null

/** The readout pill with its own state, so the amount a drag sends renders
 *  this pill and not the editor: `sink` is set to its setter. With no
 *  readout it shows `notice` (the editor's notices) in the same place.
 *  `lift` raises it over a dock along the bottom edge. */
export function LiveReadout({ sink, notice, lift = 0 }: { sink: React.MutableRefObject<((value: ReadoutValue) => void) | null>; notice: string | null; lift?: number }) {
    const [value, setValue] = useState<ReadoutValue>(null)
    sink.current = setValue
    return <MeshReadout text={value?.text ?? notice} hint={value?.hint} testID={value ? "mesh-editor-readout" : "mesh-editor-notice"} lift={lift} />
}
