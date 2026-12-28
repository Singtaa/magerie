import React, { useState, useCallback, useRef, useEffect } from "react"
import { View, Text, TextInput, Pressable, BodyText } from "../../components"
import { Tooltip } from "../../tooltip"
import { useColors, useNodeGraph, useTypography, useOverlay } from "../../theme"
import type { PointerEvent } from "../../styles"
import type { TextInputElement } from "../../magerie"
import { setTextInputFocused } from "../../keybindings"
import type { ChangePhase } from "../../utils"

export interface TextControlProps {
    label: string
    value: string
    placeholder?: string
    /** For unique testIDs. */
    paramKey?: string
    /** Hide the label in the non-editing state */
    hideLabel?: boolean
    /** Always-visible text area. */
    multiline?: boolean
    /** Render as read-only display — no edit-on-click. Combine with `clearable`
     *  to give the user a way to wipe the value back to empty. */
    readOnly?: boolean
    /** An inline "×" commits "". */
    clearable?: boolean
    /** A click copies the value and flashes "Copied". */
    copyOnClick?: boolean
    /** Render a readOnly value as plain wrapping prose instead of a boxed row.
     *  The boxed row scrolls to the value's TAIL, which drops the opening
     *  words of a sentence - exactly the ones that say what happened. */
    plainMessage?: boolean
    /** Show the full value in a tooltip on hover, for rows whose content is
     *  routinely wider than the node. */
    valueTooltip?: boolean
    /** An upstream input drives the param: dimmed, showing `disabledHint`. */
    disabled?: boolean
    /** Hint shown in the disabled state (e.g. "Using connected input"). */
    disabledHint?: string
    /** "live" while typing (no undo), "commit" on blur. */
    onChange: (value: string, phase?: ChangePhase) => void
}

// Auto-grow ceiling for the multiline field: the input grows with content up
// to MULTILINE_MAX_LINES visual lines, then scrolls. Derived from live font
// metrics because the engine's real per-line stride is ascent + descent +
// leading — a hardcoded pixel cap clips mid-line and drifts per platform
// (Windows text runs taller; Mac has ~2.5px of leading per line at fs14).
const MULTILINE_FONT_SIZE = 14
const MULTILINE_MAX_LINES = 6
const MULTILINE_PAD_V = 6
/** The multiline field's height before its text grows it: explicit so
 *  calculateNodeMinSize can add it exactly. */
export const MULTILINE_MIN_HEIGHT = 44
let cachedMultilineMaxHeight: number | null = null
function multilineMaxHeight(): number {
    if (cachedMultilineMaxHeight === null) {
        const fm = magerie.getFontMetrics({ fontSize: MULTILINE_FONT_SIZE, osTextScale: false })
        if (!fm || fm.ascent <= 0) return 96 // engine not ready; don't cache
        const symPad = Math.max(fm.ascent - fm.capHeight, fm.descent)
        const stride = fm.ascent + fm.descent + fm.leading
        cachedMultilineMaxHeight = Math.ceil(
            MULTILINE_PAD_V * 2 + fm.capHeight + 2 * symPad + (MULTILINE_MAX_LINES - 1) * stride
        )
    }
    return cachedMultilineMaxHeight
}

