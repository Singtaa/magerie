// Procreate-style two-row slider for a node body: label and value (click to
// edit) over a track with a pill handle. A press on the track sets the value
// under the pointer at once, as every slider in the app does, and a drag
// follows it; a click on the value opens it for typing.

import React, { useCallback, useEffect, useRef, useState } from "react"
import { SliderTrackFill, SliderValueText, SLIDER_HANDLE_WIDTH, SLIDER_HIT_HEIGHT } from "./sliderLive"
import { View } from "../../primitives"
import { Text } from "../../primitives"
import { TextInput } from "../TextInput"
import { EditBackdrop } from "./EditBackdrop"
import { useAppOverlay } from "../AppOverlay"
import { Tooltip } from "../../tooltip"
import { useColors, useSliderColors, useTypography } from "../../theme"
import { setTextInputFocused, useTextInputFocusAhead } from "../../keybindings"
import { useFieldKeys } from "./fieldKeys"
import { useNumberDrag, type TrackCurve } from "../../number-drag"
import type { PointerEvent, LayoutEvent } from "../../styles"
import type { TextInputElement } from "../../magerie"
import { resolveTypedNumber, shownNumber } from "../../utils"
import type { ChangePhase } from "../../utils"

export { SLIDER_HANDLE_WIDTH, SLIDER_HIT_HEIGHT } from "./sliderLive"
/** Explicit so calculateNodeMinSize can add it exactly. */
export const SLIDER_ENDPOINT_ROW_HEIGHT = 12

export interface NodeSliderRowProps {
    label: string
    value: number
    min: number
    max: number
    step?: number
    /** Shown instead of `value` when driven (e.g. Time playback). */
    displayValue?: number
    /** Defaults to integer / 0.1 / 0.01 by step. */
    formatValue?: (v: number) => string
    /** Inverse of `formatValue`, needed when it rescales ("50%" must parse to
     *  0.5). Default parseFloat; NaN rejects the edit. */
    parseValue?: (text: string) => number
    /** Typed entry may pass max ("above"), min ("below"), or both (true). */
    allowUnbounded?: boolean | "above" | "below"
    /** Cap for typed entry above `max`; the track stays min..max. */
    entryMax?: number
    /** How values spread along the track; typed entry is unaffected. */
    curve?: TrackCurve
    /** When true, the row sits inside a multi-control row group: no marginBottom, flex: 1. */
    inRow?: boolean
    /** Wired to an input port: drag and edit are inert and the handle hidden,
     *  so the row reads as a live value. */
    disabled?: boolean
    /** Words under the track ends ("Hard" ... "Soft"), in a row of fixed
     *  height SLIDER_ENDPOINT_ROW_HEIGHT so node heights stay exact. */
    endpointLabels?: { min: string; max: string }
    /** Accent dot after the label: the value was overridden elsewhere (like
     *  NodeSectionHeader's `modified`). TestID `${trackTestID}-indicator`. */
    indicatorDot?: boolean
    /** Checked before `disabled`, so it works on wired rows too. */
    onAltClick?: () => void
    /** For port-row alignment. */
    onLayout?: (e: LayoutEvent) => void
    /** Used by the native playback bypass tests. */
    valueTestID?: string
    /** After the label, inside its group so the value stays flush right (e.g.
     *  a lock toggle). */
    trailing?: React.ReactNode
    /** On the label: the param's name and meaning. */
    tooltip?: { title: string; description: string }
    /** The draggable area; also prefixes -handle and -indicator. */
    trackTestID?: string
    /** "live" per drag frame; "commit" on release and on edit commit. */
    onChange: (value: number, phase?: ChangePhase) => void
    /** The row is Mixed: a typed step goes here for each member to take from
     *  its own value (utils/fieldMath). */
    onMixedStep?: (step: (current: number) => number | null) => void
}

function defaultFormat(v: number, step?: number): string {
    const s = step ?? 1
    if (s >= 1) return Math.round(v).toString()
    if (s >= 0.1) return v.toFixed(1)
    return v.toFixed(2)
}

function blurEditInput() {
    const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => TextInputElement | undefined } }
    g.magerie?.findElementByTestId?.("node-slider-edit")?.setFocused(false)
    setTextInputFocused(false)
}

