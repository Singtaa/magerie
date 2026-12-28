import { useState, useCallback, useRef, useEffect } from "react"
import type { KeyboardEvent, PointerEvent, ScrollEvent, LayoutEvent } from "../../styles"
import type { Pos, Selection, UndoEntry, StyledTextEditAction } from "./types"
import { wordLeftInLines, wordRightInLines, wordRangeInLines, keymapPlatform, windowsCaretModifier, commandKeyHeld, pressTime, isDoublePress } from "../../utils"
import type { CaretCommand, CaretDelete, CaretMove, KeyChord, KeymapPlatform, PressTime } from "../../utils"

declare const magerie: {
    copyToClipboard(text: string): boolean
    getClipboardText(): string
}

const UNDO_CAP = 100
const BLINK_INTERVAL = 530
const DEFAULT_CHAR_WIDTH = 7.8

function comparePos(a: Pos, b: Pos): number {
    if (a.line !== b.line) return a.line - b.line
    return a.col - b.col
}

/** Lines with the text from `start` to `end` (ordered) removed. */
function removeRange(lines: string[], start: Pos, end: Pos): string[] {
    const before = lines[start.line].slice(0, start.col)
    const after = lines[end.line].slice(end.col)
    return [...lines.slice(0, start.line), before + after, ...lines.slice(end.line + 1)]
}

/** Includes the newline (start of the next line) unless last. */
function lineRangeAtPos(lines: string[], pos: Pos): Selection {
    const lineLen = (lines[pos.line] ?? "").length
    if (pos.line < lines.length - 1) {
        return { start: { line: pos.line, col: 0 }, end: { line: pos.line + 1, col: 0 } }
    }
    return { start: { line: pos.line, col: 0 }, end: { line: pos.line, col: lineLen } }
}

export function normalizeSelection(sel: Selection): Selection {
    const { start, end } = sel
    if (start.line < end.line || (start.line === end.line && start.col <= end.col)) {
        return { start, end }
    }
    return { start: end, end: start }
}

/** Null: not a caret key, or a chord left unhandled. */
export function textEditCaretCommand(e: KeyChord, platform: KeymapPlatform = keymapPlatform()): CaretCommand | null {
    const meta = e.metaKey || e.ctrlKey
    switch (e.key) {
    case "ArrowUp": return "up"
    case "ArrowDown": return "down"
    case "Home": return meta ? "docStart" : "lineStart"
    case "End": return meta ? "docEnd" : "lineEnd"
    }
    const mod = platform === "windows" ? windowsCaretModifier(e) : meta ? "line" : e.altKey ? "word" : "none"
    if (mod === null) return null
    switch (e.key) {
    case "ArrowLeft": return mod === "word" ? "wordLeft" : mod === "line" ? "lineStart" : "left"
    case "ArrowRight": return mod === "word" ? "wordRight" : mod === "line" ? "lineEnd" : "right"
    case "Backspace": return mod === "word" ? "deleteWordBackward" : mod === "line" ? "deleteToLineStart" : "deleteBackward"
    case "Delete": return mod === "word" ? "deleteWordForward" : mod === "line" ? "deleteToLineEnd" : "deleteForward"
    }
    return null
}

/** Null: no move (Left at the very start, Up on the first line, ...). */
function caretTarget(ls: string[], cur: Pos, command: CaretMove): Pos | null {
    const last = ls.length - 1
    switch (command) {
    case "left":
        if (cur.col > 0) return { line: cur.line, col: cur.col - 1 }
        return cur.line > 0 ? { line: cur.line - 1, col: ls[cur.line - 1].length } : null
    case "right":
        if (cur.col < ls[cur.line].length) return { line: cur.line, col: cur.col + 1 }
        return cur.line < last ? { line: cur.line + 1, col: 0 } : null
    case "up": return cur.line > 0 ? { line: cur.line - 1, col: Math.min(cur.col, ls[cur.line - 1].length) } : null
    case "down": return cur.line < last ? { line: cur.line + 1, col: Math.min(cur.col, ls[cur.line + 1].length) } : null
    case "wordLeft": return wordLeftInLines(ls, cur)
    case "wordRight": return wordRightInLines(ls, cur)
    case "lineStart": return { line: cur.line, col: 0 }
    case "lineEnd": return { line: cur.line, col: ls[cur.line].length }
    case "docStart": return { line: 0, col: 0 }
    case "docEnd": return { line: last, col: ls[last].length }
    }
}

