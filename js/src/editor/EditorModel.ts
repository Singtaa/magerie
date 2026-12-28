// EditorModel — pure text editing engine.
//
// Owns: buffer, cursor, selection, undo/redo, line index.
// No React dependency. Designed to be wrapped by a React hook.
//
// Positions are character offsets into the flat string buffer.
// For ASCII text (GLSL, JS, etc.) these equal UTF-8 byte offsets,
// which is what the native TextInputElement uses.

import type { Selection, UndoEntry, CursorContext, LineCol, IEditorModel } from "./types"
import { wordLeft, wordRight, wordRangeAt, wordStartBefore } from "../utils"
import { boardNow } from "../determinism"

// EditorModel

const UNDO_CAP = 200
const UNDO_GROUP_MS = 500

export class EditorModel implements IEditorModel {
    private _text: string
    private _cursor: number = 0
    private _selStart: number = 0
    private _selEnd: number = 0

    // Line index: lineStarts[i] = character offset of line i's first char.
    // Lazily rebuilt when text changes.
    private _lineStarts: number[] = [0]
    private _lineStartsDirty = true

    // Undo / redo
    private _undoStack: UndoEntry[] = []
    private _redoStack: UndoEntry[] = []
    private _lastEditTime = 0
    private _lastEditWasSingleChar = false
    private _lastEditWasDelete = false

    // Sticky goal column for vertical cursor movement.
    // -1 means "not set" — will be set on the first up/down move
    // and reset on any horizontal move or text edit.
    private _goalColumn: number = -1

    // Monotonically increasing version counter — bumped on every state change.
    private _version = 0

    // Callback invoked when text content changes (not cursor-only changes).
    onChange: ((text: string) => void) | null = null

    constructor(initialText: string = "") {
        this._text = initialText
        this._lineStartsDirty = true
    }

    // State access

    getText(): string { return this._text }
    getCursor(): number { return this._cursor }

    getSelection(): Selection | null {
        if (this._selStart === this._selEnd) return null
        return { start: this._selStart, end: this._selEnd }
    }

    getVersion(): number { return this._version }

    // Line index

    private rebuildLineStarts(): void {
        if (!this._lineStartsDirty) return
        const starts = [0]
        for (let i = 0; i < this._text.length; i++) {
            if (this._text[i] === "\n") starts.push(i + 1)
        }
        this._lineStarts = starts
        this._lineStartsDirty = false
    }

    getLineCount(): number {
        this.rebuildLineStarts()
        return this._lineStarts.length
    }

    getLine(lineIndex: number): string {
        this.rebuildLineStarts()
        const starts = this._lineStarts
        if (lineIndex < 0 || lineIndex >= starts.length) return ""
        const start = starts[lineIndex]
        const end = lineIndex + 1 < starts.length
            ? starts[lineIndex + 1] - 1  // exclude the \n
            : this._text.length
        return this._text.substring(start, end)
    }

    offsetToLineCol(offset: number): LineCol {
        this.rebuildLineStarts()
        const clamped = Math.max(0, Math.min(offset, this._text.length))
        const starts = this._lineStarts
        // Binary search for the line
        let lo = 0, hi = starts.length - 1
        while (lo < hi) {
            const mid = (lo + hi + 1) >>> 1
            if (starts[mid] <= clamped) lo = mid
            else hi = mid - 1
        }
        return { line: lo, col: clamped - starts[lo] }
    }

    lineColToOffset(line: number, col: number): number {
        this.rebuildLineStarts()
        const starts = this._lineStarts
        const clampedLine = Math.max(0, Math.min(line, starts.length - 1))
        const lineStart = starts[clampedLine]
        const lineLen = clampedLine + 1 < starts.length
            ? starts[clampedLine + 1] - 1 - lineStart
            : this._text.length - lineStart
        return lineStart + Math.max(0, Math.min(col, lineLen))
    }

    // Cursor context (for autocomplete)

    getCursorContext(): CursorContext {
        const { line, col } = this.offsetToLineCol(this._cursor)
        const lineText = this.getLine(line)
        const wordStart = wordStartBefore(lineText, col)
        const word = lineText.substring(wordStart, col)
        this.rebuildLineStarts()
        return {
            offset: this._cursor,
            line,
            col,
            lineText,
            wordAtCursor: word,
            wordStart: this._lineStarts[line] + wordStart,
        }
    }

    // Internal state mutation

    private bump(): void { this._version++ }

    private hasSelection(): boolean { return this._selStart !== this._selEnd }

    private clearSelection(): void {
        this._selStart = this._selEnd = this._cursor
    }

    private orderedSel(): { start: number; end: number } {
        return this._selStart <= this._selEnd
            ? { start: this._selStart, end: this._selEnd }
            : { start: this._selEnd, end: this._selStart }
    }

