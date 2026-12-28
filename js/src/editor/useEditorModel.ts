// useEditorModel — React hook wrapping EditorModel.
//
// Syncs the JS editing model with the native TextInputElement renderer.
// Handles keyboard events, pointer hit-testing, clipboard, and external
// value changes.

import { useCallback, useEffect, useRef, useState } from "react"
import { EditorModel } from "./EditorModel"
import { handleEditorKeyDown } from "./EditorKeyHandler"
import type { CursorContext, UseEditorModelOptions, UseEditorModelReturn } from "./types"
import { pressTime, isDoublePress, commandKeyHeld } from "../utils"
import type { PressTime } from "../utils"

// Native element access

interface NativeTextInput {
    setText(text: string): void
    setCursorPosition(pos: number): void
    setSelection(start: number, end: number): void
    setRendererMode(mode: boolean): void
    hitTestPosition(x: number, y: number): number
    getSelectedText(): string
    getText(): string
    setPointerCapture?(): void
    releasePointerCapture?(): void
}

function findNativeElement(testID: string): NativeTextInput | undefined {
    const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => NativeTextInput | undefined } }
    return g.magerie?.findElementByTestId?.(testID) as NativeTextInput | undefined
}

// Clipboard

function getClipboard() {
    const g = globalThis as { magerie?: {
        copyToClipboard?: (text: string) => boolean
        getClipboardText?: () => string
    } }
    return g.magerie
}

// Hook options & return type

// Double-click timing

const DOUBLE_CLICK_MS = 400
const DOUBLE_CLICK_DIST = 3 // character distance for same-position detection

// Hook implementation