export function NodeSliderRow({
    label,
    value,
    min,
    max,
    step,
    displayValue,
    formatValue,
    parseValue,
    allowUnbounded,
    entryMax,
    curve,
    inRow,
    disabled,
    endpointLabels,
    indicatorDot,
    onAltClick,
    onLayout,
    valueTestID,
    trackTestID,
    trailing,
    tooltip,
    onChange,
    onMixedStep,
}: NodeSliderRowProps) {
    const colors = useColors()
    const sliderColors = useSliderColors()
    const typo = useTypography()
    const appOverlay = useAppOverlay()

    const [isEditing, setIsEditing] = useState(false)
    const [editValue, setEditValue] = useState("")
    // A press on the track sets the value under the pointer; Shift lands on
    // a tenth of the step. The drag's value is live: the value text and the
    // track write their elements and React hears once when the drag ends
    // (sliderLive.tsx, #1321).
    const drag = useNumberDrag(
        { mode: "absolute", min, max, step: step ?? 1, inset: SLIDER_HANDLE_WIDTH / 2, shift: "finerGrid", curve },
        { value, disabled, onAltPress: onAltClick, onChange: (v, phase) => onChange(v, phase) },
    )
    const live = drag.live
    // React key: a fresh native TextInput per session (autoFocus is mount-time
    // only).
    const [editSession, setEditSession] = useState(0)
    // Opened by a typed key (fieldKeys): the caret after it, not all selected.
    const [caretAtEnd, setCaretAtEnd] = useState(false)

    const committedRef = useRef(false)
    // What the edit opened with: committed unchanged, it parses as it always did.
    const openedTextRef = useRef("")
    // Swallows the blur a closed TextInput fires on unmount; otherwise it
    // cancels the next session (a 1-frame flash).
    const skipNextBlurRef = useRef(false)

    const clamp = (v: number): number => Math.max(min, Math.min(max, v))

    const format = useCallback((v: number): string => formatValue ? formatValue(v) : defaultFormat(v, step), [formatValue, step])
    // What the value text shows now, read at the moment an edit opens or commits.
    const shownString = (): string => format(displayValue ?? live.get() ?? value)

    const focusAhead = useTextInputFocusAhead()
    const startEditing = (typed?: string) => {
        committedRef.current = false
        const displayString = shownString()
        openedTextRef.current = displayString
        setEditValue(typed ?? displayString)
        setCaretAtEnd(typed !== undefined)
        setEditSession(s => s + 1)
        setIsEditing(true)
        focusAhead()
    }

    const commitEdit = () => {
        if (committedRef.current) return
        committedRef.current = true
        skipNextBlurRef.current = true
        // Typed math (utils/fieldMath): a step goes from what the field shows,
        // or to each member when it shows Mixed.
        const shown = onMixedStep ? NaN : parseValue ? shownNumber(shownString()) : value
        const typed = resolveTypedNumber(editValue, shown, parseValue, openedTextRef.current)
        if (typed && "step" in typed) onMixedStep?.(typed.step)
        else if (typed) {
            let next = typed.value
            if (allowUnbounded === true) {
                // unbounded both directions
            } else if (allowUnbounded === "above") {
                next = Math.max(min, next)
            } else if (allowUnbounded === "below") {
                next = Math.min(max, next)
            } else {
                next = clamp(next)
            }
            if (entryMax !== undefined && next > entryMax) next = entryMax
            onChange(next, "commit")
        }
        setIsEditing(false)
    }

    const cancelEdit = () => {
        // The unmount blur of an intentional close, or the second pass of
        // Escape/commit.
        if (skipNextBlurRef.current) {
            skipNextBlurRef.current = false
            return
        }
        if (committedRef.current) return
        committedRef.current = true
        skipNextBlurRef.current = true
        setIsEditing(false)
        blurEditInput()
    }

    // Tab, Enter and Escape, the field's place in Tab order, and the keys
    // held after Enter or Escape.
    const keys = useFieldKeys({
        isEditing,
        disabled,
        editorTestID: "node-slider-edit",
        open: startEditing,
        commit: () => { commitEdit(); blurEditInput() },
        // A key closes it whatever an earlier close left to absorb.
        cancel: () => { skipNextBlurRef.current = false; cancelEdit() },
    })

    // Click-outside commit: an EditBackdrop in the overlay slot, cut around the
    // field so a click there sets the caret and a drag selects. TextInput's
    // onBlur fires only when focus moves to another focusable, so a click on a
    // plain View would never dismiss it.
    const commitEditRef = useRef(commitEdit)
    commitEditRef.current = commitEdit
    const ownsOverlayRef = useRef(false)
    useEffect(() => {
        if (!isEditing || !appOverlay) return
        ownsOverlayRef.current = true
        appOverlay.setOverlay(
            <EditBackdrop
                testID="node-slider-edit-backdrop"
                fieldTestID="node-slider-edit"
                onPressOutside={() => commitEditRef.current()}
            />
        )
        return () => {
            if (ownsOverlayRef.current) {
                ownsOverlayRef.current = false
                appOverlay.setOverlay(null)
            }
        }
    }, [isEditing, appOverlay])

    return (
        <View
            testID={keys.rootTestID}
            style={{
                marginBottom: inRow ? 0 : 8,
                flex: inRow ? 1 : undefined,
            }}
            onLayout={onLayout}
        >
            {keys.heldInput}
            <View style={{ opacity: isEditing ? 0 : 1 }}>
                {/* Row 1: label + clickable value */}
                <View
                    onPointerDown={(e: PointerEvent) => {
                        e.stopPropagation()
                        if (e.altKey && onAltClick) { onAltClick(); return }
                        if (!disabled) keys.start()
                    }}
                    style={{ paddingTop: 6, paddingBottom: 2, flexDirection: "row", justifyContent: "space-between" }}
                >
                    <View style={{ flexDirection: "row", alignItems: "center" }}>
                        <Tooltip title={tooltip?.title} description={tooltip?.description} disabled={!tooltip}
                                 testID={trackTestID ? `${trackTestID}-tip` : undefined}>
                            <Text
                                testID={trackTestID ? `${trackTestID}-label` : undefined}
                                style={{ color: colors.textSecondary, fontSize: typo.fontSizeLg }}
                            >
                                {label}
                            </Text>
                        </Tooltip>
                        {indicatorDot && (
                            <View
                                testID={trackTestID ? `${trackTestID}-indicator` : undefined}
                                style={{
                                    width: 5,
                                    height: 5,
                                    borderRadius: 2.5,
                                    marginLeft: 6,
                                    backgroundColor: colors.accent,
                                }}
                            />
                        )}
                        {trailing}
                    </View>
                    <SliderValueText
                        live={live}
                        value={value}
                        displayValue={displayValue}
                        format={format}
                        testID={valueTestID}
                        // Holding the keys after Enter or Escape: the value in
                        // the accent, its focus mark.
                        color={keys.held ? colors.accent : colors.textSecondary}
                        fontSize={typo.fontSizeLg}
                    />
                </View>

                {/* Row 2: track + handle */}
                <View
                    testID={trackTestID}
                    style={{ height: SLIDER_HIT_HEIGHT, justifyContent: "center" }}
                    {...drag.handlers}
                >
                    <SliderTrackFill
                        live={live}
                        value={value}
                        displayValue={displayValue}
                        min={min}
                        max={max}
                        curve={curve}
                        disabled={disabled}
                        handleTestID={trackTestID ? `${trackTestID}-handle` : undefined}
                        trackColor={colors.backgroundSecondary}
                        fillColor={colors.accentFill}
                        thumbColor={sliderColors.thumb}
                    />
                </View>

                {/* Row 3: fixed height and centred cap-trim text, so its share
                    of node height is exact on both platforms. */}
                {endpointLabels && (
                    <View style={{
                        height: SLIDER_ENDPOINT_ROW_HEIGHT,
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                    }}>
                        <Text
                            testID={trackTestID ? `${trackTestID}-endpoint-min` : undefined}
                            style={{ color: colors.textSecondary, fontSize: typo.fontSizeXs }}
                        >
                            {endpointLabels.min}
                        </Text>
                        <Text
                            testID={trackTestID ? `${trackTestID}-endpoint-max` : undefined}
                            style={{ color: colors.textSecondary, fontSize: typo.fontSizeXs }}
                        >
                            {endpointLabels.max}
                        </Text>
                    </View>
                )}
            </View>

            {/* Inline edit overlay */}
            {isEditing && (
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
                        testID="node-slider-edit"
                        value={editValue}
                        onChangeText={setEditValue}
                        onBlur={cancelEdit}
                        onKeyDown={keys.onEditKeyDown}
                        selection={{ start: caretAtEnd ? editValue.length : 0, end: editValue.length }}
                        style={{
                            height: 26,
                            backgroundColor: colors.background,
                            borderRadius: 4,
                            paddingHorizontal: 8,
                            color: colors.text,
                            fontSize: 14,
                        }}
                        autoFocus
                    />
                </View>
            )}
        </View>
    )
}
