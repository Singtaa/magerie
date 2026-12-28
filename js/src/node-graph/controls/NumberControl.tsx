// Slider mode (absolute) delegates to the NodeSliderRow shell; Number mode
// (relative) is a Blender-style bar. Click the value to edit inline.

import React, { useState, useRef, useCallback, useEffect } from "react"
import { View, Text, TextInput, NodeSliderRow, EditBackdrop, useAppOverlay, isPrimaryPress, useFieldKeys } from "../../components"
import { useColors, useNodeGraph, useTypography } from "../../theme"
import { Tooltip } from "../../tooltip"
import type { PointerEvent, LayoutEvent } from "../../styles"
import type { BoxElement, TextElement, TextInputElement } from "../../magerie"
import { createLiveCell, useLiveValue, type LiveCell } from "../../live"
import type { TrackCurve } from "../../number-drag"
import { setTextInputFocused, useTextInputFocusAhead } from "../../keybindings"
import { resolveTypedNumber, shownNumber } from "../../utils"
import type { ChangePhase } from "../../utils"

export interface NumberControlProps {
    label: string
    value: number
    /** Override displayed value (for driven/animated values like Time during playback) */
    displayValue?: number
    min?: number
    max?: number
    step?: number
    formatValue?: (v: number) => string
    /** Inverse of `formatValue` for parsing typed edits (e.g. "50" -> 0.5 when shown as %). Defaults to parseFloat. */
    parseValue?: (text: string) => number
    /** "absolute": the click position maps to the value; "relative": the drag
     *  delta changes it. Default absolute when min/max are set. */
    dragMode?: "absolute" | "relative"
    /** Inside a row with siblings: no margin, flex: 1. */
    inRow?: boolean
    /** Bar mode only. "sm" sits among a panel's fontSizeSm rows (the Timeline
     *  Inspector): label, value and editor at fontSizeSm, the label secondary.
     *  Default "md", the node-body size. */
    size?: "md" | "sm"
    /** Typed entry may exceed the slider bounds: true both ways, "above" past
     *  max, "below" under min. */
    allowUnbounded?: boolean | "above" | "below"
    /** Hard cap for MANUAL entry, above the slider `max`. */
    entryMax?: number
    /** Slider mode: how values spread along the track. */
    curve?: TrackCurve
    /** Driven: the aligned input port is wired. Drag and edit are inert; the
     *  display follows `displayValue`. */
    disabled?: boolean
    /** Checked before `disabled`, so it works on wired controls. */
    onAltClick?: () => void
    /** For parameter port alignment. */
    onLayout?: (e: LayoutEvent) => void
    /** The value Text (native playback bypass). */
    valueTestID?: string
    /** The draggable track. */
    trackTestID?: string
    /** Element rendered after the label (slider mode only): a linked pair's lock toggle. */
    trailing?: React.ReactNode
    /** Hover tooltip on the label (the param's name + meaning). */
    tooltip?: { title: string; description: string }
    /** "live" while dragging, "commit" on release/confirm. */
    onChange: (value: number, phase?: ChangePhase) => void
    /** The field is Mixed (a multi-selection whose values differ): a typed
     *  step ("+90", "*2", "Mixed+100") comes here for each member to take
     *  from its own value, in the field's units (utils/fieldMath). */
    onMixedStep?: (step: (current: number) => number | null) => void
}

export function NumberControl({
    label,
    value,
    displayValue,
    min,
    max,
    step,
    formatValue,
    parseValue,
    dragMode,
    inRow,
    size,
    allowUnbounded,
    entryMax,
    curve,
    disabled,
    onAltClick,
    onLayout,
    valueTestID,
    trackTestID,
    trailing,
    tooltip,
    onChange,
    onMixedStep,
}: NumberControlProps) {
    const hasRange = min !== undefined && max !== undefined
    const effectiveDragMode = dragMode ?? (hasRange ? "absolute" : "relative")
    const isSlider = effectiveDragMode === "absolute" && hasRange

    if (isSlider) {
        return (
            <NodeSliderRow
                label={label}
                value={value}
                min={min!}
                max={max!}
                step={step}
                displayValue={displayValue}
                formatValue={formatValue}
                parseValue={parseValue}
                allowUnbounded={allowUnbounded}
                entryMax={entryMax}
                curve={curve}
                inRow={inRow}
                disabled={disabled}
                onAltClick={onAltClick}
                onLayout={onLayout}
                valueTestID={valueTestID}
                trackTestID={trackTestID}
                trailing={trailing}
                tooltip={tooltip}
                onChange={onChange}
                onMixedStep={onMixedStep}
            />
        )
    }

    // Bar mode: a single-row filled bar with overlaid label and value.
    return (
        <NumberControlBar
            label={label}
            value={value}
            displayValue={displayValue}
            min={min}
            max={max}
            step={step}
            formatValue={formatValue}
            parseValue={parseValue}
            inRow={inRow}
            size={size}
            allowUnbounded={allowUnbounded}
            disabled={disabled}
            onAltClick={onAltClick}
            onLayout={onLayout}
            valueTestID={valueTestID}
            tooltip={tooltip}
            onChange={onChange}
            onMixedStep={onMixedStep}
        />
    )
}

