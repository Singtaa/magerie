import React, { useCallback, useEffect, useRef } from "react"
import type { TextInputElement, TextStyleRange } from "../magerie"
import { setTextInputFocused as notifyTextInputFocus } from "../keybindings"
import { commandKeyHeld } from "../utils"
import type { TextInputStyle } from "./types"

const getClipboard = () => {
    const g = globalThis as { magerie?: {
        copyToClipboard?: (text: string) => boolean
        getClipboardText?: () => string
    } }
    return g.magerie
}

export interface TextInputProps {
    value?: string
    defaultValue?: string
    placeholder?: string
    style?: TextInputStyle
    editable?: boolean
    autoFocus?: boolean
    secureTextEntry?: boolean
    multiline?: boolean
    /** With multiline: only Option+Enter (Alt+Enter on Windows) breaks the
     *  line, as in a spreadsheet cell; a plain Enter is left to onKeyDown. */
    newlineOnAltEnter?: boolean
    /** Multiline only. */
    showLineNumbers?: boolean
    /** Syntax highlighting. */
    styleRanges?: TextStyleRange[]
    selection?: { start: number; end: number }
    /** JS owns the editing model; native only draws and skips its own key
     *  handling. */
    rendererMode?: boolean
    onChangeText?: (text: string) => void
    /** Use `onChangeText` (same signature). `never`, not deleted: an unknown
     *  prop is reported only when nothing else on the element errs. */
    onChange?: never
    onKeyDown?: (event: { key: string; code: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; isComposing: boolean; preventDefault: () => void; stopPropagation: () => void }) => void
    onBlur?: () => void
    onFocus?: () => void
    /** Renderer mode (CodeEditor). */
    onPointerDown?: (event: { x: number; y: number; containerX?: number; containerY?: number }) => void
    onPointerMove?: (event: { x: number; y: number; containerX?: number; containerY?: number }) => void
    onPointerUp?: () => void
    testID?: string
}

/** Under a KeybindingsProvider, focus suppresses keyboard shortcuts while
 *  typing. */
