// HSV wheel, hex/RGB/HSL inputs, recent swatches and an optional None. No
// chrome: the caller positions and frames it.
//
// Recents live in app settings, shared by every picker, and are recorded once
// on close rather than per wheel release, so scrubbing doesn't spam them.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View } from "../primitives"
import { Text } from "../primitives"
import { TextInput } from "./TextInput"
import { Pressable } from "./Pressable"
import { HSVColorPicker } from "./HSVColorPicker"
import { useColors, useOverlay } from "../theme"
import { useRecentColorsOptional } from "./recentColors"
import { useScope, useShortcut } from "../keybindings"
import { hexToRgb, rgbToHex, rgbToHsl, hslToRgb, pressTime, isDoublePress } from "../utils"
import type { PressTime } from "../utils"

const MAX_RECENT_COLORS = 22

// First-frame box estimates for popovers wrapping the panel; ColorPickerPopover
// re-clamps from its measured size, absorbing the swatch row and DirectWrite
// height drift. PANEL is the content box at the default wheel size (measured
// 204 x 302, no recents); POPOVER adds the shell. Position math must use
// POPOVER, or the box overhangs the container by the padding.
const COLOR_PICKER_WIDTH = 204
const COLOR_PICKER_HEIGHT = 302
export const COLOR_PICKER_GAP = 8
/** Shell padding around the panel (`ColorPickerPopover`). */
export const COLOR_PICKER_POPOVER_PADDING = 10
export const COLOR_PICKER_POPOVER_WIDTH = COLOR_PICKER_WIDTH + COLOR_PICKER_POPOVER_PADDING * 2
const COLOR_PICKER_POPOVER_HEIGHT = COLOR_PICKER_HEIGHT + COLOR_PICKER_POPOVER_PADDING * 2

/**
 * Takes SCREEN coords (`getScreenRect()`), returns CONTAINER-LOCAL `{left, top}`.
 * Prefers right of the swatch, flips left on overflow, else takes the roomier
 * side and clamps; top-aligns with the swatch, shifting up to fit.
 */
export function computeColorPickerPosition(
    swatchRect: { x: number; y: number; width: number; height: number },
    containerTestID: string = "app-root",
): { left: number; top: number } {
    const containerEl = magerie.findElementByTestId?.(containerTestID) as
        { getScreenRect?: () => { x: number; y: number; width: number; height: number } } | undefined
    const containerRect = containerEl?.getScreenRect?.() ?? { x: 0, y: 0, width: 9999, height: 9999 }

    const containerLeft = containerRect.x
    const containerTop = containerRect.y
    const containerRight = containerRect.x + containerRect.width
    const containerBottom = containerRect.y + containerRect.height

    const rightSideX = swatchRect.x + swatchRect.width + COLOR_PICKER_GAP
    const leftSideX = swatchRect.x - COLOR_PICKER_POPOVER_WIDTH - COLOR_PICKER_GAP
    const rightFits = rightSideX + COLOR_PICKER_POPOVER_WIDTH <= containerRight
    const leftFits = leftSideX >= containerLeft

    let screenLeft: number
    if (rightFits) {
        screenLeft = rightSideX
    } else if (leftFits) {
        screenLeft = leftSideX
    } else {
        const roomRight = containerRight - (swatchRect.x + swatchRect.width)
        const roomLeft = swatchRect.x - containerLeft
        if (roomRight >= roomLeft) {
            screenLeft = containerRight - COLOR_PICKER_POPOVER_WIDTH - COLOR_PICKER_GAP
        } else {
            screenLeft = containerLeft + COLOR_PICKER_GAP
        }
    }

    let screenTop = swatchRect.y
    if (screenTop + COLOR_PICKER_POPOVER_HEIGHT > containerBottom) {
        screenTop = containerBottom - COLOR_PICKER_POPOVER_HEIGHT - COLOR_PICKER_GAP
    }
    if (screenTop < containerTop + COLOR_PICKER_GAP) {
        screenTop = containerTop + COLOR_PICKER_GAP
    }

    return {
        left: screenLeft - containerLeft,
        top: screenTop - containerTop,
    }
}

export interface ColorPickerPanelProps {
    /** `#rrggbb` */
    color: string
    /** Live: each move of a wheel drag, and only then. */
    onChange?: (hex: string) => void
    /** Commit: wheel release, hex / RGB / HSL submit, a recent swatch. */
    onChangeEnd: (hex: string) => void
    onClose: () => void
    /** Wheel size. Default 180. */
    size?: number
    /** Default "color-picker-panel". */
    testID?: string
    /** Offers a None swatch first in the row; the caller decides what none
     *  stores. Picking a colour afterwards commits through `onChangeEnd`. */
    onNone?: () => void
    /** Shows None selected. Pass the last solid colour as `color`, for the
     *  wheel to start from. */
    isNone?: boolean
}