    private setTextInternal(text: string): void {
        if (text !== this._text) {
            this._text = text
            this._lineStartsDirty = true
            this.onChange?.(text)
        }
    }

    // Undo / Redo

    private snapshot(): UndoEntry {
        return {
            text: this._text,
            cursor: this._cursor,
            selectionStart: this._selStart,
            selectionEnd: this._selEnd,
        }
    }

    private pushUndo(editType: "singleChar" | "singleDelete" | "other"): void {
        const now = boardNow()
        const canGroup = now - this._lastEditTime < UNDO_GROUP_MS &&
            this._undoStack.length > 0

        // Group consecutive single-char inserts or consecutive single-char deletes
        if (editType === "singleChar" && this._lastEditWasSingleChar && canGroup) {
            // Don't push — the previous snapshot already captures the group start
        } else if (editType === "singleDelete" && this._lastEditWasDelete && canGroup) {
            // Don't push — group consecutive single-char deletes
        } else {
            this._undoStack.push(this.snapshot())
            if (this._undoStack.length > UNDO_CAP) this._undoStack.shift()
        }
        this._redoStack.length = 0
        this._lastEditTime = now
        this._lastEditWasSingleChar = editType === "singleChar"
        this._lastEditWasDelete = editType === "singleDelete"
    }

    pushUndoCheckpoint(): void {
        this._undoStack.push(this.snapshot())
        if (this._undoStack.length > UNDO_CAP) this._undoStack.shift()
        this._redoStack.length = 0
        this._lastEditWasSingleChar = false
        this._lastEditWasDelete = false
    }

    undo(): void {
        if (this._undoStack.length === 0) return
        this._redoStack.push(this.snapshot())
        const entry = this._undoStack.pop()!
        this.setTextInternal(entry.text)
        this._cursor = entry.cursor
        this._selStart = entry.selectionStart
        this._selEnd = entry.selectionEnd
        this._lastEditWasSingleChar = false
        this._lastEditWasDelete = false
        this._goalColumn = -1
        this.bump()
    }

    redo(): void {
        if (this._redoStack.length === 0) return
        this._undoStack.push(this.snapshot())
        const entry = this._redoStack.pop()!
        this.setTextInternal(entry.text)
        this._cursor = entry.cursor
        this._selStart = entry.selectionStart
        this._selEnd = entry.selectionEnd
        this._lastEditWasSingleChar = false
        this._lastEditWasDelete = false
        this._goalColumn = -1
        this.bump()
    }

    // Editing operations

    insert(text: string): void {
        const singleChar = text.length === 1 && text !== "\n"
        this.pushUndo(singleChar ? "singleChar" : "other")
        this._goalColumn = -1

        if (this.hasSelection()) {
            const { start, end } = this.orderedSel()
            this.setTextInternal(this._text.slice(0, start) + text + this._text.slice(end))
            this._cursor = start + text.length
        } else {
            this.setTextInternal(
                this._text.slice(0, this._cursor) + text + this._text.slice(this._cursor)
            )
            this._cursor += text.length
        }
        this.clearSelection()
        this.bump()
    }

    deleteBackward(): void {
        this._goalColumn = -1
        if (this.hasSelection()) {
            this.pushUndo("other")
            const { start, end } = this.orderedSel()
            this.setTextInternal(this._text.slice(0, start) + this._text.slice(end))
            this._cursor = start
            this.clearSelection()
            this.bump()
        } else if (this._cursor > 0) {
            this.pushUndo("singleDelete")
            this.setTextInternal(
                this._text.slice(0, this._cursor - 1) + this._text.slice(this._cursor)
            )
            this._cursor--
            this.clearSelection()
            this.bump()
        }
    }

    deleteForward(): void {
        this._goalColumn = -1
        if (this.hasSelection()) {
            this.pushUndo("other")
            const { start, end } = this.orderedSel()
            this.setTextInternal(this._text.slice(0, start) + this._text.slice(end))
            this._cursor = start
            this.clearSelection()
            this.bump()
        } else if (this._cursor < this._text.length) {
            this.pushUndo("singleDelete")
            this.setTextInternal(
                this._text.slice(0, this._cursor) + this._text.slice(this._cursor + 1)
            )
            this.clearSelection()
            this.bump()
        }
    }

    deleteWordBackward(): void {
        this._goalColumn = -1
        if (this.hasSelection()) {
            this.deleteBackward()
            return
        }
        const target = wordLeft(this._text, this._cursor)
        if (target < this._cursor) {
            this.pushUndo("other")
            this.setTextInternal(this._text.slice(0, target) + this._text.slice(this._cursor))
            this._cursor = target
            this.clearSelection()
            this.bump()
        }
    }

