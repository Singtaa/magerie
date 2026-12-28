// Editor module shape file — types for the JS-driven code editor model.
//
// The editor model owns the text buffer, cursor, selection, and undo/redo
// in JavaScript. The native TextInputElement acts as a renderer: it receives
// text + styleRanges + cursor + selection and draws them, reporting pointer
// hit-test results back to JS.

import type { CaretCommand } from "../utils"
import type { EditorModel } from "./EditorModel"

// Cursor & Selection

/** Line/column position (0-based). Derived from byte offset + line index. */
export interface LineCol {
    line: number
    col: number
}

/** Selection as byte-offset range. start may be > end for backward selection. */
export interface Selection {
    start: number
    end: number
}

// Cursor Context (foundation for autocomplete)

/** Rich context around the cursor — everything an autocomplete provider needs. */
export interface CursorContext {
    /** Byte offset in the buffer */
    offset: number
    /** 0-based line number */
    line: number
    /** 0-based column (character offset from line start) */
    col: number
    /** Full text of the current line */
    lineText: string
    /** The word (identifier fragment) immediately before/at the cursor */
    wordAtCursor: string
    /** Byte offset where wordAtCursor starts */
    wordStart: number
}

// Undo / Redo

export interface UndoEntry {
    text: string
    cursor: number
    selectionStart: number
    selectionEnd: number
}

// Editor model interface

export interface IEditorModel {
    // State access
    getText(): string
    getCursor(): number
    getSelection(): Selection | null
    getLineCount(): number
    getLine(lineIndex: number): string

    // Cursor context (for autocomplete)
    getCursorContext(): CursorContext

    // Editing operations
    insert(text: string): void
    deleteBackward(): void
    deleteForward(): void
    deleteWordBackward(): void
    deleteWordForward(): void
    deleteToLineStart(): void
    deleteLine(): void
    newLine(): void
    tab(tabSize: number): void
    outdent(tabSize: number): void

    // Cursor movement
    moveCursor(
        direction: "left" | "right" | "up" | "down"
            | "wordLeft" | "wordRight"
            | "lineStart" | "lineEnd"
            | "docStart" | "docEnd",
        extend: boolean,
    ): void

    // Selection
    selectAll(): void
    selectWordAt(offset: number): void
    getSelectedText(): string
    /** Word-boundary range at offset (used for double-click and word-drag). */
    getWordRangeAt(offset: number): { start: number; end: number }
    /** Line-boundary range at offset, including trailing newline (used for triple-click and line-drag). */
    getLineRangeAt(offset: number): { start: number; end: number }

    // Undo/redo
    undo(): void
    redo(): void
    pushUndoCheckpoint(): void

    // Direct state (for pointer events, external value sync)
    setCursor(offset: number): void
    setSelection(start: number, end: number): void
    /** Replace buffer content. If `preserveCursor` is true, cursor is clamped but not reset. */
    setText(text: string, preserveCursor?: boolean): void

    // Position conversion
    offsetToLineCol(offset: number): LineCol
    lineColToOffset(line: number, col: number): number

    // Change tracking
    getVersion(): number
}

/** Spans to underline, in UTF-16 offsets into `text`. */
export interface CodeEditorMarks {
    text: string
    ranges: Array<{ start: number; end: number; color: string }>
}

export type EditorCaretCommand = Exclude<CaretCommand, "deleteToLineEnd">

export interface UseEditorModelOptions {
    /** Controlled text value */
    value: string
    /** Called when text content changes */
    onChangeText: (text: string) => void
    /** testID of the native TextInput element */
    testID: string
    /** Whether text editing is allowed (default true) */
    editable?: boolean
    /** Spaces per tab (default 4) */
    tabSize?: number
    /** Called on blur */
    onBlur?: () => void
}

export interface UseEditorModelReturn {
    /** The underlying model (for advanced queries like getCursorContext) */
    model: EditorModel
    /** Current cursor context (for autocomplete) */
    cursorContext: CursorContext
    /** Handler for onKeyDown on the native element wrapper */
    handleKeyDown: (event: {
        key: string; code: string
        shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean
        preventDefault: () => void; stopPropagation: () => void
    }) => void
    /** Handler for onPointerDown on the native element wrapper */
    handlePointerDown: (event: { x: number; y: number; containerX?: number; containerY?: number }) => void
    /** Handler for onPointerMove on the native element wrapper */
    handlePointerMove: (event: { x: number; y: number; containerX?: number; containerY?: number }) => void
    /** Handler for onPointerUp */
    handlePointerUp: () => void
    /** Handler for onBlur */
    handleBlur: () => void
    /** Handler for onFocus */
    handleFocus: () => void
}
