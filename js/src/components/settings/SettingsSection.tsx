import React from "react"
import { View } from "../../primitives"
import { Text } from "../../primitives"
import { BodyText } from "../../primitives"
import { Pressable } from "../Pressable"
import { useColors, useFullScreenTypography, useSpacing } from "../../theme"
import type { SettingsSectionProps } from "./types"

function deriveResetTestID(title: string): string {
    return `settings-reset-${title.toLowerCase().replace(/\s+/g, "-")}`
}

export function SettingsSection({
    title,
    description,
    onReset,
    resetTestID,
    testID,
    children,
}: SettingsSectionProps) {
    const colors = useColors()
    const typo = useFullScreenTypography()
    const sp = useSpacing()

    return (
        <View testID={testID} style={{ marginBottom: sp["3xl"] }}>
            <View style={{ paddingBottom: sp.lg }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                    <Text testID={testID ? `${testID}-title` : undefined} style={{
                        color: colors.text,
                        fontSize: typo.fontSize2xl,
                        fontWeight: typo.fontWeightSemibold,
                    }}>
                        {title}
                    </Text>
                    {onReset && (
                        <Pressable
                            testID={resetTestID ?? deriveResetTestID(title)}
                            onPress={onReset}
                        >
                            <Text style={{
                                color: colors.textSecondary,
                                fontSize: typo.fontSizeSm,
                            }}>
                                Reset
                            </Text>
                        </Pressable>
                    )}
                </View>
                {description && (
                    // BodyText: wrapped prose's last descender must count in the box, or it
                    // hits the divider.
                    <BodyText testID={testID ? `${testID}-description` : undefined} style={{
                        color: colors.textSecondary,
                        fontSize: typo.fontSizeLg,
                        marginTop: sp.md,
                    }}>
                        {description}
                    </BodyText>
                )}
            </View>
            <View style={{
                height: 1,
                backgroundColor: colors.border,
                marginBottom: sp.xl,
            }} />
            <View style={{ gap: sp.sm }}>
                {children}
            </View>
        </View>
    )
}
