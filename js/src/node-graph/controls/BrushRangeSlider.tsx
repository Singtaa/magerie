import React, { memo, useRef, useCallback, useState, useEffect } from "react"
import { View, Text, TextInput, Pressable, EditBackdrop, useAppOverlay } from "../../components"
import { useColors, useSliderColors, useTypography } from "../../theme"
import { Tooltip } from "../../tooltip"
import type { PointerEvent } from "../../styles"
import type { TextInputElement } from "../../magerie"
import { setTextInputFocused, useKeybindingsCommandsOptional, useScope, useTextInputFocusAhead } from "../../keybindings"
import type { ChangePhase } from "../../utils"
import { useNumberDrag } from "../../number-drag"

const TRACK_HEIGHT = 4
const HANDLE_WIDTH = 18
const HANDLE_HEIGHT = 10
const HANDLE_RADIUS = HANDLE_HEIGHT / 2
/** Explicit so calculateNodeMinSize can add the row exactly. */
export const RANGE_SLIDER_HIT_HEIGHT = 18
const HIT_HEIGHT = RANGE_SLIDER_HIT_HEIGHT

export interface BrushRangeSliderProps {
    label: string
    tooltip?: { title: string; description: string }
    minValue: number
    maxValue: number
    min?: number
    max?: number
    step?: number
    formatValue?: (v: number) => string
    /** Inverse of formatValue; pass one with a custom formatValue. */
    parseValue?: (text: string) => number
    onChangeMin: (value: number, phase?: ChangePhase) => void
    onChangeMax: (value: number, phase?: ChangePhase) => void
    /** On the track row. */
    testID?: string
}

