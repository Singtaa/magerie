// "W: 1024 ▾" in ~80px: click the value to type, the chevron for presets.

import React, { useState, useCallback, useId } from "react"
import { View, Text, TextInput, Pressable, Icon } from "../../components"
import { useColors, useTypography } from "../../theme"
import { Tooltip } from "../../tooltip"
import type { PointerEvent } from "../../styles"
import type { ChangePhase } from "../../utils"
import type { SteppedValue } from "./types"

export interface SteppedControlProps {
    label: string
    tooltip?: { title: string; description: string }
    /** null: "Auto". */
    value: SteppedValue
    /** Include null for "Auto". */
    steps: readonly (number | null)[]
    autoLabel?: string
    min?: number
    max?: number
    onChange: (value: SteppedValue, phase?: ChangePhase) => void
    /** Renders the dropdown at graph level. */
    onOpenDropdown?: (
        position: { x: number; y: number },
        width: number,
        options: Array<{ label: string; value: string }>,
        currentValue: string,
        parseValue?: (value: string) => unknown
    ) => void
}

function valueToString(value: SteppedValue): string {
    return value === null ? "auto" : String(value)
}

function stringToValue(str: string): SteppedValue {
    if (str === "auto" || str === "") return null
    const num = parseFloat(str)
    return isNaN(num) ? null : num
}

export function SteppedControl({
    label,
    tooltip,
    value,
    steps,
    autoLabel = "Auto",
    min,
    max,
    onChange,
    onOpenDropdown,
}: SteppedControlProps) {
    const colors = useColors()
    const typo = useTypography()
    const [isEditing, setIsEditing] = useState(false)
    const [editValue, setEditValue] = useState("")
    const controlContainerId = useId()

    const displayValue = value === null ? autoLabel : String(value)
    const isAuto = value === null

    const options = steps.map((v) => ({
        label: v === null ? autoLabel : String(v),
        value: valueToString(v),
    }))

    const clamp = (v: number): number => {
        let result = v
        if (min !== undefined) result = Math.max(min, result)
        if (max !== undefined) result = Math.min(max, result)
        return result
    }

    const handleValueClick = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        setEditValue(value === null ? "" : String(value))
        setIsEditing(true)
    }, [value])

    const handleDropdownClick = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        if (onOpenDropdown) {
            const container = magerie.findElementByTestId(controlContainerId)
            const rect = container?.getScreenRect?.()
            if (rect) {
                onOpenDropdown(
                    { x: rect.x, y: rect.y + rect.height + 2 },
                    Math.max(rect.width, 80),
                    options,
                    valueToString(value),
                    parseSteppedValue
                )
            }
        }
    }, [value, options, onOpenDropdown, controlContainerId])

    const handleEditSubmit = useCallback(() => {
        const trimmed = editValue.trim()
        if (trimmed === "" || trimmed.toLowerCase() === "auto") {
            onChange(null, "commit")
        } else {
            const parsed = parseFloat(trimmed)
            if (!isNaN(parsed)) {
                onChange(clamp(parsed), "commit")
            }
        }
        setIsEditing(false)
    }, [editValue, onChange, min, max])

    const handleEditKeyDown = useCallback((e: { key: string }) => {
        if (e.key === "Escape") {
            setIsEditing(false)
        } else if (e.key === "Enter") {
            handleEditSubmit()
        }
    }, [handleEditSubmit])

    return (
        <View
            testID={controlContainerId}
            style={{
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                height: 24,
            }}
            onPointerDown={isEditing ? (e: PointerEvent) => e.stopPropagation() : undefined}
        >
            {/* Label */}
            <Tooltip title={tooltip?.title} description={tooltip?.description} disabled={!tooltip}>
                <Text
                    style={{
                        color: colors.textSecondary,
                        fontSize: typo.fontSizeSm,
                        marginRight: 4,
                    }}
                >
                    {label}
                </Text>
            </Tooltip>

            {isEditing ? (
                /* No focused border: it would clip */
                <TextInput
                    testID="stepped-control-edit"
                    value={editValue}
                    onChangeText={setEditValue}
                    onBlur={handleEditSubmit}
                    onKeyDown={handleEditKeyDown}
                    placeholder={autoLabel}
                    selection={{ start: 0, end: editValue.length }}
                    style={{
                        flex: 1,
                        flexShrink: 1,
                        height: 22,
                        backgroundColor: colors.background,
                        borderRadius: 3,
                        paddingHorizontal: 6,
                        color: colors.text,
                        fontSize: 11,
                        focusedBorderColor: "transparent",
                    }}
                    autoFocus
                />
            ) : (
                <Pressable
                    onPointerDown={handleValueClick}
                    style={({ hovered }) => ({
                        flex: 1,
                        flexShrink: 1,
                        flexDirection: "row" as const,
                        alignItems: "center" as const,
                        height: 22,
                        backgroundColor: hovered ? colors.backgroundTertiary : colors.background,
                        borderRadius: 3,
                        paddingLeft: 8,
                    })}
                >
                    <Text
                        style={{
                            flex: 1,
                            color: isAuto ? colors.textSecondary : colors.text,
                            fontSize: typo.fontSizeSm,
                        }}
                    >
                        {displayValue}
                    </Text>

                    {/* Dropdown chevron */}
                    {onOpenDropdown && (
                        <Pressable
                            onPointerDown={handleDropdownClick}
                            style={({ hovered: chevHovered }) => ({
                                width: 20,
                                height: 22,
                                alignItems: "center" as const,
                                justifyContent: "center" as const,
                                backgroundColor: chevHovered ? colors.surface : "transparent",
                                borderTopRightRadius: 3,
                                borderBottomRightRadius: 3,
                            })}
                        >
                            <Icon name="ui-chevron-down" size={14} color={colors.textSecondary} />
                        </Pressable>
                    )}
                </Pressable>
            )}
        </View>
    )
}

// For the dropdown portal's selection.
export function parseSteppedValue(str: string): SteppedValue {
    return stringToValue(str)
}