interface ChannelInputs {
    hex: string       // 6 uppercase chars, no '#'
    r: string; g: string; b: string   // 0-255 integer strings
    h: string; s: string; l: string   // H 0-360, S/L 0-100
}

function inputsFromHex(hex: string): ChannelInputs {
    const rgb = hexToRgb(hex)
    const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b)
    return {
        hex: hex.slice(1).toUpperCase(),
        r: Math.round(rgb.r * 255).toString(),
        g: Math.round(rgb.g * 255).toString(),
        b: Math.round(rgb.b * 255).toString(),
        h: Math.round(hsl.h * 360).toString(),
        s: Math.round(hsl.s * 100).toString(),
        l: Math.round(hsl.l * 100).toString(),
    }
}

function clampInt(v: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, Math.round(v)))
}

export const ColorPickerPanel = React.memo(function ColorPickerPanel({
    color,
    onChange,
    onChangeEnd,
    onClose,
    size = 180,
    testID = "color-picker-panel",
    onNone,
    isNone = false,
}: ColorPickerPanelProps) {
    const overlay = useOverlay()
    const colors = useColors()
    const recentCtx = useRecentColorsOptional()
    const recentColors = useMemo(
        () => recentCtx?.recentColors ?? [],
        [recentCtx?.recentColors],
    )
    const setRecentRef = useRef(recentCtx?.setRecentColors)
    setRecentRef.current = recentCtx?.setRecentColors
    const recentColorsRef = useRef(recentColors)
    recentColorsRef.current = recentColors

    const [localColor, setLocalColor] = useState(color)
    const [inputs, setInputs] = useState<ChannelInputs>(() => inputsFromHex(color))

    const onChangeRef = useRef(onChange)
    onChangeRef.current = onChange
    const onChangeEndRef = useRef(onChangeEnd)
    onChangeEndRef.current = onChangeEnd
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose

    // External changes (e.g. the eyedropper).
    const lastExternalRef = useRef(color)
    if (color !== lastExternalRef.current) {
        lastExternalRef.current = color
        setLocalColor(color)
        setInputs(inputsFromHex(color))
    }

    const initialColorRef = useRef(color.toLowerCase())
    const localColorRef = useRef(localColor)
    localColorRef.current = localColor
    useEffect(() => {
        return () => {
            const final = localColorRef.current.toLowerCase()
            if (final === initialColorRef.current) return
            const setRecent = setRecentRef.current
            if (!setRecent) return
            const current = recentColorsRef.current
            const next = [final, ...current.filter(c => c.toLowerCase() !== final)].slice(0, MAX_RECENT_COLORS)
            setRecent(next)
        }
    }, [])

    // A keybinding, not a root onKeyDown: the global key handler runs before
    // React handlers, and GRAPH_CANCEL would eat Escape inside a "node-graph"
    // context. The open panel is an overlay scope, over a selected gradient
    // stop's edit scope, under a field being edited.
    useScope("overlay:color-picker")
    useShortcut("Escape", () => onCloseRef.current(), {
        scope: "overlay:color-picker",
        suppressInTextInput: false,
    })

    // Two wheel releases within this close the panel.
    const DOUBLE_CLICK_MS = 400
    const lastChangeEndRef = useRef<PressTime | null>(null)

    // `skipSource` keeps that channel set as typed: HSL -> hex -> HSL drops H/S
    // when the colour is achromatic.
    const commit = useCallback((hex: string, skipSource?: "hex" | "rgb" | "hsl") => {
        setLocalColor(hex)
        const fresh = inputsFromHex(hex)
        setInputs(prev => ({
            hex: skipSource === "hex" ? prev.hex : fresh.hex,
            r: skipSource === "rgb" ? prev.r : fresh.r,
            g: skipSource === "rgb" ? prev.g : fresh.g,
            b: skipSource === "rgb" ? prev.b : fresh.b,
            h: skipSource === "hsl" ? prev.h : fresh.h,
            s: skipSource === "hsl" ? prev.s : fresh.s,
            l: skipSource === "hsl" ? prev.l : fresh.l,
        }))
        onChangeEndRef.current(hex)
    }, [])

    const handlePickerChange = useCallback((hex: string) => {
        // The wheel ignores external syncs during its own drag (HSVColorPicker),
        // so this doesn't fight it.
        setLocalColor(hex)
        setInputs(inputsFromHex(hex))
        onChangeRef.current?.(hex)
    }, [])

    const handlePickerChangeEnd = useCallback((hex: string, at?: PressTime) => {
        commit(hex)
        const now = at ?? pressTime()
        if (isDoublePress(lastChangeEndRef.current, now, DOUBLE_CLICK_MS)) {
            lastChangeEndRef.current = null
            onCloseRef.current()
        } else {
            lastChangeEndRef.current = now
        }
    }, [commit])

    const handleHexSubmit = useCallback(() => {
        let hex = inputs.hex.replace("#", "").trim()
        if (/^[0-9a-fA-F]{6}$/.test(hex)) {
            commit(`#${hex.toLowerCase()}`)
        } else if (/^[0-9a-fA-F]{3}$/.test(hex)) {
            hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2]
            commit(`#${hex.toLowerCase()}`)
        } else {
            setInputs(inputsFromHex(localColorRef.current))
        }
    }, [inputs.hex, commit])

    const commitRgb = useCallback(() => {
        const r = parseInt(inputs.r, 10)
        const g = parseInt(inputs.g, 10)
        const b = parseInt(inputs.b, 10)
        if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
            setInputs(inputsFromHex(localColorRef.current))
            return
        }
        commit(rgbToHex(clampInt(r, 0, 255) / 255, clampInt(g, 0, 255) / 255, clampInt(b, 0, 255) / 255), "rgb")
    }, [inputs.r, inputs.g, inputs.b, commit])

    const commitHsl = useCallback(() => {
        const h = parseInt(inputs.h, 10)
        const s = parseInt(inputs.s, 10)
        const l = parseInt(inputs.l, 10)
        if (Number.isNaN(h) || Number.isNaN(s) || Number.isNaN(l)) {
            setInputs(inputsFromHex(localColorRef.current))
            return
        }
        const rgb = hslToRgb(
            ((clampInt(h, 0, 360)) % 360) / 360,
            clampInt(s, 0, 100) / 100,
            clampInt(l, 0, 100) / 100,
        )
        commit(rgbToHex(rgb.r, rgb.g, rgb.b), "hsl")
    }, [inputs.h, inputs.s, inputs.l, commit])

    const handleRecentClick = useCallback((hex: string) => {
        commit(hex)
    }, [commit])

    // Enter commits. Escape never reaches onKeyDown: the shortcut above takes it.
    const makeKeyHandler = useCallback((submit: () => void) =>
        (e: { key: string }) => {
            if (e.key === "Enter") submit()
        }
    , [])

    const fieldBg = "rgba(255,255,255,0.08)"
    const fieldText = overlay.omniItemText
    // The channel names are read, so readable text (#922 H8).
    const labelColor = colors.textSecondary

    return (
        <View
            testID={testID}
            style={{ gap: 8 }}
            onPointerDown={(e: { stopPropagation: () => void }) => e.stopPropagation()}
        >
            <HSVColorPicker
                testID={`${testID}-hsv`}
                color={localColor}
                onChange={handlePickerChange}
                onChangeEnd={handlePickerChangeEnd}
                size={size}
            />

            {/* "#" sits inside the input's rounded field. */}
            <View
                style={{
                    flexDirection: "row",
                    alignItems: "center",
                    height: 26,
                    backgroundColor: fieldBg,
                    borderRadius: 6,
                    paddingHorizontal: 8,
                }}
            >
                <Text style={{ color: labelColor, fontSize: 13, fontWeight: 600 as const }}>#</Text>
                <TextInput
                    testID={`${testID}-hex-input`}
                    value={inputs.hex}
                    onChangeText={(v) => setInputs(prev => ({ ...prev, hex: v }))}
                    onBlur={handleHexSubmit}
                    onKeyDown={makeKeyHandler(handleHexSubmit)}
                    style={{
                        flex: 1,
                        marginLeft: 4,
                        height: 22,
                        color: fieldText,
                        fontSize: 13,
                        fontWeight: 500 as const,
                    }}
                />
            </View>

            {/* RGB row */}
            <View style={{ flexDirection: "row", gap: 6 }}>
                <ChannelField
                    testID={`${testID}-r-input`}
                    label="R"
                    value={inputs.r}
                    onChange={(v) => setInputs(prev => ({ ...prev, r: v }))}
                    onCommit={commitRgb}
                    onKeyDown={makeKeyHandler(commitRgb)}
                    fieldBg={fieldBg}
                    fieldText={fieldText}
                    labelColor={labelColor}
                />
                <ChannelField
                    testID={`${testID}-g-input`}
                    label="G"
                    value={inputs.g}
                    onChange={(v) => setInputs(prev => ({ ...prev, g: v }))}
                    onCommit={commitRgb}
                    onKeyDown={makeKeyHandler(commitRgb)}
                    fieldBg={fieldBg}
                    fieldText={fieldText}
                    labelColor={labelColor}
                />
                <ChannelField
                    testID={`${testID}-b-input`}
                    label="B"
                    value={inputs.b}
                    onChange={(v) => setInputs(prev => ({ ...prev, b: v }))}
                    onCommit={commitRgb}
                    onKeyDown={makeKeyHandler(commitRgb)}
                    fieldBg={fieldBg}
                    fieldText={fieldText}
                    labelColor={labelColor}
                />
            </View>

            {/* HSL row */}
            <View style={{ flexDirection: "row", gap: 6 }}>
                <ChannelField
                    testID={`${testID}-h-input`}
                    label="H"
                    value={inputs.h}
                    onChange={(v) => setInputs(prev => ({ ...prev, h: v }))}
                    onCommit={commitHsl}
                    onKeyDown={makeKeyHandler(commitHsl)}
                    fieldBg={fieldBg}
                    fieldText={fieldText}
                    labelColor={labelColor}
                />
                <ChannelField
                    testID={`${testID}-s-input`}
                    label="S"
                    value={inputs.s}
                    onChange={(v) => setInputs(prev => ({ ...prev, s: v }))}
                    onCommit={commitHsl}
                    onKeyDown={makeKeyHandler(commitHsl)}
                    fieldBg={fieldBg}
                    fieldText={fieldText}
                    labelColor={labelColor}
                />
                <ChannelField
                    testID={`${testID}-l-input`}
                    label="L"
                    value={inputs.l}
                    onChange={(v) => setInputs(prev => ({ ...prev, l: v }))}
                    onCommit={commitHsl}
                    onKeyDown={makeKeyHandler(commitHsl)}
                    fieldBg={fieldBg}
                    fieldText={fieldText}
                    labelColor={labelColor}
                />
            </View>

            {/* None (when offered) + recently-used swatches */}
            {(recentColors.length > 0 || onNone) && (
                <View
                    testID={`${testID}-recents`}
                    style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}
                >
                    {onNone && (
                        <Pressable
                            testID={`${testID}-none`}
                            onPress={onNone}
                            style={({ hovered }) => ({
                                width: 16,
                                height: 16,
                                borderRadius: 3,
                                borderWidth: 1,
                                borderColor: isNone || hovered ? overlay.omniItemText : overlay.omniBorder,
                                alignItems: "center",
                                justifyContent: "center",
                                overflow: "hidden",
                            })}
                        >
                            {/* eslint-disable-next-line magerie/no-raw-hex-colors -- red "no color" strike is a fixed convention (the style bar's None swatch), not an error-state token */}
                            <View style={{ position: "absolute", width: 22, height: 2, backgroundColor: "#ef4444", transform: [{ rotate: "-45deg" }] }} />
                        </Pressable>
                    )}
                    {recentColors.map((hex, i) => (
                        <Pressable
                            key={`${hex}-${i}`}
                            testID={`${testID}-recent-${i}`}
                            onPress={() => handleRecentClick(hex)}
                            style={({ hovered }) => ({
                                width: 16,
                                height: 16,
                                borderRadius: 3,
                                backgroundColor: hex,
                                borderWidth: 1,
                                borderColor: hovered ? overlay.omniItemText : overlay.omniBorder,
                            })}
                        />
                    ))}
                </View>
            )}
        </View>
    )
})

interface ChannelFieldProps {
    testID: string
    label: string
    value: string
    onChange: (v: string) => void
    onCommit: () => void
    onKeyDown: (e: { key: string }) => void
    fieldBg: string
    fieldText: string
    labelColor: string
}

function ChannelField({ testID, label, value, onChange, onCommit, onKeyDown, fieldBg, fieldText, labelColor }: ChannelFieldProps) {
    return (
        <View
            style={{
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                height: 24,
                backgroundColor: fieldBg,
                borderRadius: 5,
                paddingHorizontal: 6,
            }}
        >
            <Text style={{ color: labelColor, fontSize: 10, fontWeight: 600 as const }}>{label}</Text>
            <TextInput
                testID={testID}
                value={value}
                onChangeText={onChange}
                onBlur={onCommit}
                onKeyDown={onKeyDown}
                style={{
                    flex: 1,
                    marginLeft: 4,
                    height: 20,
                    color: fieldText,
                    fontSize: 11,
                    fontWeight: 500 as const,
                }}
            />
        </View>
    )
}
