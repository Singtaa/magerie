// The whole row flips the value: a comfortable target for a small control.

import React from "react"
import { Switch } from "../Switch"
import { useColors } from "../../theme"
import { SettingsRow } from "./SettingsRow"
import type { SettingsToggleProps } from "./types"

export function SettingsToggle({
    label,
    description,
    value,
    onChange,
    testID,
}: SettingsToggleProps) {
    const colors = useColors()

    return (
        <SettingsRow
            label={label}
            description={description}
            onPress={() => onChange(!value)}
            testID={testID}
        >
            {/* Surface off-track for the darker modal ground; the knob keeps
                the theme white, like every other toggle. */}
            <Switch
                value={value}
                onChange={onChange}
                trackOffColor={colors.surface}
                testID={testID ? `${testID}-switch` : undefined}
            />
        </SettingsRow>
    )
}