export function TextInput({
    value,
    defaultValue,
    placeholder = "",
    style,
    editable = true,
    autoFocus,
    secureTextEntry,
    multiline,
    newlineOnAltEnter,
    showLineNumbers,
    styleRanges,
    selection,
    rendererMode,
    onChangeText,
    onKeyDown,
    onBlur: onBlurProp,
    onFocus: onFocusProp,
    onPointerDown: onPointerDownProp,
    onPointerMove: onPointerMoveProp,
    onPointerUp: onPointerUpProp,
    testID,
}: TextInputProps) {
    const hasInitialized = useRef(false)
    const selectionRef = useRef(selection)
    selectionRef.current = selection

    // For the unmount cleanup below.
    const isFocusedRef = useRef(false)
    const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    const handleFocus = useCallback(() => {
        isFocusedRef.current = true
        notifyTextInputFocus(true)
        onFocusProp?.()

        if (selectionRef.current && testID) {
            if (focusTimerRef.current !== null) clearTimeout(focusTimerRef.current)
            focusTimerRef.current = setTimeout(() => {
                focusTimerRef.current = null
                const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => TextInputElement | undefined } }
                const element = g.magerie?.findElementByTestId?.(testID) as TextInputElement | undefined
                if (element && selectionRef.current) {
                    element.setSelection(selectionRef.current.start, selectionRef.current.end)
                }
            }, 0)
        }
    }, [onFocusProp, testID])

    const handleBlur = useCallback(() => {
        isFocusedRef.current = false
        notifyTextInputFocus(false)
        onBlurProp?.()
    }, [onBlurProp])

    // Native unmount (App::ClearElementReferences) drops focus WITHOUT OnBlur
    // (Enter in the Omni menu closes it with the search box focused), so clear
    // the focused flag here or every board shortcut stays suppressed until the
    // next click. The focus timer goes too: another element can hold the
    // testID by the time it fires (EditableLabel's Text, #1047).
    // js/tests/text-input-focus-unmount.test.tsx.
    useEffect(() => {
        return () => {
            if (focusTimerRef.current !== null) clearTimeout(focusTimerRef.current)
            if (isFocusedRef.current) {
                isFocusedRef.current = false
                notifyTextInputFocus(false)
            }
        }
    }, [])

    // Read-only inputs never focus, so handleFocus never applies `selection`
    // and the tail never scrolls into view. setTimeout defers past layout so
    // SetSelection's EnsureCursorVisible has a rect on first mount.
    useEffect(() => {
        if (editable !== false || !selection || !testID) return
        const handle = setTimeout(() => {
            const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => TextInputElement | undefined } }
            const element = g.magerie?.findElementByTestId?.(testID) as TextInputElement | undefined
            element?.setSelection(selection.start, selection.end)
        }, 0)
        return () => clearTimeout(handle)
    }, [editable, selection?.start, selection?.end, value, testID])

    // containerX/Y stay correct inside zoomed or panned containers. Capture
    // keeps drag-select going past the bounds, and makes App::OnPointerEvent
    // mark each captured move dirty; without it the selection updates only at
    // display-link vs blink-timer rate.
    const handlePointerDown = useCallback((event: { x: number; y: number; containerX?: number; containerY?: number }) => {
        if (testID) {
            const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => TextInputElement | undefined } }
            const element = g.magerie?.findElementByTestId?.(testID) as TextInputElement | undefined
            if (element) {
                const cx = event.containerX ?? event.x
                const cy = event.containerY ?? event.y
                // Detects double and triple clicks.
                element.handleClick(cx, cy)
                element.handleDragStart(cx, cy)
                element.setPointerCapture?.()
            }
        }
    }, [testID])

    const handlePointerMove = useCallback((event: { x: number; y: number; containerX?: number; containerY?: number }) => {
        if (testID) {
            const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => TextInputElement | undefined } }
            const element = g.magerie?.findElementByTestId?.(testID) as TextInputElement | undefined
            if (element) {
                element.handleDragMove(event.containerX ?? event.x, event.containerY ?? event.y)
            }
        }
    }, [testID])

    const handlePointerUp = useCallback(() => {
        if (testID) {
            const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => TextInputElement | undefined } }
            const element = g.magerie?.findElementByTestId?.(testID) as TextInputElement | undefined
            if (element) {
                element.handleDragEnd()
                element.releasePointerCapture?.()
            }
        }
    }, [testID])

    const changeHandlerRef = useRef(onChangeText)
    changeHandlerRef.current = onChangeText

    // Cmd+C/V/X before the user's handler.
    const handleClipboardKeyDown = useCallback((e: { key: string; metaKey: boolean; ctrlKey: boolean; isComposing?: boolean; preventDefault: () => void; stopPropagation: () => void }) => {
        const isMeta = commandKeyHeld(e)
        if (isMeta && testID) {
            const mg = getClipboard()
            const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => TextInputElement | undefined } }
            const element = g.magerie?.findElementByTestId?.(testID) as TextInputElement | undefined
            if (element && mg) {
                if (e.key === "c") {
                    const selected = element.getSelectedText()
                    if (selected) mg.copyToClipboard?.(selected)
                } else if (e.key === "x") {
                    const selected = element.getSelectedText()
                    if (selected) {
                        mg.copyToClipboard?.(selected)
                        element.insertTextAtCursor("")  // deletes the selection
                        changeHandlerRef.current?.(element.getText())
                    }
                } else if (e.key === "v") {
                    const clipboard = mg.getClipboardText?.()
                    if (clipboard) {
                        element.insertTextAtCursor(clipboard)
                        changeHandlerRef.current?.(element.getText())
                    }
                }
            }
        }
        onKeyDown?.(e as Parameters<NonNullable<typeof onKeyDown>>[0])
    }, [testID, onKeyDown])

    // The autoFocus timer goes with the input: an input that unmounts before
    // it fires takes no focus, and leaves no timer behind (#897).
    const autoFocusTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    useEffect(() => {
        if (hasInitialized.current) return
        hasInitialized.current = true

        if (autoFocus && testID) {
            autoFocusTimer.current = setTimeout(() => {
                autoFocusTimer.current = null
                const g = globalThis as { magerie?: { setFocusByTestId?: (id: string) => boolean } }
                g.magerie?.setFocusByTestId?.(testID)
            }, 0)
        }
    }, [autoFocus, testID])
    useEffect(() => () => {
        if (autoFocusTimer.current !== null) clearTimeout(autoFocusTimer.current)
    }, [])

    // Renderer mode takes external pointer handlers (useEditorModel).
    const inputProps: Record<string, unknown> = {
        placeholder,
        focusable: editable,
        testID,
        onFocus: handleFocus,
        onBlur: handleBlur,
        onPointerDown: onPointerDownProp ?? handlePointerDown,
        onPointerMove: onPointerMoveProp ?? handlePointerMove,
        onPointerUp: onPointerUpProp ?? handlePointerUp,
    }

    if (secureTextEntry) inputProps.secureTextEntry = true
    if (multiline) inputProps.multiline = true
    if (newlineOnAltEnter) inputProps.newlineOnAltEnter = true
    if (showLineNumbers !== undefined) inputProps.showLineNumbers = showLineNumbers
    if (styleRanges !== undefined) inputProps.styleRanges = styleRanges
    if (rendererMode) inputProps.rendererMode = true

    if (onChangeText !== undefined) {
        inputProps.onChange = onChangeText
    }
    // Renderer mode: the JS model owns the clipboard.
    if (rendererMode && onKeyDown !== undefined) {
        inputProps.onKeyDown = onKeyDown
    } else if (testID) {
        inputProps.onKeyDown = handleClipboardKeyDown
    } else if (onKeyDown !== undefined) {
        inputProps.onKeyDown = onKeyDown
    }

    if (value !== undefined) {
        inputProps.value = value
    } else if (defaultValue !== undefined) {
        inputProps.value = defaultValue
    }

    if (style) {
        if (style.width !== undefined) inputProps.width = style.width
        if (style.height !== undefined) inputProps.height = style.height
        if (style.flex !== undefined) inputProps.flex = style.flex
        if (style.flexGrow !== undefined) inputProps.flexGrow = style.flexGrow
        if (style.flexShrink !== undefined) inputProps.flexShrink = style.flexShrink
        if (style.margin !== undefined) inputProps.margin = style.margin
        if (style.marginTop !== undefined) inputProps.marginTop = style.marginTop
        if (style.marginRight !== undefined) inputProps.marginRight = style.marginRight
        if (style.marginBottom !== undefined) inputProps.marginBottom = style.marginBottom
        if (style.marginLeft !== undefined) inputProps.marginLeft = style.marginLeft
        if (style.fontSize !== undefined) inputProps.fontSize = style.fontSize
        if (style.fontFamily !== undefined) inputProps.fontFamily = style.fontFamily
        if (style.fontWeight !== undefined) inputProps.fontWeight = style.fontWeight
        if (style.fontStyle !== undefined) inputProps.fontStyle = style.fontStyle
        if (style.letterSpacing !== undefined) inputProps.letterSpacing = style.letterSpacing
        if (style.lineHeight !== undefined) inputProps.lineHeight = style.lineHeight
        if (style.textAlign !== undefined) inputProps.textAlign = style.textAlign
        const textColor = style.color ?? style.textColor
        if (textColor !== undefined) inputProps.textColor = textColor
        if (style.placeholderColor !== undefined) inputProps.placeholderColor = style.placeholderColor
        if (style.cursorColor !== undefined) inputProps.cursorColor = style.cursorColor
        if (style.selectionColor !== undefined) inputProps.selectionColor = style.selectionColor
        if (style.backgroundColor !== undefined) inputProps.inputBackgroundColor = style.backgroundColor
        if (style.focusedBorderColor !== undefined) inputProps.focusedBorderColor = style.focusedBorderColor
        if (style.borderRadius !== undefined) inputProps.borderRadius = style.borderRadius
        if (style.paddingHorizontal !== undefined) inputProps.paddingHorizontal = style.paddingHorizontal
        if (style.paddingVertical !== undefined) inputProps.paddingVertical = style.paddingVertical
        if (style.minHeight !== undefined) inputProps.minHeight = style.minHeight
        if (style.maxHeight !== undefined) inputProps.maxHeight = style.maxHeight
    }

    return React.createElement("magerie-text-input", inputProps)
}

export default TextInput