interface NumberControlBarProps {
    label: string
    tooltip?: { title: string; description: string }
    value: number
    displayValue?: number
    min?: number
    max?: number
    step?: number
    formatValue?: (v: number) => string
    parseValue?: (text: string) => number
    inRow?: boolean
    size?: "md" | "sm"
    allowUnbounded?: boolean | "above" | "below"
    disabled?: boolean
    onAltClick?: () => void
    onLayout?: (e: LayoutEvent) => void
    valueTestID?: string
    onChange: (value: number, phase?: ChangePhase) => void
    onMixedStep?: (step: (current: number) => number | null) => void
}

function NumberControlBar({
    label,
    tooltip,
    value,
    displayValue,
    min,
    max,
    step,
    formatValue,
    parseValue,
    inRow,
    size,
    allowUnbounded,
    disabled,
    onAltClick,
    onLayout,
    valueTestID,
    onChange,
    onMixedStep,
}: NumberControlBarProps) {
    const colors = useColors()
    const typo = useTypography()
    const ng = useNodeGraph()
    const appOverlay = useAppOverlay()

    const [isEditing, setIsEditing] = useState(false)
    const [editValue, setEditValue] = useState("")
    const [isHovered, setIsHovered] = useState(false)
    // The drag's value. Live while the bar is pressed: each move writes the
    // value text and the fill natively and React renders nothing until the
    // drag ends (js/src/live/, #1321: a render per move was about 1,700
    // allocations).
    const dragCellRef = useRef<LiveCell<number | null> | null>(null)
    if (dragCellRef.current === null) dragCellRef.current = createLiveCell<number | null>(null)
    const dragCell = dragCellRef.current
    const fillRef = useRef<BoxElement | null>(null)
    const valueTextRef = useRef<TextElement | null>(null)
    // The TextInput's key: autoFocus is mount-time, so each edit needs a fresh
    // native element (reuse flashed for a frame on a second click).
    const [editSession, setEditSession] = useState(0)
    // Opened by a typed key (fieldKeys): the caret after it, not all selected.
    const [caretAtEnd, setCaretAtEnd] = useState(false)

    const isDraggingRef = useRef(false)
    const valueRef = useRef(value)
    valueRef.current = value
    const dragValueRef = useRef<number | null>(null)
    const trackRectRef = useRef<{ x: number; width: number }>({ x: 0, width: 0 })
    const dragStartXRef = useRef(0)
    const dragStartValueRef = useRef(0)
    const didDragRef = useRef(false)
    const committedRef = useRef(false)
    // What the edit opened with: committed unchanged, it parses as it always did.
    const openedTextRef = useRef("")
    // Set on every intentional close (commit, cancel, backdrop). Absorbs the
    // blur the unmounting TextInput fires, which would otherwise cancel the
    // NEXT session (the 1-frame flash).
    const skipNextBlurRef = useRef(false)

    const hasRange = min !== undefined && max !== undefined

    const clamp = (v: number): number => {
        const lo = min ?? -Infinity
        const hi = max ?? Infinity
        return Math.max(lo, Math.min(hi, v))
    }

    const snapToStep = (v: number, snapStep: number): number => {
        return Math.round(v / snapStep) * snapStep
    }

    const percentOf = (v: number): number => hasRange
        ? Math.max(0, Math.min(100, ((v - min!) / (max! - min!)) * 100))
        : 0
    const format = (v: number): string => {
        if (formatValue) return formatValue(v)
        const effectiveStep = step ?? 1
        if (effectiveStep >= 1) return Math.round(v).toString()
        if (effectiveStep >= 0.1) return v.toFixed(1)
        return v.toFixed(2)
    }
    // The latest props, for the writer that runs between renders.
    const latestRef = useRef({ value, displayValue, format, percentOf, hasRange })
    latestRef.current = { value, displayValue, format, percentOf, hasRange }
    const writeDrag = useCallback((held: number | null): boolean => {
        const text = valueTextRef.current
        if (!text) return false
        const p = latestRef.current
        const v = p.displayValue ?? held ?? p.value
        text.setText(p.format(v))
        if (p.hasRange) fillRef.current?.setWidthPercent(p.percentOf(v))
        return true
    }, [])
    const dragValue = useLiveValue(dragCell.subscribe, dragCell.get, writeDrag)
    // A bar unmounted mid-drag ends the drag's live mode with it.
    useEffect(() => () => { dragCell.set(null); dragCell.setLive(false) }, [dragCell])

    const effectiveValue = dragValue ?? value
    const fillPercent = percentOf(displayValue ?? effectiveValue)

    const getDisplayValue = (): string => format(displayValue ?? effectiveValue)

    const valueFromDragDelta = useCallback((dx: number, shiftKey: boolean): number => {
        let sensitivity = step ?? 1
        if (hasRange) {
            sensitivity = (max! - min!) / (trackRectRef.current.width || 200)
        }
        if (shiftKey) sensitivity *= 0.1
        let newValue = dragStartValueRef.current + dx * sensitivity
        newValue = snapToStep(newValue, step ?? 1)
        return clamp(newValue)
    }, [hasRange, min, max, step])

    const blurNumberInput = () => {
        const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => TextInputElement | undefined } }
        g.magerie?.findElementByTestId?.("number-control-edit")?.setFocused(false)
        setTextInputFocused(false)
    }

    const focusAhead = useTextInputFocusAhead()
    const startEditing = (typed?: string) => {
        committedRef.current = false
        openedTextRef.current = getDisplayValue()
        setEditValue(typed ?? openedTextRef.current)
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
        const shown = onMixedStep ? NaN : parseValue ? shownNumber(getDisplayValue()) : (displayValue ?? value)
        const typed = resolveTypedNumber(editValue, shown, parseValue, openedTextRef.current)
        if (typed && "step" in typed) onMixedStep?.(typed.step)
        else if (typed) {
            let finalValue = typed.value
            if (allowUnbounded === true) {
                // unbounded
            } else if (allowUnbounded === "above") {
                if (min !== undefined) finalValue = Math.max(min, finalValue)
            } else if (allowUnbounded === "below") {
                if (max !== undefined) finalValue = Math.min(max, finalValue)
            } else {
                finalValue = clamp(finalValue)
            }
            onChange(finalValue, "commit")
        }
        setIsEditing(false)
    }

    const cancelEdit = () => {
        // Absorb the unmount-blur from a prior intentional close, plus the
        // blur fired by user Escape/commit themselves (the second time
        // through this function for the same close).
        if (skipNextBlurRef.current) {
            skipNextBlurRef.current = false
            return
        }
        if (committedRef.current) return
        committedRef.current = true
        skipNextBlurRef.current = true
        setIsEditing(false)
        blurNumberInput()
    }

    // Tab, Enter and Escape, the field's place in Tab order, and the keys
    // held after Enter or Escape.
    const keys = useFieldKeys({
        isEditing,
        disabled,
        editorTestID: "number-control-edit",
        open: startEditing,
        commit: () => { commitEdit(); blurNumberInput() },
        // A key closes it whatever an earlier close left to absorb.
        cancel: () => { skipNextBlurRef.current = false; cancelEdit() },
    })

    // Click-outside: an EditBackdrop in the app overlay slot commits on
    // pointer-down anywhere but the field (a click there sets the caret, a drag
    // selects). TextInput's onBlur only fires when focus moves to
    // another focusable, so clicks on Views would never dismiss it.
    const commitEditRef = useRef(commitEdit)
    commitEditRef.current = commitEdit
    const ownsOverlayRef = useRef(false)
    useEffect(() => {
        if (!isEditing || !appOverlay) return
        ownsOverlayRef.current = true
        appOverlay.setOverlay(
            <EditBackdrop
                testID="number-control-edit-backdrop"
                fieldTestID="number-control-edit"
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

    const handleBarPointerDown = useCallback((e: PointerEvent) => {
        // Only the left button scrubs; a right press goes on to its node's menu.
        if (!isPrimaryPress(e)) return
        e.stopPropagation()
        if (e.altKey && onAltClick) { onAltClick(); return }
        if (disabled) return
        if (e.currentTarget?.getScreenRect) {
            const rect = e.currentTarget.getScreenRect()
            trackRectRef.current = { x: rect.x, width: rect.width }
        }
        dragStartXRef.current = e.x
        dragStartValueRef.current = value
        isDraggingRef.current = true
        didDragRef.current = false
        dragCell.setLive(true)
        e.currentTarget?.setPointerCapture?.()
    }, [value, disabled, onAltClick, dragCell])

    const handleBarPointerMove = useCallback((e: PointerEvent) => {
        if (!isDraggingRef.current) return
        e.stopPropagation()
        const dx = e.x - dragStartXRef.current
        if (Math.abs(dx) > 2) didDragRef.current = true
        if (!didDragRef.current) return
        const newValue = valueFromDragDelta(dx, e.shiftKey)
        dragValueRef.current = newValue
        dragCell.set(newValue)
        onChange(newValue, "live")
    }, [valueFromDragDelta, onChange, dragCell])

    const handleBarPointerUp = useCallback((e: PointerEvent) => {
        if (!isDraggingRef.current) return
        e.stopPropagation()
        isDraggingRef.current = false
        if (!didDragRef.current) {
            dragCell.setLive(false)
            keys.start()
        } else {
            const finalValue = dragValueRef.current ?? valueRef.current
            dragValueRef.current = null
            dragCell.set(null)
            dragCell.setLive(false)
            onChange(finalValue, "commit")
        }
    }, [onChange, keys, dragCell])

    // OS revoked capture mid-drag (alt-tab, modal): no pointer-up comes, so
    // commit the last value as FINAL. An open interim stream dangles a merge
    // gesture in useGraphHistory that a later action finalizes against a stale
    // graph, wiping redo (as NodeSliderRow).
    const handleBarLostCapture = useCallback(() => {
        if (!isDraggingRef.current) return
        isDraggingRef.current = false
        if (didDragRef.current) {
            const finalValue = dragValueRef.current ?? valueRef.current
            dragValueRef.current = null
            dragCell.set(null)
            dragCell.setLive(false)
            onChange(finalValue, "commit")
        } else {
            dragCell.setLive(false)
        }
    }, [onChange, dragCell])

    const bg = colors.nodeBackground
    const bgR = parseInt(bg.slice(1, 3), 16)
    const bgG = parseInt(bg.slice(3, 5), 16)
    const bgB = parseInt(bg.slice(5, 7), 16)
    const isLight = (bgR * 0.299 + bgG * 0.587 + bgB * 0.114) > 140
    // eslint-disable-next-line magerie/no-raw-hex-colors -- black legibility shadow behind the value text on dark node bodies
    const textShadow = isLight ? undefined : { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.7)" } as const
    const small = size === "sm"
    const fontSize = small ? typo.fontSizeSm : typo.fontSizeLg

    if (isEditing) {
        return (
            <View
                testID={keys.rootTestID}
                style={{
                    marginBottom: inRow ? 0 : 8,
                    flex: inRow ? 1 : undefined,
                }}
                onLayout={onLayout}
                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
            >
                <TextInput
                    key={editSession}
                    testID="number-control-edit"
                    value={editValue}
                    onChangeText={setEditValue}
                    onBlur={cancelEdit}
                    onKeyDown={keys.onEditKeyDown}
                    selection={{ start: caretAtEnd ? editValue.length : 0, end: editValue.length }}
                    style={{
                        height: 24,
                        backgroundColor: colors.background,
                        borderRadius: 4,
                        paddingHorizontal: 8,
                        color: colors.text,
                        fontSize: small ? typo.fontSizeSm : 13,
                    }}
                    autoFocus
                />
            </View>
        )
    }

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
            <View
                style={{
                    height: 24,
                    backgroundColor: isHovered ? colors.backgroundTertiary : colors.background,
                    borderRadius: 4,
                    // Holding the keys after Enter or Escape: a focus ring.
                    borderWidth: keys.held ? 1 : ng.controlBorderWidth || undefined,
                    borderColor: keys.held ? colors.accent : ng.controlBorderWidth ? ng.controlBorderColor : undefined,
                    overflow: "hidden",
                }}
                onPointerDown={handleBarPointerDown}
                onPointerMove={handleBarPointerMove}
                onPointerUp={handleBarPointerUp}
                onLostPointerCapture={handleBarLostCapture}
                onPointerEnter={() => setIsHovered(true)}
                onPointerLeave={() => setIsHovered(false)}
            >
                {hasRange && (
                    <View
                        nativeRef={fillRef}
                        style={{
                            position: "absolute",
                            left: 0,
                            top: 0,
                            bottom: 0,
                            width: `${fillPercent}%` as any,
                            backgroundColor: colors.accentFill,
                        }}
                    />
                )}

                <View
                    style={{
                        position: "absolute",
                        left: 0, right: 0, top: 0, bottom: 0,
                        flexDirection: "row",
                        alignItems: "center",
                        paddingHorizontal: 8,
                        justifyContent: "space-between",
                    }}
                >
                    <Tooltip title={tooltip?.title} description={tooltip?.description} disabled={!tooltip}
                             testID={valueTestID ? `${valueTestID}-tip` : undefined}>
                        <Text testID={valueTestID ? `${valueTestID}-label` : undefined} style={{ color: small ? colors.textSecondary : colors.text, fontSize, textBoxTrim: "cap", textShadow }}>
                            {label}
                        </Text>
                    </Tooltip>
                    <Text
                        nativeRef={valueTextRef}
                        testID={valueTestID}
                        style={{ color: colors.text, fontSize, fontWeight: "medium", textBoxTrim: "cap", textShadow }}
                    >
                        {getDisplayValue()}
                    </Text>
                </View>
            </View>
        </View>
    )
}
