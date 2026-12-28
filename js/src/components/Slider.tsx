import React, { useState, useRef, useCallback } from "react"
import { View } from "../primitives"
import { Text } from "../primitives"
import { Pressable } from "./Pressable"
import { isPrimaryPress } from "./contextClick"
import type { PointerEvent } from "../styles"
import { useSliderColors, useColors, useEffects } from "../theme"

export interface SliderProps {
    /** A tuple is range mode. */
    value: number | [number, number]
    min: number
    max: number
    /** Default 0.01. */
    step?: number
    showButtons?: boolean
    formatValue?: (value: number | [number, number]) => string
    /** Default 24. */
    height?: number
    disabled?: boolean
    /** Per drag move. */
    onChange: (value: number | [number, number]) => void
    /** On release. */
    onChangeEnd?: (value: number | [number, number]) => void
    trackColor?: string
    fillColor?: string
    textColor?: string
    /** A knob at the fill edge (single value), for sliders that read as
     *  decorative when full (volume). */
    showThumb?: boolean
    /** Also stamps `${testID}-fill` and `${testID}-thumb`. */
    testID?: string
}

export function Slider({
    value,
    min,
    max,
    step = 0.01,
    showButtons = false,
    formatValue,
    height = 24,
    disabled = false,
    onChange,
    onChangeEnd,
    trackColor: trackColorProp,
    fillColor: fillColorProp,
    textColor: textColorProp,
    showThumb = false,
    testID,
}: SliderProps) {
    const sliderColors = useSliderColors()
    const themeColors = useColors()
    const trackColor = trackColorProp ?? sliderColors.track
    const fillColor = fillColorProp ?? sliderColors.fill
    const fx = useEffects()
    const textColor = textColorProp ?? sliderColors.text
    const isRange = Array.isArray(value)
    const range = max - min

    const singleValue = isRange ? 0 : value
    const rangeValues = isRange ? value : [min, max]

    const [activeHandle, setActiveHandle] = useState<0 | 1 | null>(null)

    const isDraggingRef = useRef(false)
    const valueRef = useRef(value)
    valueRef.current = value
    // The release commits what the drag last sent, not the prop: the prop
    // need not have followed the drag by then (a parent that applies on
    // release, or a drag with no render in between).
    const lastSentRef = useRef<SliderProps["value"] | null>(null)
    const [isDragging, setIsDragging] = useState(false)
    const trackRect = useRef<{ x: number; width: number }>({ x: 0, width: 0 })

    const getDisplayValue = (): string => {
        if (formatValue) {
            return formatValue(value)
        }
        if (isRange) {
            const precision = step >= 1 ? 0 : step >= 0.1 ? 1 : 2
            return `${rangeValues[0].toFixed(precision)} – ${rangeValues[1].toFixed(precision)}`
        } else {
            const precision = step >= 1 ? 0 : step >= 0.1 ? 1 : 2
            return singleValue.toFixed(precision)
        }
    }

    const clampAndStep = useCallback((val: number): number => {
        const stepped = Math.round(val / step) * step
        return Math.max(min, Math.min(max, stepped))
    }, [min, max, step])

    const pointerToValue = useCallback((pointerX: number): number => {
        if (trackRect.current.width <= 0) return min
        const relativeX = pointerX - trackRect.current.x
        const percent = Math.max(0, Math.min(1, relativeX / trackRect.current.width))
        return min + percent * range
    }, [min, range])

    const updateValueFromPointer = useCallback((pointerX: number) => {
        const rawValue = pointerToValue(pointerX)
        const newValue = clampAndStep(rawValue)

        let sent: SliderProps["value"] | null = null
        if (isRange) {
            const [rangeMin, rangeMax] = rangeValues
            if (activeHandle === 0) {
                sent = [Math.min(newValue, rangeMax), rangeMax]
            } else if (activeHandle === 1) {
                sent = [rangeMin, Math.max(newValue, rangeMin)]
            }
        } else {
            sent = newValue
        }
        if (sent === null) return
        lastSentRef.current = sent
        onChange(sent)
    }, [isRange, rangeValues, activeHandle, pointerToValue, clampAndStep, onChange])

    const determineActiveHandle = useCallback((pointerX: number): 0 | 1 => {
        const clickValue = pointerToValue(pointerX)
        const [rangeMin, rangeMax] = rangeValues
        const distToMin = Math.abs(clickValue - rangeMin)
        const distToMax = Math.abs(clickValue - rangeMax)
        return distToMin <= distToMax ? 0 : 1
    }, [pointerToValue, rangeValues])

    const handlePointerDown = useCallback((e: PointerEvent) => {
        // Only the left button sets a value; a right press goes on to the
        // node's menu.
        if (disabled || !isPrimaryPress(e)) return
        // Keeps the parent node from dragging or selecting.
        e.stopPropagation()

        if (e.currentTarget?.getScreenRect) {
            trackRect.current = e.currentTarget.getScreenRect()
        }

        isDraggingRef.current = true
        lastSentRef.current = null
        setIsDragging(true)

        if (isRange) {
            setActiveHandle(determineActiveHandle(e.x))
        }

        updateValueFromPointer(e.x)

        e.currentTarget?.setPointerCapture?.()
    }, [disabled, isRange, determineActiveHandle, updateValueFromPointer])

    const handlePointerMove = useCallback((e: PointerEvent) => {
        // A hover move bubbles on, so what holds the slider (the board)
        // follows the pointer over it (#912); a drag's moves are its own.
        if (!isDraggingRef.current) return
        e.stopPropagation()
        updateValueFromPointer(e.x)
    }, [updateValueFromPointer])

    const endDrag = useCallback(() => {
        if (!isDraggingRef.current) return

        isDraggingRef.current = false
        setIsDragging(false)
        setActiveHandle(null)

        onChangeEnd?.(lastSentRef.current ?? valueRef.current)
    }, [onChangeEnd])

    const handlePointerUp = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        endDrag()
    }, [endDrag])

    const handleKeyDown = useCallback((e: { key: string; shiftKey: boolean; stopPropagation?: () => void }) => {
        if (disabled) return
        e.stopPropagation?.()

        const largeStep = step * 10
        let delta = 0

        switch (e.key) {
            case "ArrowRight":
            case "ArrowUp":
                delta = e.shiftKey ? largeStep : step
                break
            case "ArrowLeft":
            case "ArrowDown":
                delta = e.shiftKey ? -largeStep : -step
                break
            case "Home":
                if (isRange) {
                    onChange([min, rangeValues[1]])
                } else {
                    onChange(min)
                }
                onChangeEnd?.(isRange ? [min, rangeValues[1]] : min)
                return
            case "End":
                if (isRange) {
                    onChange([rangeValues[0], max])
                } else {
                    onChange(max)
                }
                onChangeEnd?.(isRange ? [rangeValues[0], max] : max)
                return
            default:
                return
        }

        if (delta !== 0) {
            let newValue: number | [number, number]
            if (isRange) {
                // Range mode: keys move both handles.
                const newMin = clampAndStep(rangeValues[0] + delta)
                const newMax = clampAndStep(rangeValues[1] + delta)
                newValue = [newMin, newMax]
            } else {
                newValue = clampAndStep(singleValue + delta)
            }
            onChange(newValue)
            onChangeEnd?.(newValue)
        }
    }, [disabled, step, isRange, rangeValues, singleValue, min, max, clampAndStep, onChange, onChangeEnd])

    const handleDecrement = useCallback(() => {
        if (disabled) return
        if (isRange) {
            const newMin = clampAndStep(rangeValues[0] - step)
            const newMax = clampAndStep(rangeValues[1] - step)
            onChange([newMin, newMax])
            onChangeEnd?.([newMin, newMax])
        } else {
            const newValue = clampAndStep(singleValue - step)
            onChange(newValue)
            onChangeEnd?.(newValue)
        }
    }, [disabled, isRange, rangeValues, singleValue, step, clampAndStep, onChange, onChangeEnd])

    const handleIncrement = useCallback(() => {
        if (disabled) return
        if (isRange) {
            const newMin = clampAndStep(rangeValues[0] + step)
            const newMax = clampAndStep(rangeValues[1] + step)
            onChange([newMin, newMax])
            onChangeEnd?.([newMin, newMax])
        } else {
            const newValue = clampAndStep(singleValue + step)
            onChange(newValue)
            onChangeEnd?.(newValue)
        }
    }, [disabled, isRange, rangeValues, singleValue, step, clampAndStep, onChange, onChangeEnd])

    const displayValue = getDisplayValue()

    const getFillStyle = () => {
        if (isRange) {
            const leftPercent = range > 0 ? ((rangeValues[0] - min) / range) * 100 : 0
            const widthPercent = range > 0 ? ((rangeValues[1] - rangeValues[0]) / range) * 100 : 100
            return {
                left: `${leftPercent}%` as const,
                width: `${widthPercent}%` as const,
            }
        } else {
            const widthPercent = range > 0 ? ((singleValue - min) / range) * 100 : 0
            return {
                left: 0,
                width: `${widthPercent}%` as const,
            }
        }
    }

    const fillStyle = getFillStyle()

    // The track goes un-clipped so the knob shows whole at 0% and 100%.
    const drawThumb = showThumb && !isRange
    const thumbSize = Math.max(10, height - 2)
    const thumbPercent = range > 0 ? Math.max(0, Math.min(100, ((singleValue - min) / range) * 100)) : 0

    return (
        <View
            style={{
                flexDirection: "row",
                alignItems: "center",
                opacity: disabled ? 0.5 : 1,
                alignSelf: "stretch",
            }}
        >
            {/* Minus button */}
            {showButtons && (
                <Pressable
                    onPress={handleDecrement}
                    disabled={disabled}
                    style={({ hovered, pressed }) => ({
                        width: height,
                        height: height,
                        backgroundColor: pressed ? themeColors.surfacePressed : hovered ? themeColors.surfaceHover : trackColor,
                        borderRadius: 4,
                        justifyContent: "center",
                        alignItems: "center",
                        marginRight: 4,
                    })}
                >
                    <Text style={{ color: textColor, fontSize: height * 0.6, fontWeight: "bold" }}>−</Text>
                </Pressable>
            )}

            {/* Track */}
            <View
                testID={testID}
                style={{
                    flex: 1,
                    height: height,
                    backgroundColor: trackColor,
                    borderRadius: 4,
                    // Unclipped for the thumb; the fill carries its own rounding.
                    overflow: drawThumb ? "visible" : "hidden",
                }}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                // Capture lost (alt-tab, a modal): no pointer-up will come.
                onLostPointerCapture={endDrag}
                onKeyDown={handleKeyDown}
            >
                {/* Fill */}
                <View
                    testID={testID ? `${testID}-fill` : undefined}
                    style={{
                        position: "absolute",
                        left: fillStyle.left,
                        top: 0,
                        bottom: 0,
                        width: fillStyle.width,
                        backgroundColor: fillColor,
                        borderRadius: drawThumb ? 4 : undefined,
                    }}
                />

                {/* Value text (centered) */}
                <View
                    style={{
                        position: "absolute",
                        left: 0,
                        right: 0,
                        top: 0,
                        bottom: 0,
                        justifyContent: "center",
                        alignItems: "center",
                    }}
                >
                    <Text
                        style={{
                            color: textColor,
                            ...fx.onAccentTextShadow,
                            fontSize: height * 0.5,
                            fontWeight: "medium",
                        }}
                    >
                        {displayValue}
                    </Text>
                </View>

                {/* Thumb */}
                {drawThumb && (
                    <View
                        testID={testID ? `${testID}-thumb` : undefined}
                        style={{
                            position: "absolute",
                            left: `${thumbPercent}%` as const,
                            top: (height - thumbSize) / 2,
                            marginLeft: -thumbSize / 2,
                            width: thumbSize,
                            height: thumbSize,
                            borderRadius: thumbSize / 2,
                            backgroundColor: sliderColors.thumb,
                            borderWidth: 1,
                            // eslint-disable-next-line magerie/no-raw-hex-colors -- subtle contrast ring on the always-white knob, part of its fixed look
                            borderColor: "rgba(0, 0, 0, 0.25)",
                            boxShadow: "0 1px 2px rgba(0, 0, 0, 0.4)",
                        }}
                    />
                )}
            </View>

            {/* Plus button */}
            {showButtons && (
                <Pressable
                    onPress={handleIncrement}
                    disabled={disabled}
                    style={({ hovered, pressed }) => ({
                        width: height,
                        height: height,
                        backgroundColor: pressed ? themeColors.surfacePressed : hovered ? themeColors.surfaceHover : trackColor,
                        borderRadius: 4,
                        justifyContent: "center",
                        alignItems: "center",
                        marginLeft: 4,
                    })}
                >
                    <Text style={{ color: textColor, fontSize: height * 0.6, fontWeight: "bold" }}>+</Text>
                </Pressable>
            )}
        </View>
    )
}
