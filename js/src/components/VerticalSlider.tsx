// Compact vertical fill bar for painting toolbars: min at the bottom, value
// text centred, no thumb.

import React, { useRef, useCallback } from "react"
import { View } from "../primitives"
import { Text } from "../primitives"
import type { PointerEvent, KeyboardEvent } from "../styles"
import { useSliderColors, useColors } from "../theme"
import { isPrimaryPress } from "./contextClick"

export interface VerticalSliderProps {
    value: number
    min: number
    max: number
    /** Default 1. */
    step?: number
    /** Default 100. */
    height?: number
    /** Default 28. */
    width?: number
    formatValue?: (v: number) => string
    /** Per drag move. */
    onChange: (value: number) => void
    /** On release. */
    onChangeEnd?: (value: number) => void
    disabled?: boolean
    testID?: string
}

export function VerticalSlider({
    value,
    min,
    max,
    step = 1,
    height = 100,
    width = 28,
    formatValue,
    onChange,
    onChangeEnd,
    disabled = false,
    testID,
}: VerticalSliderProps) {
    const range = max - min

    const isDraggingRef = useRef(false)
    const valueRef = useRef(value)
    valueRef.current = value
    const trackRect = useRef<{ y: number; height: number }>({ y: 0, height: 0 })

    const onChangeRef = useRef(onChange)
    onChangeRef.current = onChange
    const onChangeEndRef = useRef(onChangeEnd)
    onChangeEndRef.current = onChangeEnd
    const stepRef = useRef(step)
    stepRef.current = step
    const minRef = useRef(min)
    minRef.current = min
    const maxRef = useRef(max)
    maxRef.current = max
    const rangeRef = useRef(range)
    rangeRef.current = range
    const disabledRef = useRef(disabled)
    disabledRef.current = disabled

    const sliderColors = useSliderColors()
    const themeColors = useColors()
    const bg = themeColors.background
    const bgR = parseInt(bg.slice(1, 3), 16)
    const bgG = parseInt(bg.slice(3, 5), 16)
    const bgB = parseInt(bg.slice(5, 7), 16)
    const isLight = (bgR * 0.299 + bgG * 0.587 + bgB * 0.114) > 140
    // eslint-disable-next-line magerie/no-raw-hex-colors -- black legibility shadow behind the value text on dark tracks
    const textShadow = isLight ? undefined : { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.8)" } as const

    const getDisplayValue = (): string => {
        if (formatValue) {
            return formatValue(value)
        }
        const precision = step >= 1 ? 0 : step >= 0.1 ? 1 : 2
        return value.toFixed(precision)
    }

    const clampAndStep = useCallback((val: number): number => {
        const stepped = Math.round(val / stepRef.current) * stepRef.current
        return Math.max(minRef.current, Math.min(maxRef.current, stepped))
    }, [])

    const pointerToValue = useCallback((pointerY: number): number => {
        if (trackRect.current.height <= 0) return minRef.current
        const relativeY = pointerY - trackRect.current.y
        const percent = Math.max(0, Math.min(1, 1 - relativeY / trackRect.current.height))
        return minRef.current + percent * rangeRef.current
    }, [])

    const updateValueFromPointer = useCallback((pointerY: number) => {
        const rawValue = pointerToValue(pointerY)
        const newValue = clampAndStep(rawValue)
        onChangeRef.current(newValue)
    }, [pointerToValue, clampAndStep])

    const handlePointerDown = useCallback((e: PointerEvent) => {
        // Only the left button sets a value.
        if (disabledRef.current || !isPrimaryPress(e)) return
        e.stopPropagation()

        if (e.currentTarget?.getScreenRect) {
            trackRect.current = e.currentTarget.getScreenRect()
        }

        isDraggingRef.current = true

        updateValueFromPointer(e.y)

        // Capture pointer for drag — must be synchronous in handler
        e.currentTarget?.setPointerCapture?.()
    }, [updateValueFromPointer])

    const handlePointerMove = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        if (!isDraggingRef.current) return
        updateValueFromPointer(e.y)
    }, [updateValueFromPointer])

    const endDrag = useCallback(() => {
        if (!isDraggingRef.current) return

        isDraggingRef.current = false
        onChangeEndRef.current?.(valueRef.current)
    }, [])

    const handlePointerUp = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        endDrag()
    }, [endDrag])

    const handleKeyDown = useCallback((e: KeyboardEvent) => {
        if (disabledRef.current) return
        e.stopPropagation?.()

        const currentStep = stepRef.current
        const largeStep = currentStep * 10
        let newValue: number | null = null

        switch (e.key) {
            case "ArrowUp":
                newValue = clampAndStep(valueRef.current + (e.shiftKey ? largeStep : currentStep))
                break
            case "ArrowDown":
                newValue = clampAndStep(valueRef.current - (e.shiftKey ? largeStep : currentStep))
                break
            case "Home":
                newValue = minRef.current
                break
            case "End":
                newValue = maxRef.current
                break
            default:
                return
        }

        if (newValue !== null) {
            onChangeRef.current(newValue)
            onChangeEndRef.current?.(newValue)
        }
    }, [clampAndStep])

    const displayValue = getDisplayValue()

    const fillPercent = range > 0 ? ((value - min) / range) * 100 : 0

    return (
        <View
            testID={testID}
            style={{
                width: width,
                height: height,
                opacity: disabled ? 0.5 : 1,
            }}
        >
            {/* Track */}
            <View
                testID={testID ? `${testID}-track` : undefined}
                style={{
                    width: width,
                    height: height,
                    backgroundColor: themeColors.glassFillHover,
                    borderRadius: 6,
                    overflow: "hidden",
                }}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                // Capture lost (alt-tab, a modal): no pointer-up will come.
                onLostPointerCapture={endDrag}
                onKeyDown={handleKeyDown}
            >
                {/* Grows up from the bottom. */}
                <View
                    testID={testID ? `${testID}-fill` : undefined}
                    style={{
                        position: "absolute",
                        left: 0,
                        right: 0,
                        bottom: 0,
                        height: `${fillPercent}%`,
                        backgroundColor: sliderColors.fill,
                    }}
                />

                {/* Value label — centered on the track */}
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
                        testID={testID ? `${testID}-label` : undefined}
                        style={{
                            color: sliderColors.text,
                            fontSize: 11,
                            fontWeight: "medium",
                            textShadow,
                        }}
                    >
                        {displayValue}
                    </Text>
                </View>
            </View>
        </View>
    )
}
