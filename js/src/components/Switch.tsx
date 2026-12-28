// The bare control; SettingsRow or NodeParamRow add the label and row press.

import React from "react"
import { View } from "../primitives"
import { Pressable } from "./Pressable"
import { useToggleColors } from "../theme"

const SWITCH_TRACK_WIDTH = 38
const SWITCH_TRACK_HEIGHT = 22
const KNOB_SIZE = 18
const KNOB_INSET = 2
const KNOB_TRAVEL = SWITCH_TRACK_WIDTH - KNOB_SIZE - KNOB_INSET * 2

export interface SwitchProps {
    value: boolean
    onChange: (value: boolean) => void
    disabled?: boolean
    /** A look, not a contrast fix: the outline (toggle.trackOffBorder) keeps
     *  the off pill visible. */
    trackOffColor?: string
    knobColor?: string
    /** Omit inside a pressable row, or both fire. */
    onPressSelf?: boolean
    testID?: string
}

export function Switch({
    value,
    onChange,
    disabled = false,
    trackOffColor,
    knobColor,
    onPressSelf = false,
    testID,
}: SwitchProps) {
    const toggle = useToggleColors()

    const pill = (
        <View
            testID={onPressSelf ? undefined : testID}
            style={{
                width: SWITCH_TRACK_WIDTH,
                height: SWITCH_TRACK_HEIGHT,
                borderRadius: SWITCH_TRACK_HEIGHT / 2,
                backgroundColor: value ? toggle.trackOn : (trackOffColor ?? toggle.trackOff),
                // The knob clears the outline: KNOB_INSET 2, and a border never insets
                // children.
                borderWidth: value ? 0 : 1,
                borderColor: toggle.trackOffBorder,
                justifyContent: "center",
                opacity: disabled ? 0.5 : 1,
                transition: "backgroundColor 200ms ease-out",
            }}
        >
            <View style={{
                width: KNOB_SIZE,
                height: KNOB_SIZE,
                borderRadius: KNOB_SIZE / 2,
                backgroundColor: knobColor ?? toggle.knob,
                marginLeft: KNOB_INSET,
                transform: [{ translateX: value ? KNOB_TRAVEL : 0 }],
                transition: "transform 200ms ease-out",
            }} />
        </View>
    )

    if (!onPressSelf) return pill

    return (
        <Pressable
            testID={testID}
            disabled={disabled}
            onPress={() => onChange(!value)}
            style={{ alignSelf: "flex-start" }}
        >
            {pill}
        </Pressable>
    )
}
