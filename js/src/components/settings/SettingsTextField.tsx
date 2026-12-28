import React from "react"
import { View } from "../../primitives"
import { TextInput } from "../TextInput"
import { useColors, useFullScreenTypography, useSizing, useSpacing } from "../../theme"
import { SettingsRow } from "./SettingsRow"
import type { SettingsTextFieldProps } from "./types"

const CONTROL_HEIGHT = 28
const DEFAULT_WIDTH = 200

export function SettingsTextField({
    label,
    description,
    value,
    onChangeText,
    placeholder,
    width = DEFAULT_WIDTH,
    monospace = false,
    secure = false,
    trailing,
    footer,
    testID,
}: SettingsTextFieldProps) {
    const colors = useColors()
    const typo = useFullScreenTypography()
    const sz = useSizing()
    const sp = useSpacing()

    const inputTestID = testID ? `${testID}-input` : undefined

    const input = (
        <TextInput
            testID={inputTestID}
            value={value}
            onChangeText={onChangeText}
            placeholder={placeholder}
            secureTextEntry={secure}
            style={{
                width,
                height: CONTROL_HEIGHT,
                backgroundColor: colors.surface,
                color: colors.text,
                fontSize: typo.fontSizeLg,
                fontFamily: monospace ? typo.fontFamilyMono : undefined,
                borderRadius: sz.radiusSm,
                paddingVertical: sp.xs,
                paddingHorizontal: sp.sm,
            }}
        />
    )

    if (!trailing && !footer) {
        return (
            <SettingsRow label={label} description={description} testID={testID}>
                {input}
            </SettingsRow>
        )
    }

    // The footer sits directly under the input.
    return (
        <SettingsRow label={label} description={description} testID={testID}>
            <View style={{ flexDirection: "column", alignItems: "flex-start", gap: sp.xs }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: sp.sm }}>
                    {input}
                    {trailing}
                </View>
                {footer}
            </View>
        </SettingsRow>
    )
}
