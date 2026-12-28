// A saturation/value square beside a hue bar.

import React, { useState, useRef, useCallback, useMemo } from "react"
import { View, Text, Image } from "../components"
import { isPrimaryPress } from "./contextClick"
import { useSizing, useColors } from "../theme"
import { hsvToRgb, rgbToHsv, hexToRgb, rgbToHex, hueToRgb, pressTime } from "../utils"
import type { PressTime } from "../utils"
import type { PointerEvent } from "../styles"
import type { GradientParams } from "./types"

export interface HSVColorPickerProps {
    /** "#rrggbb" */
    color: string
    /** Per drag move. */
    onChange: (color: string) => void
    /** On release. `at`: when (pressTime of the up; the wall clock when the
     *  capture was lost), for a double-click on the picker. */
    onChangeEnd?: (color: string, at?: PressTime) => void
    /** The SV square. Default 160. */
    size?: number
    testID?: string
}

const DEFAULT_SIZE = 160
const HUE_BAR_WIDTH = 16
const HUE_BAR_GAP = 8
const CROSSHAIR_SIZE = 8
const CROSSHAIR_BORDER = 1.5
const HUE_MARKER_HEIGHT = 4

const HUE_SEGMENTS: Array<{
    startColor: { r: number; g: number; b: number }
    endColor: { r: number; g: number; b: number }
}> = [
    { startColor: { r: 1, g: 0, b: 0 }, endColor: { r: 1, g: 1, b: 0 } },
    { startColor: { r: 1, g: 1, b: 0 }, endColor: { r: 0, g: 1, b: 0 } },
    { startColor: { r: 0, g: 1, b: 0 }, endColor: { r: 0, g: 1, b: 1 } },
    { startColor: { r: 0, g: 1, b: 1 }, endColor: { r: 0, g: 0, b: 1 } },
    { startColor: { r: 0, g: 0, b: 1 }, endColor: { r: 1, g: 0, b: 1 } },
    { startColor: { r: 1, g: 0, b: 1 }, endColor: { r: 1, g: 0, b: 0 } },
]

