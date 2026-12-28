import React, { useCallback } from "react"
import { View } from "../../primitives"
import { Slider } from "../Slider"
import { useColors } from "../../theme"
import { SettingsRow } from "./SettingsRow"
import type { SettingsSliderProps } from "./types"

const CONTROL_HEIGHT = 28
const DEFAULT_WIDTH = 200

export function SettingsSlider({
    label,
    description,
    value,
    min,
    max,
    step,
    onChange,
    formatValue,
    width = DEFAULT_WIDTH,
    testID,
}: SettingsSliderProps) {
    const colors = useColors()

    const handleChange = useCallback((v: number | [number, number]) => {
        if (typeof v === "number") onChange(v)
    }, [onChange])

    const wrappedFormat = useCallback(
        (v: number | [number, number]) => formatValue && typeof v === "number" ? formatValue(v) : "",
        [formatValue]
    )

    const sliderNode = (
        <Slider
            value={value}
            min={min}
            max={max}
            step={step}
            height={CONTROL_HEIGHT}
            onChange={handleChange}
            trackColor={colors.surface}
            fillColor={colors.accentFill}
            textColor={colors.text}
            formatValue={formatValue ? wrappedFormat : undefined}
            testID={testID ? `${testID}-slider` : undefined}
        />
    )

    return (
        <SettingsRow label={label} description={description} testID={testID}>
            {width === "fill" ? (
                <View style={{ flex: 1 }}>{sliderNode}</View>
            ) : (
                <View style={{ width }}>{sliderNode}</View>
            )}
        </SettingsRow>
    )
}