/** What a delete removes at `cur`; null when nothing. */
function deleteRange(ls: string[], cur: Pos, command: CaretDelete): Selection | null {
    let start = cur
    let end = cur
    switch (command) {
    case "deleteBackward": start = caretTarget(ls, cur, "left") ?? cur; break
    case "deleteForward": end = caretTarget(ls, cur, "right") ?? cur; break
    case "deleteWordBackward": start = wordLeftInLines(ls, cur); break
    case "deleteWordForward": end = wordRightInLines(ls, cur); break
    case "deleteToLineStart": start = { line: cur.line, col: 0 }; break
    case "deleteToLineEnd": end = { line: cur.line, col: ls[cur.line].length }; break
    }
    return comparePos(start, end) < 0 ? { start, end } : null
}

const MEASURE_STRING = "MMMMMMMMMM"

export interface TextEditModelOptions {
    value: string
    onAction?: (action: StyledTextEditAction) => void
    editable?: boolean
    tabSize?: number
    gutterWidth: number
    defaultLineHeight: number
    getLineY?: (line: number) => number
    getLineHeight?: (line: number) => number
    getLineAtY?: (y: number) => number
    // x relative to the gutter.
    getColumnFromX?: (line: number, x: number) => number
}

export interface TextEditModel {
    lines: string[]
    cursor: Pos
    selection: Selection | null
    scrollY: number
    viewportHeight: number
    cursorVisible: boolean
    charWidth: number
    handleKeyDown: (e: KeyboardEvent) => void
    handlePointerDown: (e: PointerEvent) => void
    handlePointerMove: (e: PointerEvent) => void
    handlePointerUp: () => void
    handleScroll: (e: ScrollEvent) => void
    handleLayout: (e: LayoutEvent) => void
    handleMeasureLayout: (e: LayoutEvent) => void
}

export { MEASURE_STRING }