export function useEditorModel(options: UseEditorModelOptions): UseEditorModelReturn {
    const { value, onChangeText, testID, editable = true, tabSize = 4, onBlur } = options

    // Model (stable across renders)

    const modelRef = useRef<EditorModel | null>(null)
    if (!modelRef.current) {
        modelRef.current = new EditorModel(value)
    }
    const model = modelRef.current

    // Track whether the last text change came from us

    const selfTriggeredRef = useRef(false)
    // True while the model takes in a value from outside. That change is the
    // host's own, not an edit, so it is not handed back through onChangeText:
    // the echo made a Code node re-commit the same text 500 ms after every
    // Fix (sl-editor-assist, code-editor tests).
    const syncingExternalRef = useRef(false)

    // Wire model onChange to call onChangeText
    const onChangeTextRef = useRef(onChangeText)
    onChangeTextRef.current = onChangeText
    useEffect(() => {
        model.onChange = (text: string) => {
            if (syncingExternalRef.current) return
            selfTriggeredRef.current = true
            onChangeTextRef.current(text)
        }
        return () => { model.onChange = null }
    }, [model])

    // Sync external value changes into model

    useEffect(() => {
        if (selfTriggeredRef.current) {
            selfTriggeredRef.current = false
            return
        }
        // External value change (e.g., undo at graph level, loaded document)
        if (value !== model.getText()) {
            syncingExternalRef.current = true
            try {
                model.setText(value, true)
            } finally {
                syncingExternalRef.current = false
            }
            pushToNative()
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [value])

    // Enable renderer mode on the native element

    useEffect(() => {
        const el = findNativeElement(testID)
        if (el) el.setRendererMode(true)
        return () => {
            const el2 = findNativeElement(testID)
            if (el2) el2.setRendererMode(false)
        }
    }, [testID])

    // Push model state to native (imperative, bypasses React)

    const pushToNative = useCallback(() => {
        const el = findNativeElement(testID)
        if (!el) return
        el.setText(model.getText())
        el.setCursorPosition(model.getCursor())
        const sel = model.getSelection()
        if (sel) {
            el.setSelection(sel.start, sel.end)
        } else {
            el.setSelection(model.getCursor(), model.getCursor())
        }
    }, [testID, model])

    // Cursor context (for autocomplete)

    const [cursorContext, setCursorContext] = useState<CursorContext>(model.getCursorContext())

    const updateCursorContext = useCallback(() => {
        setCursorContext(model.getCursorContext())
    }, [model])

    // Keyboard handler

    const handleKeyDown = useCallback((event: {
        key: string; code: string
        shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean
        preventDefault: () => void; stopPropagation: () => void
    }) => {
        const cmd = commandKeyHeld(event)

        // Clipboard: copy works regardless of editable.
        // Cmd+C with NO selection → whole-line copy (line text + trailing \n).
        // VSCode/Sublime convention: a trailing \n marks the clipboard as
        // "linewise", which Cmd+V detects and pastes as a duplicated line.
        if (cmd && event.key === "c") {
            const mg = getClipboard()
            const selected = model.getSelectedText()
            if (selected) {
                mg?.copyToClipboard?.(selected)
            } else {
                const cursor = model.getCursor()
                const { line } = model.offsetToLineCol(cursor)
                const lineText = model.getLine(line)
                mg?.copyToClipboard?.(lineText + "\n")
            }
            event.preventDefault()
            event.stopPropagation()
            return
        }

        // Cut and paste require editable
        if (cmd && editable) {
            const mg = getClipboard()
            if (event.key === "x") {
                const selected = model.getSelectedText()
                if (selected) {
                    mg?.copyToClipboard?.(selected)
                    model.deleteBackward() // removes selection
                    pushToNative()
                    updateCursorContext()
                } else {
                    // No selection: cut the whole line (mirror of whole-line copy).
                    const cursor = model.getCursor()
                    const { line } = model.offsetToLineCol(cursor)
                    const lineText = model.getLine(line)
                    mg?.copyToClipboard?.(lineText + "\n")
                    model.deleteLine()
                    pushToNative()
                    updateCursorContext()
                }
                event.preventDefault()
                event.stopPropagation()
                return
            }
            if (event.key === "v") {
                const clipboard = mg?.getClipboardText?.()
                if (clipboard) {
                    const hasSelection = model.getSelectedText().length > 0
                    if (!hasSelection && clipboard.endsWith("\n")) {
                        // Linewise paste: insert below the current line, leave
                        // caret at the end of the newly-inserted line.
                        const lineText = clipboard.slice(0, -1)
                        model.moveCursor("lineEnd", false)
                        model.insert("\n" + lineText)
                    } else {
                        model.insert(clipboard)
                    }
                    pushToNative()
                    updateCursorContext()
                }
                event.preventDefault()
                event.stopPropagation()
                return
            }
        }

        // Delegate to key handler
        const result = handleEditorKeyDown(model, event, { editable, tabSize })
        if (result.handled) {
            pushToNative()
            updateCursorContext()
        }
    }, [model, editable, tabSize, pushToNative, updateCursorContext])

    // Pointer handlers

    const lastClickRef = useRef<{ time: PressTime | null; pos: number }>({ time: null, pos: 0 })
    const clickCountRef = useRef(0)
    const isDraggingRef = useRef(false)
    // Anchor range for drag-extend. mode "char" extends by characters; "word" snaps
    // outward to whole-word boundaries; "line" snaps outward to whole-line boundaries.
    type SelectionMode = "char" | "word" | "line"
    const selectionAnchorRef = useRef<{ mode: SelectionMode; start: number; end: number }>({ mode: "char", start: 0, end: 0 })

    const handlePointerDown = useCallback((event: { x: number; y: number; containerX?: number; containerY?: number; timestamp?: number }) => {
        const el = findNativeElement(testID)
        if (!el) return

        const cx = event.containerX ?? event.x
        const cy = event.containerY ?? event.y
        const pos = el.hitTestPosition(cx, cy)

        // Double/triple click detection, by the events' own times (#733)
        const now = pressTime(event)
        const last = lastClickRef.current
        if (isDoublePress(last.time, now, DOUBLE_CLICK_MS) && Math.abs(pos - last.pos) <= DOUBLE_CLICK_DIST) {
            clickCountRef.current++
            if (clickCountRef.current > 3) clickCountRef.current = 1
        } else {
            clickCountRef.current = 1
        }
        lastClickRef.current = { time: now, pos }

        if (clickCountRef.current >= 3) {
            // Triple click: select current line, drag will extend by lines
            const r = model.getLineRangeAt(pos)
            model.setSelection(r.start, r.end)
            selectionAnchorRef.current = { mode: "line", start: r.start, end: r.end }
        } else if (clickCountRef.current === 2) {
            // Double click: select word, drag will extend by words
            const r = model.getWordRangeAt(pos)
            model.setSelection(r.start, r.end)
            selectionAnchorRef.current = { mode: "word", start: r.start, end: r.end }
        } else {
            // Single click: position cursor, drag will extend by characters
            model.setCursor(pos)
            selectionAnchorRef.current = { mode: "char", start: pos, end: pos }
        }

        isDraggingRef.current = true

        // Capture pointer to receive events even when cursor leaves element bounds
        el.setPointerCapture?.()

        pushToNative()
        updateCursorContext()
    }, [testID, model, pushToNative, updateCursorContext])

    const handlePointerMove = useCallback((event: { x: number; y: number; containerX?: number; containerY?: number }) => {
        if (!isDraggingRef.current) return
        const el = findNativeElement(testID)
        if (!el) return

        const cx = event.containerX ?? event.x
        const cy = event.containerY ?? event.y
        const pos = el.hitTestPosition(cx, cy)

        const anchor = selectionAnchorRef.current
        if (anchor.mode === "char") {
            model.setSelection(anchor.start, pos)
        } else {
            const cur = anchor.mode === "word" ? model.getWordRangeAt(pos) : model.getLineRangeAt(pos)
            if (cur.start >= anchor.end) {
                // Pointer is at or past the right edge of the anchor range — extend forward
                model.setSelection(anchor.start, cur.end)
            } else if (cur.end <= anchor.start) {
                // Pointer is at or past the left edge of the anchor range — extend backward
                model.setSelection(anchor.end, cur.start)
            } else {
                // Pointer is inside the anchor range — keep anchor selected
                model.setSelection(anchor.start, anchor.end)
            }
        }
        pushToNative()
    }, [testID, model, pushToNative])

    const handlePointerUp = useCallback(() => {
        if (!isDraggingRef.current) return
        isDraggingRef.current = false

        // Release pointer capture
        const el = findNativeElement(testID)
        el?.releasePointerCapture?.()
    }, [testID])

    // Focus / Blur

    const handleFocus = useCallback(() => {
        // Push current model state to ensure native matches
        pushToNative()
    }, [pushToNative])

    const onBlurRef = useRef(onBlur)
    onBlurRef.current = onBlur
    const handleBlur = useCallback(() => {
        onBlurRef.current?.()
    }, [])

    return {
        model,
        cursorContext,
        handleKeyDown,
        handlePointerDown,
        handlePointerMove,
        handlePointerUp,
        handleBlur,
        handleFocus,
    }
}
