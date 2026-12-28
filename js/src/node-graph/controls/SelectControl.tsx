// With onOpenDropdown the list renders at graph level (portal), for z-order.

import React, { useState, useCallback, useRef } from "react"
import { View, Text, Pressable, Icon, SelectMenu } from "../../components"
import { useColors, useNodeGraph, useTypography } from "../../theme"
import type { PointerEvent } from "../../styles"
import { Tooltip } from "../../tooltip"
import type { ChangePhase } from "../../utils"
import type { SelectOption } from "./types"

export interface SelectControlProps {
    label: string
    value: string
    options: SelectOption[]
    /** Always final (discrete selection). */
    onChange: (value: string, phase?: ChangePhase) => void
    testID?: string
    /** @deprecated Labels are no longer rendered on select controls */
    hideLabel?: boolean
    /** Selects render label-less, so this is the ONLY place a param's name
     *  and meaning surface. */
    tooltip?: { title: string; description: string }
    // Portal pattern.
    onOpenDropdown?: (
        position: { x: number; y: number },
        width: number,
        options: SelectOption[],
        currentValue: string
    ) => void
}

export function SelectControl({
    value,
    options,
    onChange,
    testID,
    onOpenDropdown,
    tooltip,
}: SelectControlProps) {
    const colors = useColors()
    const typo = useTypography()
    const ng = useNodeGraph()
    // Fallback mode only (no onOpenDropdown).
    const [isOpenLocal, setIsOpenLocal] = useState(false)
    const toggleRef = useRef<{ getScreenRect?: () => { x: number; y: number; width: number; height: number } } | null>(null)

    const currentOption = options.find((opt) => opt.value === value)
    const displayLabel = currentOption?.label ?? value

    const handleToggleFallback = useCallback(() => {
        if (!onOpenDropdown) {
            setIsOpenLocal(!isOpenLocal)
        }
    }, [onOpenDropdown, isOpenLocal])

    const handleSelect = useCallback((optionValue: string) => {
        onChange(optionValue)
        setIsOpenLocal(false)
    }, [onChange])

    const handlePointerDown = useCallback((e: PointerEvent) => {
        e.stopPropagation()

        if (onOpenDropdown) {
            const rect = e.currentTarget?.getScreenRect?.()
            if (rect) {
                // Below the toggle.
                onOpenDropdown(
                    { x: rect.x, y: rect.y + rect.height + 2 },
                    rect.width,
                    options,
                    value
                )
            }
        }
    }, [onOpenDropdown, options, value])

    const showLocalDropdown = !onOpenDropdown && isOpenLocal

    return (
        <View
            style={{
                marginBottom: 8,
            }}
        >
            {/* Dropdown button (tooltip carries the param's name + meaning:
                selects render label-less, so hover is the only explainer) */}
            <Tooltip title={tooltip?.title} description={tooltip?.description} disabled={!tooltip} testID={testID ? `${testID}-tip` : undefined}>
            <Pressable
                testID={testID ? `${testID}-toggle` : undefined}
                onPress={handleToggleFallback}
                onPointerDown={handlePointerDown}
                style={({ hovered }) => ({
                    height: 26,
                    backgroundColor: hovered ? colors.backgroundTertiary : colors.background,
                    borderRadius: 4,
                    borderWidth: ng.controlBorderWidth || undefined,
                    borderColor: ng.controlBorderWidth ? ng.controlBorderColor : undefined,
                    paddingHorizontal: 8,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                })}
            >
                <Text
                    testID={testID ? `${testID}-value` : undefined}
                    style={{
                        color: colors.text,
                        fontSize: typo.fontSizeLg,
                        textBoxTrim: "cap",
                    }}
                >
                    {displayLabel}
                </Text>
                <Icon name={showLocalDropdown ? "ui-chevron-up" : "ui-chevron-down"} size={14} color={colors.textSecondary} />
            </Pressable>
            </Tooltip>

            {/* Dropdown menu - only rendered locally when onOpenDropdown is not provided */}
            {showLocalDropdown && (
                <View
                    style={{
                        position: "absolute",
                        top: 40,
                        left: 0,
                        right: 0,
                    }}
                    onPointerDown={handlePointerDown}
                >
                    <SelectMenu
                        testID={testID ? `${testID}-menu` : undefined}
                        options={options}
                        currentValue={value}
                        onSelect={handleSelect}
                        fontSize={typo.fontSizeLg}
                    />
                </View>
            )}
        </View>
    )
}