export const BrushRangeSlider = memo(function BrushRangeSlider({
    label,
    tooltip,
    minValue,
    maxValue,
    min = 0,
    max = 1,
    step = 0.01,
    formatValue,
    parseValue,
    onChangeMin,
    onChangeMax,
    testID,
}: BrushRangeSliderProps) {
    const colors = useColors()
    const sliderColors = useSliderColors()
    const typo = useTypography()
    const appOverlay = useAppOverlay()
    // Drives the handle mid-drag; cleared on release so the prop takes over.
    const [dragMinValue, setDragMinValue] = useState<number | null>(null)
    const [dragMaxValue, setDragMaxValue] = useState<number | null>(null)
    const [editing, setEditing] = useState<"min" | "max" | null>(null)
    const [editText, setEditText] = useState("")
    // The TextInput's key: autoFocus is mount-time, so each session needs a
    // fresh element.
    const [editSession, setEditSession] = useState(0)
    const committedRef = useRef(false)
    // Set on an intentional close: absorbs the old TextInput's unmount blur,
    // which would otherwise cancel the next session.
    const skipNextBlurRef = useRef(false)

    const clamp = (v: number) => {
        const stepped = Math.round(v / step) * step
        return Math.max(min, Math.min(max, stepped))
    }

    const inset = HANDLE_WIDTH / 2
    const effectiveMinValue = dragMinValue ?? minValue
    const effectiveMaxValue = dragMaxValue ?? maxValue
    const minFrac = (effectiveMinValue - min) / (max - min)
    const maxFrac = (effectiveMaxValue - min) / (max - min)
    const format = formatValue ?? ((v: number) => `${Math.round(v * 100)}%`)
    // Always divide: a range check read "1" as 100% on a [0, 1] range.
    const parse = parseValue ?? ((s: string) => parseFloat(s.replace("%", "")) / 100)

    const blurInput = () => {
        const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => TextInputElement | undefined } }
        g.magerie?.findElementByTestId?.("range-slider-edit")?.setFocused(false)
        setTextInputFocused(false)
    }

    const focusAhead = useTextInputFocusAhead()
    const startEditing = useCallback((which: "min" | "max") => {
        committedRef.current = false
        setEditText(format(which === "min" ? minValue : maxValue))
        setEditSession(s => s + 1)
        setEditing(which)
        focusAhead()
    }, [minValue, maxValue, format, focusAhead])

    const commitEdit = useCallback(() => {
        if (committedRef.current) return
        committedRef.current = true
        skipNextBlurRef.current = true
        const parsed = parse(editText)
        if (!isNaN(parsed)) {
            const finalValue = clamp(parsed)
            if (editing === "min") {
                onChangeMin(Math.min(finalValue, maxValue), "commit")
            } else if (editing === "max") {
                onChangeMax(Math.max(finalValue, minValue), "commit")
            }
        }
        setEditing(null)
    }, [editText, editing, parse, minValue, maxValue, onChangeMin, onChangeMax])

    const cancelEdit = useCallback(() => {
        // Also absorbs the blur from this same Escape / commit.
        if (skipNextBlurRef.current) {
            skipNextBlurRef.current = false
            return
        }
        if (committedRef.current) return
        committedRef.current = true
        skipNextBlurRef.current = true
        setEditing(null)
        blurInput()
    }, [])

    const handleEditKeyDown = useCallback((e: { key: string }) => {
        if (e.key === "Escape") {
            cancelEdit()
        } else if (e.key === "Enter") {
            commitEdit()
            blurInput()
        }
    }, [commitEdit, cancelEdit])

    // The global key handler consumes ESC before onKeyDown.
    const keybindings = useKeybindingsCommandsOptional()
    const escIdRef = useRef(`range-esc-${Math.random().toString(36).slice(2)}`)
    const cancelEditRef = useRef(cancelEdit)
    cancelEditRef.current = cancelEdit
    // The editor is a field from the press that opens it: its Escape is the
    // text scope's.
    useScope("text", editing !== null)
    useEffect(() => {
        if (!editing || !keybindings) return
        keybindings.registerCallbackShortcut({
            shortcut: "Escape",
            id: escIdRef.current,
            callback: () => cancelEditRef.current(),
            suppressInTextInput: false,
            scope: "text",
        })
        return () => keybindings.unregisterCallbackShortcut(escIdRef.current)
    }, [editing])

    // Backdrop commits on click-outside: onBlur fires only when focus moves to
    // another focusable element, never on a plain View click.
    const commitEditRef = useRef(commitEdit)
    commitEditRef.current = commitEdit
    const ownsOverlayRef = useRef(false)
    useEffect(() => {
        if (!editing || !appOverlay) return
        ownsOverlayRef.current = true
        appOverlay.setOverlay(
            <EditBackdrop
                testID="range-slider-edit-backdrop"
                fieldTestID="range-slider-edit"
                onPressOutside={() => commitEditRef.current()}
            />
        )
        return () => {
            if (ownsOverlayRef.current) {
                ownsOverlayRef.current = false
                appOverlay.setOverlay(null)
            }
        }
    }, [editing, appOverlay])

    // A press moves the nearer thumb to the pointer and a drag follows it,
    // up to the other thumb; Shift does nothing here (#1418). The drag's
    // value commits on release: interim writes never reach the props.
    const drag = useNumberDrag(
        { mode: "absolute", min, max, step, inset, shift: "nothing" },
        {
            value: [minValue, maxValue],
            onChange: (v, phase, thumb) => {
                const setDrag = thumb === 0 ? setDragMinValue : setDragMaxValue
                const send = thumb === 0 ? onChangeMin : onChangeMax
                setDrag(phase === "live" ? v : null)
                send(v, phase)
            },
        },
    )
    const { onLayout: onTrackLayout, ...trackPointer } = drag.handlers

    return (
        <View style={{ marginBottom: 8 }}>
            {/* Opacity 0, not unmounted, so neighbours don't shift */}
            <View style={{ opacity: editing ? 0 : 1 }}>
                {/* Min + label + max */}
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                    <Pressable onPress={() => startEditing("min")} onPointerDown={(e: PointerEvent) => e.stopPropagation()}>
                        {/* One line, so DirectWrite's wider glyphs can't wrap
                            and grow the row */}
                        <Text numberOfLines={1} style={{ color: colors.textSecondary, fontSize: typo.fontSizeLg, width: 40 }}>{format(effectiveMinValue)}</Text>
                    </Pressable>
                    <View style={{ flex: 1, alignItems: "center" }}>
                        <Tooltip title={tooltip?.title} description={tooltip?.description} disabled={!tooltip}
                                 testID={testID ? `${testID}-tip` : undefined}>
                            <Text style={{ color: colors.textSecondary, fontSize: typo.fontSizeLg }}>{label}</Text>
                        </Tooltip>
                    </View>
                    <Pressable onPress={() => startEditing("max")} onPointerDown={(e: PointerEvent) => e.stopPropagation()}>
                        <View style={{ width: 40, alignItems: "flex-end" }}>
                            <Text numberOfLines={1} style={{ color: colors.textSecondary, fontSize: typo.fontSizeLg }}>{format(effectiveMaxValue)}</Text>
                        </View>
                    </Pressable>
                </View>

                {/* Track */}
                <View
                    testID={testID}
                    style={{ height: HIT_HEIGHT, justifyContent: "center" }}
                    onLayout={onTrackLayout}
                    {...(editing ? {} : trackPointer)}
                >
                    <View style={{
                        height: TRACK_HEIGHT,
                        borderRadius: TRACK_HEIGHT / 2,
                        backgroundColor: colors.backgroundSecondary,
                    }}>
                        {/* Fill */}
                        <View style={{
                            position: "absolute",
                            left: `${minFrac * 100}%`,
                            width: `${(maxFrac - minFrac) * 100}%`,
                            height: TRACK_HEIGHT,
                            borderRadius: TRACK_HEIGHT / 2,
                            backgroundColor: colors.accentFill,
                        }} />
                    </View>

                    {/* Min handle */}
                    <View style={{
                        position: "absolute",
                        left: `${minFrac * 100}%`,
                        top: (HIT_HEIGHT - HANDLE_HEIGHT) / 2,
                        width: HANDLE_WIDTH,
                        height: HANDLE_HEIGHT,
                        borderRadius: HANDLE_RADIUS,
                        backgroundColor: sliderColors.thumb,
                        marginLeft: -HANDLE_WIDTH / 2 + inset * (1 - minFrac * 2),
                        boxShadow: "0 1px 3px rgba(0,0,0,0.3)",
                    }} />

                    {/* Max handle */}
                    <View style={{
                        position: "absolute",
                        left: `${maxFrac * 100}%`,
                        top: (HIT_HEIGHT - HANDLE_HEIGHT) / 2,
                        width: HANDLE_WIDTH,
                        height: HANDLE_HEIGHT,
                        borderRadius: HANDLE_RADIUS,
                        backgroundColor: sliderColors.thumb,
                        marginLeft: -HANDLE_WIDTH / 2 + inset * (1 - maxFrac * 2),
                        boxShadow: "0 1px 3px rgba(0,0,0,0.3)",
                    }} />
                </View>
            </View>

            {/* Centered so min and max edits land in the same spot */}
            {editing && (
                <View
                    style={{
                        position: "absolute",
                        left: 0, right: 0, top: 0, bottom: 0,
                        justifyContent: "center",
                    }}
                    onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                >
                    <TextInput
                        key={editSession}
                        testID="range-slider-edit"
                        value={editText}
                        onChangeText={setEditText}
                        onBlur={cancelEdit}
                        onKeyDown={handleEditKeyDown}
                        selection={{ start: 0, end: editText.length }}
                        style={{
                            height: 24,
                            backgroundColor: colors.background,
                            borderRadius: 4, paddingHorizontal: 8,
                            color: colors.text, fontSize: typo.fontSizeLg,
                            textAlign: "center",
                        }}
                        autoFocus
                    />
                </View>
            )}
        </View>
    )
})