export function TextControl({
    label,
    value,
    placeholder,
    paramKey,
    hideLabel,
    multiline,
    readOnly,
    plainMessage,
    valueTooltip,
    clearable,
    copyOnClick,
    disabled,
    disabledHint,
    onChange,
}: TextControlProps) {
    const colors = useColors()
    const typo = useTypography()
    const ng = useNodeGraph()
    const overlay = useOverlay()
    const [isEditing, setIsEditing] = useState(false)
    const [editValue, setEditValue] = useState(value)

    const editValueRef = useRef(value)
    const committedRef = useRef(false)
    const cancelRef = useRef(false)
    // Snapshot of value when multiline input gains focus, for Escape revert
    const focusValueRef = useRef(value)

    // Brief "Copied" toast after a copyOnClick press.
    const [showCopied, setShowCopied] = useState(false)
    const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    useEffect(() => () => {
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
    }, [])

    const handleStartEdit = useCallback(() => {
        if (copyOnClick && value.length > 0) {
            // Read-only/copyable rows route the body click into a copy.
            const mg = (globalThis as { magerie?: { copyToClipboard?: (s: string) => boolean } }).magerie
            const ok = mg?.copyToClipboard?.(value) ?? false
            if (ok) {
                setShowCopied(true)
                if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
                copiedTimerRef.current = setTimeout(() => setShowCopied(false), 1100)
            }
            return
        }
        if (readOnly) return
        committedRef.current = false
        cancelRef.current = false
        editValueRef.current = value
        setEditValue(value)
        setIsEditing(true)
    }, [value, readOnly, copyOnClick])

    const handleClear = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        onChange("", "commit")
    }, [onChange])

    const clearTestId = paramKey ? `text-control-clear-${paramKey}` : "text-control-clear"
    const copiedTestId = paramKey ? `text-control-copied-${paramKey}` : "text-control-copied"
    const bodyTestId = paramKey ? `text-control-body-${paramKey}` : "text-control-body"
    const displayTestId = paramKey ? `text-control-display-${paramKey}` : "text-control-display"

    const handleTextChange = useCallback((text: string) => {
        if (committedRef.current) return  // Ignore changes after commit
        editValueRef.current = text
        setEditValue(text)
        onChange(text, "live")
    }, [onChange])

    const multilineTestId = paramKey ? `text-control-${paramKey}` : "text-control-multiline"
    const editTestId = paramKey ? `text-control-edit-${paramKey}` : "text-control-edit"

    const blurInput = (testId: string) => {
        const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => TextInputElement | undefined } }
        g.magerie?.findElementByTestId?.(testId)?.setFocused(false)
        setTextInputFocused(false)
    }

    const handleEndEdit = useCallback(() => {
        if (committedRef.current) return  // Already committed via Enter
        committedRef.current = true
        if (!multiline) setIsEditing(false)
        if (!cancelRef.current) {
            onChange(editValueRef.current, "commit")
        }
    }, [onChange, multiline])

    const handleKeyDown = useCallback((e: { key: string }) => {
        if (multiline) {
            // Multiline: only Escape cancels, Enter inserts newline (handled natively)
            if (e.key === "Escape") {
                committedRef.current = true
                cancelRef.current = true
                // Revert interim changes back to the value when focus started
                onChange(focusValueRef.current, "commit")
                blurInput(multilineTestId)
            }
        } else {
            if (e.key === "Enter") {
                committedRef.current = true
                setIsEditing(false)
                onChange(editValueRef.current, "commit")
                blurInput(editTestId)
            } else if (e.key === "Escape") {
                committedRef.current = true
                cancelRef.current = true
                setIsEditing(false)
                blurInput(editTestId)
            }
        }
    }, [onChange, multiline, multilineTestId, editTestId])

    // Reset committed flag when multiline TextInput is re-focused
    const handleFocus = useCallback(() => {
        committedRef.current = false
        cancelRef.current = false
        focusValueRef.current = editValueRef.current
    }, [])

    // Plain message: a readOnly value rendered as wrapping prose. Deliberately
    // NOT the boxed row, whose non-editable TextInput pins the caret to the end
    // and scrolls to the value's tail - fine for a path, wrong for a sentence.
    // BodyText (not Text) because this wraps: cap-trim would clip the last
    // line's descenders.
    if (readOnly && plainMessage) {
        return (
            <View
                testID={bodyTestId}
                style={{ marginBottom: 8 }}
                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
            >
                <BodyText
                    testID={displayTestId}
                    style={{
                        fontSize: typo.fontSizeLg,
                        color: colors.textSecondary,
                        lineHeight: Math.round(typo.fontSizeLg * 1.45),
                    }}
                >
                    {value}
                </BodyText>
            </View>
        )
    }

    // Port-driven: a dimmed, non-editable row with the hint.
    if (disabled) {
        const disabledTestId = paramKey ? `text-control-disabled-${paramKey}` : "text-control-disabled"
        return (
            <View
                style={{ marginBottom: 8 }}
                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
            >
                {/* eslint-disable-next-line magerie/no-hand-built-pill -- a disabled text field's box, not a pill */}
                <View
                    testID={disabledTestId}
                    style={{
                        minHeight: multiline ? MULTILINE_MIN_HEIGHT : 26,
                        flexDirection: "row",
                        alignItems: "center",
                        backgroundColor: colors.background,
                        borderRadius: 4,
                        paddingHorizontal: 8,
                        paddingVertical: multiline ? 6 : 0,
                        opacity: 0.55,
                    }}
                >
                    <Text
                        testID={`${disabledTestId}-hint`}
                        style={{ color: colors.textMuted, fontSize: multiline ? 14 : typo.fontSizeLg }}
                    >
                        {disabledHint ?? "Driven by input"}
                    </Text>
                </View>
            </View>
        )
    }

    if (multiline) {
        return (
            <View
                style={{ marginBottom: 8 }}
                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
            >
                <TextInput
                    testID={multilineTestId}
                    value={value}
                    onChangeText={handleTextChange}
                    onFocus={handleFocus}
                    onBlur={handleEndEdit}
                    onKeyDown={handleKeyDown}
                    placeholder={placeholder}
                    multiline
                    style={{
                        minHeight: MULTILINE_MIN_HEIGHT,
                        maxHeight: multilineMaxHeight(),
                        backgroundColor: colors.background,
                        borderRadius: 4,
                        paddingHorizontal: 8,
                        paddingVertical: MULTILINE_PAD_V,
                        color: colors.text,
                        fontSize: MULTILINE_FONT_SIZE,
                    }}
                />
            </View>
        )
    }

    const displayValue = value || placeholder || "Not set"

    return (
        <View
            style={{
                marginBottom: 8,
                position: "relative",
            }}
        >
            {/* Floating "Copied" indicator — full-width positioning wrapper
                centers the pill horizontally over the row. The wrapper itself
                has no background; the inner pill auto-sizes around the text. */}
            {showCopied && (
                <View
                    style={{
                        position: "absolute",
                        top: -28,
                        left: 0,
                        right: 0,
                        alignItems: "center",
                        pointerEvents: "none",
                    }}
                >
                    {/* eslint-disable-next-line magerie/no-hand-built-pill -- the Copied toast, not a key pill */}
                    <View
                        testID={copiedTestId}
                        style={{
                            backgroundColor: overlay.tooltipBackground,
                            borderRadius: 4,
                            paddingHorizontal: 10,
                            paddingVertical: 5,
                            boxShadow: "0 2px 6px rgba(0,0,0,0.35)",
                        }}
                    >
                        <Text style={{ color: overlay.tooltipText, fontSize: typo.fontSizeBase, fontWeight: 600 }}>
                            Copied
                        </Text>
                    </View>
                </View>
            )}
            {/* Input */}
            {isEditing ? (
                <View onPointerDown={(e: PointerEvent) => e.stopPropagation()}>
                    <TextInput
                        testID={editTestId}
                        value={editValue}
                        onChangeText={handleTextChange}
                        onBlur={handleEndEdit}
                        onKeyDown={handleKeyDown}
                        selection={{ start: 0, end: editValue.length }}
                        placeholder={placeholder}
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
            ) : (
                <Tooltip
                    title={hideLabel ? undefined : label}
                    description={value}
                    // The row can only ever show one end of a long value, so
                    // hover is the only way to read the whole thing.
                    disabled={!valueTooltip || value.length === 0}
                    testID={paramKey ? `text-control-tip-${paramKey}` : undefined}
                >
                <Pressable
                    testID={bodyTestId}
                    onPress={handleStartEdit}
                    onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                    style={({ hovered }) => {
                        const isInteractive = !readOnly || (copyOnClick && value.length > 0)
                        return {
                            height: 26,
                            flexDirection: "row",
                            alignItems: "center",
                            backgroundColor: isInteractive && hovered ? colors.backgroundTertiary : colors.background,
                            borderRadius: 4,
                            borderWidth: ng.controlBorderWidth || undefined,
                            borderColor: ng.controlBorderWidth ? ng.controlBorderColor : undefined,
                            paddingLeft: 8,
                            paddingRight: clearable ? 4 : 8,
                            // Without overflow:hidden the row expands to its
                            // intrinsic content width and a path containing
                            // spaces wraps onto a second line. Clipping here
                            // lets the Text inside ellipsize to the row width.
                            overflow: "hidden",
                        }
                    }}
                >
                    {!hideLabel && (
                        <Text
                            style={{
                                color: colors.textSecondary,
                                fontSize: typo.fontSizeLg,
                                marginRight: 10,
                            }}
                        >
                            {label}
                        </Text>
                    )}
                    {/* Use a non-editable TextInput for the readonly display
                        (matches the chat-input pattern). Native single-line
                        TextInput clips overflowing text without ellipsis and
                        scrolls horizontally to keep the caret visible —
                        positioning the caret at the end shows the tail of
                        long paths with the left side cleanly clipped.
                        pointerEvents:"none" on the wrapper lets clicks
                        bubble to the parent Pressable so copyOnClick still
                        fires when the user clicks the row. The testID lives
                        on the TextInput itself so TextInput's useEffect can
                        look it up via findElementByTestId and call
                        setSelection imperatively (editable:false skips the
                        focus path that would normally trigger that). */}
                    <View style={{ flex: 1, minWidth: 0, pointerEvents: "none" }}>
                        <TextInput
                            testID={displayTestId}
                            value={displayValue}
                            editable={false}
                            selection={value.length > 0 ? { start: value.length, end: value.length } : undefined}
                            style={{
                                flex: 1,
                                fontSize: typo.fontSizeLg,
                                color: value ? colors.text : colors.textMuted,
                                backgroundColor: "transparent",
                                focusedBorderColor: "transparent",
                                paddingHorizontal: 0,
                                paddingVertical: 0,
                            }}
                        />
                    </View>
                    {clearable && value.length > 0 && (
                        <Pressable
                            testID={clearTestId}
                            onPress={() => onChange("", "commit")}
                            onPointerDown={handleClear}
                            style={({ hovered }) => ({
                                width: 18,
                                height: 18,
                                marginLeft: 6,
                                borderRadius: 9,
                                alignItems: "center",
                                justifyContent: "center",
                                backgroundColor: hovered ? colors.surfaceHover : "transparent",
                            })}
                        >
                            <Text
                                style={{
                                    color: colors.textSecondary,
                                    fontSize: typo.fontSizeBase,
                                    fontWeight: 600,
                                    // Full-glyph metrics centre a lone symbol; cap-trim sits the "×" low.
                                    textBoxTrim: "none",
                                    // The ink still lands ~1px low on CoreText (math axis vs box
                                    // centre); symmetric glyph, so one nudge fits all engines. Pinned by
                                    // the readPixel ink-centering test.
                                    transform: [{ translateY: -1 }],
                                }}
                            >
                                ×
                            </Text>
                        </Pressable>
                    )}
                </Pressable>
                </Tooltip>
            )}
        </View>
    )
}