    deleteWordForward(): void {
        this._goalColumn = -1
        if (this.hasSelection()) {
            this.deleteForward()
            return
        }
        const target = wordRight(this._text, this._cursor)
        if (target > this._cursor) {
            this.pushUndo("other")
            this.setTextInternal(this._text.slice(0, this._cursor) + this._text.slice(target))
            this.clearSelection()
            this.bump()
        }
    }

    deleteToLineStart(): void {
        this._goalColumn = -1
        if (this.hasSelection()) {
            this.deleteBackward()
            return
        }
        const { line } = this.offsetToLineCol(this._cursor)
        const lineStart = this._lineStarts[line]
        if (lineStart < this._cursor) {
            this.pushUndo("other")
            this.setTextInternal(this._text.slice(0, lineStart) + this._text.slice(this._cursor))
            this._cursor = lineStart
            this.clearSelection()
            this.bump()
        }
    }

    newLine(): void {
        this.insert("\n")
    }

    tab(tabSize: number): void {
        this._goalColumn = -1
        if (this.hasSelection()) {
            // Indent selected lines
            const { start, end } = this.orderedSel()
            const { line: startLine } = this.offsetToLineCol(start)
            const { line: endLine } = this.offsetToLineCol(end)
            this.pushUndo("other")

            const indent = " ".repeat(tabSize)
            let offset = 0
            let newText = this._text
            this.rebuildLineStarts()
            for (let l = startLine; l <= endLine; l++) {
                const pos = this._lineStarts[l] + offset
                newText = newText.slice(0, pos) + indent + newText.slice(pos)
                offset += tabSize
            }
            this.setTextInternal(newText)
            this._selStart = start + tabSize
            this._selEnd = end + offset
            this._cursor = this._selEnd
            this.bump()
        } else {
            this.insert(" ".repeat(tabSize))
        }
    }

    outdent(tabSize: number): void {
        this._goalColumn = -1
        const { start, end } = this.hasSelection()
            ? this.orderedSel()
            : { start: this._cursor, end: this._cursor }
        const { line: startLine } = this.offsetToLineCol(start)
        const { line: endLine } = this.offsetToLineCol(end)
        this.rebuildLineStarts()

        // Calculate how many leading spaces to remove per line
        let anyRemoved = false
        const removals: number[] = []
        for (let l = startLine; l <= endLine; l++) {
            const lineStart = this._lineStarts[l]
            const lineEnd = l + 1 < this._lineStarts.length
                ? this._lineStarts[l + 1] - 1
                : this._text.length
            let spaces = 0
            while (spaces < tabSize && lineStart + spaces < lineEnd &&
                   this._text[lineStart + spaces] === " ") {
                spaces++
            }
            removals.push(spaces)
            if (spaces > 0) anyRemoved = true
        }

        if (!anyRemoved) return

        this.pushUndo("other")
        let newText = this._text
        let offset = 0
        for (let l = startLine; l <= endLine; l++) {
            const pos = this._lineStarts[l] + offset
            const remove = removals[l - startLine]
            if (remove > 0) {
                newText = newText.slice(0, pos) + newText.slice(pos + remove)
                offset -= remove
            }
        }
        this.setTextInternal(newText)

        // Adjust cursor and selection
        const firstRemoval = removals[0]
        if (this.hasSelection()) {
            this._selStart = Math.max(this._lineStarts[startLine], start - firstRemoval)
            this._selEnd = end + offset
            this._cursor = this._selEnd
        } else {
            this._cursor = Math.max(this._lineStarts[startLine], this._cursor - firstRemoval)
            this.clearSelection()
        }
        this.bump()
    }

    deleteLine(): void {
        this._goalColumn = -1
        this.pushUndo("other")
        const { line } = this.offsetToLineCol(this._cursor)
        this.rebuildLineStarts()
        const lineStart = this._lineStarts[line]
        const isLastLine = line === this._lineStarts.length - 1
        let deleteEnd: number
        if (isLastLine) {
            // Last line: delete from previous newline (if any) to end
            deleteEnd = this._text.length
            const deleteStart = line > 0 ? lineStart - 1 : lineStart
            this.setTextInternal(this._text.slice(0, deleteStart) + this._text.slice(deleteEnd))
            this._cursor = Math.min(deleteStart, this._text.length)
        } else {
            // Not last line: delete line including its trailing newline
            deleteEnd = this._lineStarts[line + 1]
            this.setTextInternal(this._text.slice(0, lineStart) + this._text.slice(deleteEnd))
            this._cursor = Math.min(lineStart, this._text.length)
        }
        this.clearSelection()
        this.bump()
    }

    // Cursor movement