export function HSVColorPicker({
    color,
    onChange,
    onChangeEnd,
    size = DEFAULT_SIZE,
    testID,
}: HSVColorPickerProps) {
    const sizing = useSizing()
    const colors = useColors()

    const initialHsv = useMemo(() => {
        const rgb = hexToRgb(color)
        return rgbToHsv(rgb.r, rgb.g, rgb.b)
    }, [color])

    const [hue, setHue] = useState(initialHsv.h)
    const [saturation, setSaturation] = useState(initialHsv.s)
    const [value, setValue] = useState(initialHsv.v)

    const hueRef = useRef(hue)
    const satRef = useRef(saturation)
    const valRef = useRef(value)
    const isDraggingSVRef = useRef(false)
    const isDraggingHueRef = useRef(false)

    // External changes (eyedropper, hex input).
    const prevColorRef = useRef(color)
    if (color !== prevColorRef.current && !isDraggingSVRef.current && !isDraggingHueRef.current) {
        prevColorRef.current = color
        setHue(initialHsv.h)
        setSaturation(initialHsv.s)
        setValue(initialHsv.v)
    }

    hueRef.current = hue
    satRef.current = saturation
    valRef.current = value

    const pureHueRgb = useMemo(() => hueToRgb(hue), [hue])
    const pureHueHex = useMemo(() => rgbToHex(pureHueRgb.r, pureHueRgb.g, pureHueRgb.b), [pureHueRgb])

    const currentHex = useMemo(() => {
        const rgb = hsvToRgb(hue, saturation, value)
        return rgbToHex(rgb.r, rgb.g, rgb.b)
    }, [hue, saturation, value])

    const updateSV = useCallback((containerX: number, containerY: number) => {
        const s = Math.max(0, Math.min(1, containerX / size))
        const v = Math.max(0, Math.min(1, 1 - containerY / size))
        setSaturation(s)
        setValue(v)
        satRef.current = s
        valRef.current = v
        const rgb = hsvToRgb(hueRef.current, s, v)
        onChange(rgbToHex(rgb.r, rgb.g, rgb.b))
    }, [size, onChange])

    const handleSVPointerDown = useCallback((e: any) => {
        // Only the left button picks.
        if (!isPrimaryPress(e)) return
        e.stopPropagation()
        isDraggingSVRef.current = true
        const el = magerie.findElementByTestId(testID ? `${testID}-sv-area` : "hsv-sv-area")
        el?.setPointerCapture?.()
        updateSV(e.containerX, e.containerY)
    }, [updateSV, testID])

    const handleSVPointerMove = useCallback((e: any) => {
        if (!isDraggingSVRef.current) return
        updateSV(e.containerX, e.containerY)
    }, [updateSV])

    // On release, or on capture loss (alt-tab, a modal: no pointer-up will
    // come), when there is no capture left to release.
    const endSVDrag = useCallback((captureLost: boolean, at: PressTime) => {
        if (!isDraggingSVRef.current) return
        isDraggingSVRef.current = false
        if (!captureLost) {
            const el = magerie.findElementByTestId(testID ? `${testID}-sv-area` : "hsv-sv-area")
            el?.releasePointerCapture?.()
        }
        if (onChangeEnd) {
            const rgb = hsvToRgb(hueRef.current, satRef.current, valRef.current)
            onChangeEnd(rgbToHex(rgb.r, rgb.g, rgb.b), at)
        }
    }, [onChangeEnd, testID])
    const handleSVPointerUp = useCallback((e: PointerEvent) => endSVDrag(false, pressTime(e)), [endSVDrag])
    const handleSVLostCapture = useCallback(() => endSVDrag(true, pressTime()), [endSVDrag])

    const hueBarHeight = size

    const updateHue = useCallback((containerY: number) => {
        const h = Math.max(0, Math.min(1, containerY / hueBarHeight))
        setHue(h)
        hueRef.current = h
        // Imperative, so the gradient textures aren't regenerated.
        const pureRgb = hueToRgb(h)
        const pureHex = rgbToHex(pureRgb.r, pureRgb.g, pureRgb.b)
        const svBgEl = magerie.findElementByTestId(testID ? `${testID}-sv-hue-bg` : "hsv-sv-hue-bg") as
            { setBackgroundColor?: (c: unknown) => void } | undefined
        svBgEl?.setBackgroundColor?.(magerie.Color.fromHex(pureHex))
        const rgb = hsvToRgb(h, satRef.current, valRef.current)
        onChange(rgbToHex(rgb.r, rgb.g, rgb.b))
    }, [hueBarHeight, onChange, testID])

    const handleHuePointerDown = useCallback((e: any) => {
        if (!isPrimaryPress(e)) return
        e.stopPropagation()
        isDraggingHueRef.current = true
        const el = magerie.findElementByTestId(testID ? `${testID}-hue-bar` : "hsv-hue-bar")
        el?.setPointerCapture?.()
        updateHue(e.containerY)
    }, [updateHue, testID])

    const handleHuePointerMove = useCallback((e: any) => {
        if (!isDraggingHueRef.current) return
        updateHue(e.containerY)
    }, [updateHue])

    const endHueDrag = useCallback((captureLost: boolean, at: PressTime) => {
        if (!isDraggingHueRef.current) return
        isDraggingHueRef.current = false
        if (!captureLost) {
            const el = magerie.findElementByTestId(testID ? `${testID}-hue-bar` : "hsv-hue-bar")
            el?.releasePointerCapture?.()
        }
        if (onChangeEnd) {
            const rgb = hsvToRgb(hueRef.current, satRef.current, valRef.current)
            onChangeEnd(rgbToHex(rgb.r, rgb.g, rgb.b), at)
        }
    }, [onChangeEnd, testID])
    const handleHuePointerUp = useCallback((e: PointerEvent) => endHueDrag(false, pressTime(e)), [endHueDrag])
    const handleHueLostCapture = useCallback(() => endHueDrag(true, pressTime()), [endHueDrag])

    const svWhiteGradient: GradientParams = useMemo(() => ({
        type: "linear" as const,
        width: size,
        height: size,
        angle: 0,
        startColor: "#ffffff",
        endColor: "#ffffff00",
    }), [size])

    const svBlackGradient: GradientParams = useMemo(() => ({
        type: "linear" as const,
        width: size,
        height: size,
        angle: 90,
        startColor: "#00000000",
        endColor: "#000000",
    }), [size])

    const segmentHeight = hueBarHeight / 6

    const hueSegmentGradients: GradientParams[] = useMemo(() => {
        return HUE_SEGMENTS.map((seg) => {
            const startHex = rgbToHex(seg.startColor.r, seg.startColor.g, seg.startColor.b)
            const endHex = rgbToHex(seg.endColor.r, seg.endColor.g, seg.endColor.b)
            return {
                type: "linear" as const,
                width: HUE_BAR_WIDTH,
                height: Math.ceil(segmentHeight),
                angle: 90,
                startColor: startHex,
                endColor: endHex,
            }
        })
    }, [segmentHeight])

    const crosshairX = saturation * size - CROSSHAIR_SIZE / 2
    const crosshairY = (1 - value) * size - CROSSHAIR_SIZE / 2
    const hueMarkerY = hue * hueBarHeight - HUE_MARKER_HEIGHT / 2

    return (
        <View
            testID={testID}
            style={{
                flexDirection: "row",
                gap: HUE_BAR_GAP,
            }}
        >
            {/* SV Square */}
            <View
                testID={testID ? `${testID}-sv-area` : "hsv-sv-area"}
                style={{
                    width: size,
                    height: size,
                    borderRadius: 4,
                    overflow: "hidden",
                    cursor: "crosshair",
                }}
                onPointerDown={handleSVPointerDown}
                onPointerMove={handleSVPointerMove}
                onPointerUp={handleSVPointerUp}
                onLostPointerCapture={handleSVLostCapture}
            >
                {/* Pure hue, set imperatively during a hue drag. */}
                <View
                    testID={testID ? `${testID}-sv-hue-bg` : "hsv-sv-hue-bg"}
                    style={{
                        position: "absolute",
                        left: 0, top: 0,
                        width: size, height: size,
                        backgroundColor: pureHueHex,
                    }}
                />

                {/* White, horizontal. */}
                <Image
                    testID={testID ? `${testID}-sv-bottom` : "hsv-sv-bottom"}
                    gradient={svWhiteGradient}
                    style={{
                        position: "absolute",
                        left: 0, top: 0,
                        width: size, height: size,
                    }}
                    resizeMode="stretch"
                />

                {/* Black, vertical. */}
                <Image
                    testID={testID ? `${testID}-sv-top` : "hsv-sv-top"}
                    gradient={svBlackGradient}
                    style={{
                        position: "absolute",
                        left: 0, top: 0,
                        width: size, height: size,
                    }}
                    resizeMode="stretch"
                />

                {/* Crosshair indicator */}
                <View
                    testID={testID ? `${testID}-crosshair` : "hsv-crosshair"}
                    style={{
                        position: "absolute",
                        left: crosshairX,
                        top: crosshairY,
                        width: CROSSHAIR_SIZE,
                        height: CROSSHAIR_SIZE,
                        borderRadius: CROSSHAIR_SIZE / 2,
                        borderWidth: CROSSHAIR_BORDER,
                        borderColor: "#ffffff",
                        boxShadow: "0 0 2px rgba(0,0,0,0.6)",
                        pointerEvents: "none",
                    }}
                />
            </View>

            {/* Hue Bar */}
            <View
                testID={testID ? `${testID}-hue-bar` : "hsv-hue-bar"}
                style={{
                    width: HUE_BAR_WIDTH,
                    height: hueBarHeight,
                    borderRadius: 4,
                    overflow: "hidden",
                    cursor: "pointer",
                }}
                onPointerDown={handleHuePointerDown}
                onPointerMove={handleHuePointerMove}
                onPointerUp={handleHuePointerUp}
                onLostPointerCapture={handleHueLostCapture}
            >
                {/* 6 gradient segments forming the rainbow */}
                {hueSegmentGradients.map((grad, i) => (
                    <Image
                        key={i}
                        testID={testID ? `${testID}-hue-seg-${i}` : `hsv-hue-seg-${i}`}
                        gradient={grad}
                        style={{
                            width: HUE_BAR_WIDTH,
                            height: segmentHeight,
                        }}
                        resizeMode="stretch"
                    />
                ))}

                {/* Hue marker */}
                <View
                    testID={testID ? `${testID}-hue-marker` : "hsv-hue-marker"}
                    style={{
                        position: "absolute",
                        left: 0,
                        top: hueMarkerY,
                        width: HUE_BAR_WIDTH,
                        height: HUE_MARKER_HEIGHT,
                        borderRadius: HUE_MARKER_HEIGHT / 2,
                        borderWidth: 1,
                        borderColor: "#ffffff",
                        boxShadow: "0 0 2px rgba(0,0,0,0.6)",
                        pointerEvents: "none",
                    }}
                />
            </View>

            {/* Debug state for testing */}
            <Text
                testID={testID ? `${testID}-debug-hsv` : "hsv-debug-hsv"}
                style={{ position: "absolute", left: -9999 }}
            >
                {JSON.stringify({ h: hue, s: saturation, v: value, hex: currentHex })}
            </Text>
        </View>
    )
}

export default HSVColorPicker