export function useTextEditModel(options: TextEditModelOptions): TextEditModel {
    const {
        value,
        onAction,
        editable = true,
        tabSize = 4,
        gutterWidth,
        defaultLineHeight,
        getLineY: getLineYOpt,
        getLineHeight: getLineHeightOpt,
        getLineAtY: getLineAtYOpt,
        getColumnFromX: getColumnFromXOpt,
    } = options

    const lines = value.split("\n")

    const [cursor, setCursorState] = useState<Pos>({ line: 0, col: 0 })
    const [selection, setSelectionState] = useState<Selection | null>(null)
    const [scrollY, setScrollYState] = useState(0)
    const [viewportHeight, setViewportHeight] = useState(0)
    const [charWidth, setCharWidth] = useState(DEFAULT_CHAR_WIDTH)

    const [cursorVisible, setCursorVisible] = useState(true)
    const blinkTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

    const linesRef = useRef(lines)
    linesRef.current = lines
    const cursorRef = useRef(cursor)
    cursorRef.current = cursor
    const selectionRef = useRef(selection)
    selectionRef.current = selection
    const scrollYRef = useRef(scrollY)
    scrollYRef.current = scrollY

    // One input dispatch is one React batch (#784): nothing renders between
    // two edits in it, so the refs move where the state is set (#807).
    const setCursor = useCallback((next: Pos) => {
        cursorRef.current = next
        setCursorState(next)
    }, [])
    const setSelection = useCallback((next: Selection | null) => {
        selectionRef.current = next
        setSelectionState(next)
    }, [])
    const setScrollY = useCallback((next: number | ((prev: number) => number)) => {
        const value = typeof next === "function" ? next(scrollYRef.current) : next
        scrollYRef.current = value
        setScrollYState(value)
    }, [])
    const viewportHeightRef = useRef(viewportHeight)
    viewportHeightRef.current = viewportHeight
    const charWidthRef = useRef(DEFAULT_CHAR_WIDTH)
    const onActionRef = useRef(onAction)
    onActionRef.current = onAction

    const getLineY = getLineYOpt ?? ((line: number) => line * defaultLineHeight)
    const getLineHeight = getLineHeightOpt ?? (() => defaultLineHeight)
    const getLineAtY = getLineAtYOpt ?? ((y: number) => Math.floor(y / defaultLineHeight))

    const getLineYRef = useRef(getLineY)
    getLineYRef.current = getLineY
    const getLineHeightRef = useRef(getLineHeight)
    getLineHeightRef.current = getLineHeight
    const getLineAtYRef = useRef(getLineAtY)
    getLineAtYRef.current = getLineAtY
    const getColumnFromXRef = useRef(getColumnFromXOpt)
    getColumnFromXRef.current = getColumnFromXOpt

    const undoStack = useRef<UndoEntry[]>([])
    const redoStack = useRef<UndoEntry[]>([])

    // Tells our own emits from external value changes.
    const lastEmittedRef = useRef(value)

    useEffect(() => {
        if (value !== lastEmittedRef.current) {
            // External change (e.g. tab switch): back to the start, since a clamped
            // old position could be valid yet meaningless.
            setCursor({ line: 0, col: 0 })
            setSelection(null)
            undoStack.current = []
            redoStack.current = []
        }
        lastEmittedRef.current = value
    }, [value, setCursor, setSelection])

    const resetBlink = useCallback(() => {
        setCursorVisible(true)
        if (blinkTimerRef.current) clearInterval(blinkTimerRef.current)
        blinkTimerRef.current = setInterval(() => {
            setCursorVisible(v => !v)
        }, BLINK_INTERVAL)
    }, [])

    useEffect(() => {
        resetBlink()
        return () => {
            if (blinkTimerRef.current) clearInterval(blinkTimerRef.current)
        }
    }, [resetBlink])

    const emitChange = useCallback((newLines: string[]) => {
        linesRef.current = newLines
        const text = newLines.join("\n")
        lastEmittedRef.current = text
        onActionRef.current?.({ type: "change", text })
    }, [])

    const emitCursorChange = useCallback((cur: Pos, sel: Selection | null) => {
        onActionRef.current?.({ type: "cursorChange", cursor: cur, selection: sel })
    }, [])

    const pushUndo = useCallback(() => {
        const entry: UndoEntry = {
            lines: [...linesRef.current],
            cursor: { ...cursorRef.current },
        }
        undoStack.current.push(entry)
        if (undoStack.current.length > UNDO_CAP) {
            undoStack.current.shift()
        }
        redoStack.current = []
    }, [])

    const getSelectedText = useCallback((): string => {
        const sel = selectionRef.current
        if (!sel) return ""
        const { start, end } = normalizeSelection(sel)
        const ls = linesRef.current
        if (start.line === end.line) {
            return ls[start.line].slice(start.col, end.col)
        }
        const parts: string[] = []
        parts.push(ls[start.line].slice(start.col))
        for (let i = start.line + 1; i < end.line; i++) {
            parts.push(ls[i])
        }
        parts.push(ls[end.line].slice(0, end.col))
        return parts.join("\n")
    }, [])

    const deleteSelection = useCallback((): { newLines: string[]; newCursor: Pos } | null => {
        const sel = selectionRef.current
        if (!sel) return null
        const { start, end } = normalizeSelection(sel)
        return { newLines: removeRange(linesRef.current, start, end), newCursor: { ...start } }
    }, [])

    const ensureCursorVisible = useCallback((cursorLine: number) => {
        const cursorY = getLineYRef.current(cursorLine)
        const lineH = getLineHeightRef.current(cursorLine)
        const vHeight = viewportHeightRef.current
        const sy = scrollYRef.current
        if (cursorY < sy) {
            setScrollY(cursorY)
        } else if (cursorY + lineH > sy + vHeight) {
            setScrollY(cursorY + lineH - vHeight)
        }
    }, [setScrollY])

    const undo = useCallback(() => {
        if (undoStack.current.length === 0) return
        redoStack.current.push({
            lines: [...linesRef.current],
            cursor: { ...cursorRef.current },
        })
        const prev = undoStack.current.pop()!
        emitChange([...prev.lines])
        setCursor({ ...prev.cursor })
        setSelection(null)
        resetBlink()
        ensureCursorVisible(prev.cursor.line)
    }, [emitChange, resetBlink, ensureCursorVisible, setCursor, setSelection])

    const redo = useCallback(() => {
        if (redoStack.current.length === 0) return
        undoStack.current.push({
            lines: [...linesRef.current],
            cursor: { ...cursorRef.current },
        })
        const entry = redoStack.current.pop()!
        emitChange([...entry.lines])
        setCursor({ ...entry.cursor })
        setSelection(null)
        resetBlink()
        ensureCursorVisible(entry.cursor.line)
    }, [emitChange, resetBlink, ensureCursorVisible, setCursor, setSelection])

    const handleKeyDown = useCallback((e: KeyboardEvent) => {
        const key = e.key
        const code = e.code
        // Platform command modifier: Cmd on macOS, Ctrl on Windows.
        const meta = commandKeyHeld(e)
        const shift = e.shiftKey
        const alt = e.altKey

        const ls = linesRef.current
        const cur = cursorRef.current
        const sel = selectionRef.current

        const extendOrStartSelection = (newPos: Pos) => {
            if (shift) {
                const anchor = sel ? sel.start : cur
                setSelection({ start: anchor, end: newPos })
            } else {
                setSelection(null)
            }
            setCursor(newPos)
            resetBlink()
            ensureCursorVisible(newPos.line)
            emitCursorChange(newPos, shift ? { start: sel ? sel.start : cur, end: newPos } : null)
        }

        if (key === "Escape") {
            e.stopPropagation?.()
            onActionRef.current?.({ type: "escape" })
            return
        }

        if (meta && key === "s") {
            e.stopPropagation?.()
            onActionRef.current?.({ type: "save" })
            return
        }

        if (!editable) {
            // Navigation and copy only.
            if (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown" ||
                key === "Home" || key === "End" || (meta && key === "a") || (meta && key === "c")) {
                // Fall through to handle below
            } else {
                return
            }
        }

        if (meta && !shift && key === "z") {
            e.stopPropagation?.()
            undo()
            return
        }

        if (meta && shift && key === "z") {
            e.stopPropagation?.()
            redo()
            return
        }

        if (meta && key === "a") {
            e.stopPropagation?.()
            const lastLine = ls.length - 1
            setSelection({
                start: { line: 0, col: 0 },
                end: { line: lastLine, col: ls[lastLine].length },
            })
            setCursor({ line: lastLine, col: ls[lastLine].length })
            return
        }

        if (meta && key === "c") {
            e.stopPropagation?.()
            const text = getSelectedText()
            if (text && typeof magerie !== "undefined") {
                magerie.copyToClipboard(text)
            }
            return
        }

        if (meta && key === "x") {
            e.stopPropagation?.()
            const text = getSelectedText()
            if (text && typeof magerie !== "undefined") {
                magerie.copyToClipboard(text)
                pushUndo()
                const result = deleteSelection()
                if (result) {
                    emitChange(result.newLines)
                    setCursor(result.newCursor)
                    setSelection(null)
                    resetBlink()
                    ensureCursorVisible(result.newCursor.line)
                }
            }
            return
        }

        if (meta && key === "v") {
            e.stopPropagation?.()
            if (typeof magerie === "undefined") return
            const clipboard = magerie.getClipboardText()
            if (!clipboard) return

            pushUndo()
            let newLines = [...ls]
            let newCur = { ...cur }

            if (sel) {
                const result = deleteSelection()
                if (result) {
                    newLines = result.newLines
                    newCur = result.newCursor
                }
            }

            const pasteLines = clipboard.split("\n")
            const before = newLines[newCur.line].slice(0, newCur.col)
            const after = newLines[newCur.line].slice(newCur.col)

            if (pasteLines.length === 1) {
                newLines[newCur.line] = before + pasteLines[0] + after
                newCur = { line: newCur.line, col: before.length + pasteLines[0].length }
            } else {
                const firstLine = before + pasteLines[0]
                const lastLine = pasteLines[pasteLines.length - 1] + after
                const middleLines = pasteLines.slice(1, -1)
                newLines = [
                    ...newLines.slice(0, newCur.line),
                    firstLine,
                    ...middleLines,
                    lastLine,
                    ...newLines.slice(newCur.line + 1),
                ]
                newCur = { line: newCur.line + pasteLines.length - 1, col: pasteLines[pasteLines.length - 1].length }
            }

            emitChange(newLines)
            setCursor(newCur)
            setSelection(null)
            resetBlink()
            ensureCursorVisible(newCur.line)
            return
        }

        const caret = textEditCaretCommand({
            key: key === "Backspace" || code === "Backspace" ? "Backspace"
                : key === "Delete" || code === "Delete" ? "Delete" : key,
            shiftKey: shift,
            ctrlKey: e.ctrlKey,
            altKey: alt,
            metaKey: e.metaKey,
        })

        const moveCaret = (command: CaretMove) => {
            if ((command === "left" || command === "right") && !shift && sel) {
                const norm = normalizeSelection(sel)
                const to = command === "left" ? norm.start : norm.end
                setCursor(to)
                setSelection(null)
                resetBlink()
                ensureCursorVisible(to.line)
                return
            }
            const target = caretTarget(ls, cur, command)
            if (target) extendOrStartSelection(target)
        }

        const deleteCaret = (command: CaretDelete) => {
            pushUndo()
            if (sel) {
                const result = deleteSelection()
                if (result) {
                    emitChange(result.newLines)
                    setCursor(result.newCursor)
                    setSelection(null)
                    resetBlink()
                    ensureCursorVisible(result.newCursor.line)
                }
                return
            }
            const range = deleteRange(ls, cur, command)
            if (!range) return
            emitChange(removeRange(ls, range.start, range.end))
            setCursor(range.start)
            resetBlink()
            ensureCursorVisible(range.start.line)
        }

        if (caret) {
            e.stopPropagation?.()
            switch (caret) {
            case "deleteBackward": case "deleteForward":
            case "deleteWordBackward": case "deleteWordForward":
            case "deleteToLineStart": case "deleteToLineEnd":
                deleteCaret(caret)
                break
            default:
                moveCaret(caret)
            }
            return
        }

        if (meta || alt) return

        if (key === "Enter") {
            e.stopPropagation?.()
            pushUndo()
            let newLines = [...ls]
            let newCur = { ...cur }

            if (sel) {
                const result = deleteSelection()
                if (result) {
                    newLines = result.newLines
                    newCur = result.newCursor
                }
            }

            const before = newLines[newCur.line].slice(0, newCur.col)
            const after = newLines[newCur.line].slice(newCur.col)
            newLines = [
                ...newLines.slice(0, newCur.line),
                before,
                after,
                ...newLines.slice(newCur.line + 1),
            ]
            newCur = { line: newCur.line + 1, col: 0 }

            emitChange(newLines)
            setCursor(newCur)
            setSelection(null)
            resetBlink()
            ensureCursorVisible(newCur.line)
            return
        }

        if (key === "Tab") {
            e.stopPropagation?.()
            pushUndo()
            let newLines = [...ls]
            let newCur = { ...cur }

            if (sel) {
                const result = deleteSelection()
                if (result) {
                    newLines = result.newLines
                    newCur = result.newCursor
                }
            }

            const spaces = " ".repeat(tabSize)
            newLines[newCur.line] = newLines[newCur.line].slice(0, newCur.col) + spaces + newLines[newCur.line].slice(newCur.col)
            newCur = { line: newCur.line, col: newCur.col + tabSize }

            emitChange(newLines)
            setCursor(newCur)
            setSelection(null)
            resetBlink()
            ensureCursorVisible(newCur.line)
            return
        }

        if (key.length === 1) {
            e.stopPropagation?.()
            pushUndo()
            let newLines = [...ls]
            let newCur = { ...cur }

            if (sel) {
                const result = deleteSelection()
                if (result) {
                    newLines = result.newLines
                    newCur = result.newCursor
                }
            }

            newLines[newCur.line] = newLines[newCur.line].slice(0, newCur.col) + key + newLines[newCur.line].slice(newCur.col)
            newCur = { line: newCur.line, col: newCur.col + 1 }

            emitChange(newLines)
            setCursor(newCur)
            setSelection(null)
            resetBlink()
            ensureCursorVisible(newCur.line)
        }
    }, [
        setCursor, setSelection, editable, tabSize, undo, redo, getSelectedText, deleteSelection, pushUndo,
        resetBlink, ensureCursorVisible, emitChange, emitCursorChange,
    ])

    const isDraggingRef = useRef(false)
    // Drag-extend anchor: "word" and "line" snap outward to whole words or
    // lines.
    type SelectionMode = "char" | "word" | "line"
    const anchorRef = useRef<{ mode: SelectionMode; start: Pos; end: Pos }>({ mode: "char", start: { line: 0, col: 0 }, end: { line: 0, col: 0 } })
    const lastClickRef = useRef<{ time: PressTime | null; line: number; col: number; count: number }>({ time: null, line: -1, col: -1, count: 0 })

    const posFromPointer = useCallback((e: PointerEvent): Pos => {
        const y = e.containerY ?? e.y
        const x = e.containerX ?? e.x
        const sy = scrollYRef.current
        const ls = linesRef.current
        const line = Math.max(0, Math.min(ls.length - 1, getLineAtYRef.current(y + sy)))
        const xInContent = x - gutterWidth
        const col = getColumnFromXRef.current
            ? Math.max(0, Math.min(ls[line].length, getColumnFromXRef.current(line, xInContent)))
            : Math.max(0, Math.min(ls[line].length, Math.round(xInContent / charWidthRef.current)))
        return { line, col }
    }, [gutterWidth])

    const handlePointerDown = useCallback((e: PointerEvent) => {
        const pos = posFromPointer(e)
        const shift = e.shiftKey
        const now = pressTime(e)
        const last = lastClickRef.current

        let count = 1
        if (!shift &&
            isDoublePress(last.time, now, 400) &&
            last.line === pos.line &&
            Math.abs(last.col - pos.col) <= 1) {
            count = last.count + 1
            if (count > 3) count = 1
        }
        lastClickRef.current = { time: now, line: pos.line, col: pos.col, count }

        // Cast: the engine's PointerEvent type lacks target.setPointerCapture.
        ;(e as any).target?.setPointerCapture?.()

        if (count === 3) {
            const range = lineRangeAtPos(linesRef.current, pos)
            anchorRef.current = { mode: "line", start: range.start, end: range.end }
            setSelection(range)
            setCursor(range.end)
            emitCursorChange(range.end, range)
        } else if (count === 2) {
            const range = wordRangeInLines(linesRef.current, pos)
            anchorRef.current = { mode: "word", start: range.start, end: range.end }
            setSelection(range)
            setCursor(range.end)
            emitCursorChange(range.end, range)
        } else if (shift && cursorRef.current) {
            anchorRef.current = { mode: "char", start: cursorRef.current, end: cursorRef.current }
            const sel = { start: cursorRef.current, end: pos }
            setSelection(sel)
            setCursor(pos)
            emitCursorChange(pos, sel)
        } else {
            anchorRef.current = { mode: "char", start: pos, end: pos }
            setSelection(null)
            setCursor(pos)
            emitCursorChange(pos, null)
        }
        isDraggingRef.current = true
        resetBlink()
        ensureCursorVisible(pos.line)
    }, [posFromPointer, resetBlink, ensureCursorVisible, emitCursorChange, setCursor, setSelection])

    const handlePointerMove = useCallback((e: PointerEvent) => {
        if (!isDraggingRef.current) return
        const pos = posFromPointer(e)
        const anchor = anchorRef.current
        if (anchor.mode === "char") {
            const sel = { start: anchor.start, end: pos }
            setSelection(sel)
            setCursor(pos)
            emitCursorChange(pos, sel)
        } else {
            const cur = anchor.mode === "word"
                ? wordRangeInLines(linesRef.current, pos)
                : lineRangeAtPos(linesRef.current, pos)
            let sel: Selection
            let nextCursor: Pos
            if (comparePos(cur.start, anchor.end) >= 0) {
                sel = { start: anchor.start, end: cur.end }
                nextCursor = cur.end
            } else if (comparePos(cur.end, anchor.start) <= 0) {
                sel = { start: anchor.end, end: cur.start }
                nextCursor = cur.start
            } else {
                sel = { start: anchor.start, end: anchor.end }
                nextCursor = anchor.end
            }
            setSelection(sel)
            setCursor(nextCursor)
            emitCursorChange(nextCursor, sel)
        }
        ensureCursorVisible(pos.line)
    }, [posFromPointer, ensureCursorVisible, emitCursorChange, setCursor, setSelection])

    const handlePointerUp = useCallback(() => {
        isDraggingRef.current = false
    }, [])

    const handleScroll = useCallback((e: ScrollEvent) => {
        setScrollY(prev => {
            const ls = linesRef.current
            const lastLine = ls.length - 1
            const totalHeight = getLineYRef.current(lastLine) + getLineHeightRef.current(lastLine)
            const maxScroll = Math.max(0, totalHeight - viewportHeightRef.current)
            return Math.max(0, Math.min(maxScroll, prev - e.deltaY))
        })
    }, [setScrollY])

    const handleLayout = useCallback((e: LayoutEvent) => {
        setViewportHeight(e.height)
    }, [])

    const handleMeasureLayout = useCallback((e: LayoutEvent) => {
        if (e.width > 0) {
            const measured = e.width / MEASURE_STRING.length
            charWidthRef.current = measured
            setCharWidth(measured)
        }
    }, [])

    return {
        lines,
        cursor,
        selection,
        scrollY,
        viewportHeight,
        cursorVisible,
        charWidth,
        handleKeyDown,
        handlePointerDown,
        handlePointerMove,
        handlePointerUp,
        handleScroll,
        handleLayout,
        handleMeasureLayout,
    }
}