    moveCursor(
        direction: "left" | "right" | "up" | "down"
            | "wordLeft" | "wordRight"
            | "lineStart" | "lineEnd"
            | "docStart" | "docEnd",
        extend: boolean,
    ): void {
        // Initialize selection anchor on first extend
        if (extend && !this.hasSelection()) {
            this._selStart = this._cursor
            this._selEnd = this._cursor
        }

        switch (direction) {
            case "left":
                this._goalColumn = -1
                if (!extend && this.hasSelection()) {
                    this._cursor = Math.min(this._selStart, this._selEnd)
                } else if (this._cursor > 0) {
                    this._cursor--
                }
                break

            case "right":
                this._goalColumn = -1
                if (!extend && this.hasSelection()) {
                    this._cursor = Math.max(this._selStart, this._selEnd)
                } else if (this._cursor < this._text.length) {
                    this._cursor++
                }
                break

            case "up": {
                const { line, col } = this.offsetToLineCol(this._cursor)
                if (this._goalColumn < 0) this._goalColumn = col
                if (line > 0) {
                    this._cursor = this.lineColToOffset(line - 1, this._goalColumn)
                } else {
                    this._cursor = 0
                    this._goalColumn = -1
                }
                break
            }

            case "down": {
                const { line, col } = this.offsetToLineCol(this._cursor)
                if (this._goalColumn < 0) this._goalColumn = col
                if (line < this.getLineCount() - 1) {
                    this._cursor = this.lineColToOffset(line + 1, this._goalColumn)
                } else {
                    this._cursor = this._text.length
                    this._goalColumn = -1
                }
                break
            }

            case "wordLeft":
                this._goalColumn = -1
                this._cursor = wordLeft(this._text, this._cursor)
                break

            case "wordRight":
                this._goalColumn = -1
                this._cursor = wordRight(this._text, this._cursor)
                break

            case "lineStart": {
                this._goalColumn = -1
                const { line } = this.offsetToLineCol(this._cursor)
                this.rebuildLineStarts()
                this._cursor = this._lineStarts[line]
                break
            }

            case "lineEnd": {
                this._goalColumn = -1
                const { line } = this.offsetToLineCol(this._cursor)
                const lineText = this.getLine(line)
                this.rebuildLineStarts()
                this._cursor = this._lineStarts[line] + lineText.length
                break
            }

            case "docStart":
                this._goalColumn = -1
                this._cursor = 0
                break

            case "docEnd":
                this._goalColumn = -1
                this._cursor = this._text.length
                break
        }

        if (extend) {
            this._selEnd = this._cursor
        } else {
            this.clearSelection()
        }
        this.bump()
    }

    // Selection

    selectAll(): void {
        this._selStart = 0
        this._selEnd = this._text.length
        this._cursor = this._text.length
        this.bump()
    }

    getSelectedText(): string {
        if (!this.hasSelection()) return ""
        const { start, end } = this.orderedSel()
        return this._text.substring(start, end)
    }

    /** Select the word at the given offset (for double-click). */
    selectWordAt(offset: number): void {
        const r = this.getWordRangeAt(offset)
        this._selStart = r.start
        this._selEnd = r.end
        this._cursor = this._selEnd
        this.bump()
    }

    /** Double-click word range (`wordRangeAt`). */
    getWordRangeAt(offset: number): { start: number; end: number } {
        return wordRangeAt(this._text, offset)
    }

    /** Line-boundary range at offset, including trailing newline if present. */
    getLineRangeAt(offset: number): { start: number; end: number } {
        const { line } = this.offsetToLineCol(offset)
        const start = this.lineColToOffset(line, 0)
        const lineText = this.getLine(line)
        const lineEnd = start + lineText.length
        const end = lineEnd < this._text.length && this._text[lineEnd] === "\n" ? lineEnd + 1 : lineEnd
        return { start, end }
    }

    // Direct state setters (for pointer events, external sync)

    setCursor(offset: number): void {
        this._cursor = Math.max(0, Math.min(offset, this._text.length))
        this._selStart = this._selEnd = this._cursor
        this._goalColumn = -1
        this.bump()
    }

    setSelection(start: number, end: number): void {
        this._selStart = Math.max(0, Math.min(start, this._text.length))
        this._selEnd = Math.max(0, Math.min(end, this._text.length))
        this._cursor = this._selEnd
        this._goalColumn = -1
        this.bump()
    }

    setText(text: string, preserveCursor?: boolean): void {
        if (text === this._text) return
        this._goalColumn = -1
        this.setTextInternal(text)
        if (preserveCursor) {
            this._cursor = Math.min(this._cursor, text.length)
            this._selStart = Math.min(this._selStart, text.length)
            this._selEnd = Math.min(this._selEnd, text.length)
        } else {
            this._cursor = 0
            this.clearSelection()
        }
        this.bump()
    }
}
