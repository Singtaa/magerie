// For 2-5 short options; longer lists want a dropdown.

import React, { useCallback, useMemo, useRef, useState } from "react"
import { View } from "../../primitives"
import { Text } from "../../primitives"
import { Pressable } from "../Pressable"
import { useColors, useFullScreenTypography, useSizing, useEffects, useSpacing } from "../../theme"
import { SettingsRow } from "./SettingsRow"
import type { SettingsSegmentedProps } from "./types"

const CONTROL_HEIGHT = 28

export function SettingsSegmented<T extends string = string>({
    label,
    description,
    value,
    options,
    onChange,
    testID,
}: SettingsSegmentedProps<T>) {
    const colors = useColors()
    const typo = useFullScreenTypography()
    const sz = useSizing()
    const fx = useEffects()
    const sp = useSpacing()

    // Equal segments, each as wide as the widest label in the active (Medium)
    // weight plus padding, so no label wraps at any Text size (#889).
    // measureText follows the OS Text size, like the label.
    const controlMinWidth = useMemo(() => {
        let widest = 0
        for (const opt of options) {
            const m = magerie.measureText(opt.label, { fontSize: typo.fontSizeMd, fontWeight: magerie.FontWeight.Medium })
            if (m && m.width > widest) widest = m.width
        }
        return options.length * (Math.ceil(widest) + 2 * sp.sm)
    }, [options, typo.fontSizeMd, sp.sm])

    const activeIndex = useMemo(
        () => options.findIndex(o => o.value === value),
        [options, value]
    )

    const [containerWidth, setContainerWidth] = useState(0)
    const measuredRef = useRef(false)

    const handlePointerDown = useCallback((e: any) => {
        if (!measuredRef.current && e.currentTarget?.getScreenRect) {
            const rect = e.currentTarget.getScreenRect()
            if (rect.width > 0) {
                setContainerWidth(rect.width)
                measuredRef.current = true
            }
        }
    }, [])

    const segmentWidth = options.length > 0 && containerWidth > 0
        ? containerWidth / options.length
        : 0
    const indicatorTranslateX = activeIndex >= 0 ? activeIndex * segmentWidth : 0

    return (
        <SettingsRow label={label} description={description} testID={testID} controlMinWidth={controlMinWidth}>
            <View
                style={{
                    flex: 1,
                    flexDirection: "row",
                    height: CONTROL_HEIGHT,
                    borderRadius: sz.radiusMd,
                    backgroundColor: colors.surface,
                }}
                onPointerDown={handlePointerDown}
            >
                {/* Slides, once measured. */}
                {activeIndex >= 0 && segmentWidth > 0 && (
                    <View style={{
                        position: "absolute",
                        top: 0,
                        bottom: 0,
                        left: 0,
                        width: segmentWidth,
                        borderRadius: sz.radiusMd,
                        backgroundColor: colors.accentFill,
                        transform: [{ translateX: indicatorTranslateX }],
                        transition: "transform 200ms ease-out",
                    }} />
                )}
                {/* Before measurement, so the first frame isn't blank. */}
                {activeIndex >= 0 && segmentWidth === 0 && (
                    <View style={{
                        position: "absolute",
                        top: 0,
                        bottom: 0,
                        left: `${activeIndex * (100 / options.length)}%`,
                        width: `${100 / options.length}%`,
                        borderRadius: sz.radiusMd,
                        backgroundColor: colors.accentFill,
                    }} />
                )}
                {options.map((opt) => {
                    const isActive = opt.value === value
                    return (
                        <Pressable
                            key={opt.value}
                            testID={testID ? `${testID}-${opt.value}` : undefined}
                            onPress={() => onChange(opt.value)}
                            style={{
                                flex: 1,
                                height: CONTROL_HEIGHT,
                                justifyContent: "center",
                                alignItems: "center",
                            }}
                        >
                            <Text testID={testID ? `${testID}-${opt.value}-label` : undefined} style={{
                                color: isActive ? colors.text : colors.textSecondary,
                                fontSize: typo.fontSizeMd,
                                fontWeight: isActive ? typo.fontWeightMedium : typo.fontWeightNormal,
                                ...(isActive ? fx.onAccentTextShadow : null),
                            }}>
                                {opt.label}
                            </Text>
                        </Pressable>
                    )
                })}
            </View>
        </SettingsRow>
    )
}
