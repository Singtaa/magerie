// Tests for EditorModel — the core JS-driven text editing engine.

import { describe, test, expect, beforeEach } from "./framework"
import { EditorModel } from "../src/editor"
import { isWindowsPlatform } from "../src/utils"

let model: EditorModel

describe("EditorModel", () => {
    beforeEach(() => {
        model = new EditorModel("hello world")
    })

    // Basic state

    describe("basic state", () => {
        test("getText returns initial text", () => {
            expect(model.getText()).toBe("hello world")
        })

        test("getCursor starts at 0", () => {
            expect(model.getCursor()).toBe(0)
        })

        test("getSelection is null initially", () => {
            expect(model.getSelection()).toBe(null)
        })

        test("getLineCount for single line", () => {
            expect(model.getLineCount()).toBe(1)
        })

        test("getLineCount for multiline", () => {
            model.setText("line1\nline2\nline3")
            expect(model.getLineCount()).toBe(3)
        })

        test("getLine returns correct line text", () => {
            model.setText("aaa\nbbb\nccc")
            expect(model.getLine(0)).toBe("aaa")
            expect(model.getLine(1)).toBe("bbb")
            expect(model.getLine(2)).toBe("ccc")
        })
    })

    // Insertion

    describe("insert", () => {
        test("insert at start", () => {
            model.insert("X")
            expect(model.getText()).toBe("Xhello world")
            expect(model.getCursor()).toBe(1)
        })

        test("insert at cursor position", () => {
            model.setCursor(5)
            model.insert("X")
            expect(model.getText()).toBe("helloX world")
            expect(model.getCursor()).toBe(6)
        })

        test("insert replaces selection", () => {
            model.setSelection(0, 5)
            model.insert("X")
            expect(model.getText()).toBe("X world")
            expect(model.getCursor()).toBe(1)
            expect(model.getSelection()).toBe(null)
        })

        test("newLine inserts newline", () => {
            model.setCursor(5)
            model.newLine()
            expect(model.getText()).toBe("hello\n world")
            expect(model.getLineCount()).toBe(2)
        })

        test("tab inserts spaces", () => {
            model.setCursor(0)
            model.tab(4)
            expect(model.getText()).toBe("    hello world")
        })
    })

    // Deletion

    describe("delete", () => {
        test("deleteBackward removes char before cursor", () => {
            model.setCursor(5)
            model.deleteBackward()
            expect(model.getText()).toBe("hell world")
            expect(model.getCursor()).toBe(4)
        })

        test("deleteBackward at start does nothing", () => {
            model.setCursor(0)
            model.deleteBackward()
            expect(model.getText()).toBe("hello world")
        })

        test("deleteForward removes char after cursor", () => {
            model.setCursor(5)
            model.deleteForward()
            expect(model.getText()).toBe("helloworld")
        })

        test("deleteForward at end does nothing", () => {
            model.setCursor(11)
            model.deleteForward()
            expect(model.getText()).toBe("hello world")
        })

        test("delete with selection removes selected text", () => {
            model.setSelection(0, 5)
            model.deleteBackward()
            expect(model.getText()).toBe(" world")
            expect(model.getCursor()).toBe(0)
        })

        test("deleteWordBackward removes word before cursor", () => {
            model.setCursor(11) // end of "hello world"
            model.deleteWordBackward()
            expect(model.getText()).toBe("hello ")
        })

        test("deleteToLineStart removes to start of line", () => {
            model.setText("aaa\nbbb\nccc")
            model.setCursor(6) // col 2 of "bbb" → deletes "bb"
            model.deleteToLineStart()
            expect(model.getText()).toBe("aaa\nb\nccc")
        })
    })

    // Cursor movement

    describe("cursor movement", () => {
        test("left from middle", () => {
            model.setCursor(5)
            model.moveCursor("left", false)
            expect(model.getCursor()).toBe(4)
        })

        test("right from middle", () => {
            model.setCursor(5)
            model.moveCursor("right", false)
            expect(model.getCursor()).toBe(6)
        })

        test("left at start stays at 0", () => {
            model.moveCursor("left", false)
            expect(model.getCursor()).toBe(0)
        })

        test("right at end stays at end", () => {
            model.setCursor(11)
            model.moveCursor("right", false)
            expect(model.getCursor()).toBe(11)
        })

        test("wordLeft jumps to word boundary", () => {
            model.setCursor(8) // middle of "world"
            model.moveCursor("wordLeft", false)
            expect(model.getCursor()).toBe(6) // start of "world"
        })

        test("wordRight jumps to next word", () => {
            model.setCursor(0)
            model.moveCursor("wordRight", false)
            // Start of "world" on Windows, end of "hello" on macOS.
            expect(model.getCursor()).toBe(isWindowsPlatform() ? 6 : 5)
        })

        test("lineStart moves to start of line", () => {
            model.setText("aaa\nbbb")
            model.setCursor(5) // middle of "bbb"
            model.moveCursor("lineStart", false)
            expect(model.getCursor()).toBe(4) // start of "bbb"
        })

        test("lineEnd moves to end of line", () => {
            model.setText("aaa\nbbb")
            model.setCursor(4) // start of "bbb"
            model.moveCursor("lineEnd", false)
            expect(model.getCursor()).toBe(7) // end of "bbb"
        })

        test("up moves to previous line", () => {
            model.setText("aaa\nbbb\nccc")
            model.setCursor(6) // col 2 of line 1
            model.moveCursor("up", false)
            expect(model.getCursor()).toBe(2) // col 2 of line 0
        })

        test("down moves to next line", () => {
            model.setText("aaa\nbbb\nccc")
            model.setCursor(1) // col 1 of line 0
            model.moveCursor("down", false)
            expect(model.getCursor()).toBe(5) // col 1 of line 1
        })

        test("docStart moves to beginning", () => {
            model.setCursor(5)
            model.moveCursor("docStart", false)
            expect(model.getCursor()).toBe(0)
        })

        test("docEnd moves to end", () => {
            model.moveCursor("docEnd", false)
            expect(model.getCursor()).toBe(11)
        })
    })

    // Selection

    describe("selection", () => {
        test("extend selection with shift+right", () => {
            model.setCursor(0)
            model.moveCursor("right", true)
            model.moveCursor("right", true)
            model.moveCursor("right", true)
            const sel = model.getSelection()
            expect(sel).not.toBe(null)
            expect(sel!.start).toBe(0)
            expect(sel!.end).toBe(3)
        })

        test("selectAll selects everything", () => {
            model.selectAll()
            const sel = model.getSelection()
            expect(sel!.start).toBe(0)
            expect(sel!.end).toBe(11)
        })

        test("getSelectedText returns selected range", () => {
            model.setSelection(0, 5)
            expect(model.getSelectedText()).toBe("hello")
        })

        test("left without extend collapses selection", () => {
            model.setSelection(2, 8)
            model.moveCursor("left", false)
            expect(model.getCursor()).toBe(2)
            expect(model.getSelection()).toBe(null)
        })

        test("right without extend collapses selection", () => {
            model.setSelection(2, 8)
            model.moveCursor("right", false)
            expect(model.getCursor()).toBe(8)
            expect(model.getSelection()).toBe(null)
        })

        test("selectWordAt selects word", () => {
            model.selectWordAt(2) // middle of "hello"
            expect(model.getSelectedText()).toBe("hello")
        })

        test("getWordRangeAt returns word range without committing selection", () => {
            const r = model.getWordRangeAt(2)
            expect(r).toEqual({ start: 0, end: 5 })
            expect(model.getSelection()).toBe(null) // unchanged
        })

        test("getWordRangeAt returns single non-word char range when on whitespace", () => {
            const r = model.getWordRangeAt(5) // the space between "hello" and "world"
            expect(r.start).toBe(5)
            expect(r.end).toBe(6)
        })

        test("getWordRangeAt treats parens as single-char tokens (not grouped with adjacent space)", () => {
            const m = new EditorModel("foo (bar)")
            // On the `(` — should select just `(`, not ` (`.
            expect(m.getWordRangeAt(4)).toEqual({ start: 4, end: 5 })
            // On the `)` at the end — should select just `)`.
            expect(m.getWordRangeAt(8)).toEqual({ start: 8, end: 9 })
            // On the space between `foo` and `(` — selects just the space.
            expect(m.getWordRangeAt(3)).toEqual({ start: 3, end: 4 })
        })

        test("getWordRangeAt treats square + curly brackets as single-char tokens", () => {
            const m = new EditorModel("a[b]{c}")
            expect(m.getWordRangeAt(1)).toEqual({ start: 1, end: 2 }) // [
            expect(m.getWordRangeAt(3)).toEqual({ start: 3, end: 4 }) // ]
            expect(m.getWordRangeAt(4)).toEqual({ start: 4, end: 5 }) // {
            expect(m.getWordRangeAt(6)).toEqual({ start: 6, end: 7 }) // }
        })

        test("getWordRangeAt treats newline as single-char token (flat-string editor)", () => {
            const m = new EditorModel("foo\nbar")
            // The newline at position 3 selects just `\n`, not gobbling adjacent
            // word chars or whitespace.
            expect(m.getWordRangeAt(3)).toEqual({ start: 3, end: 4 })
        })

        test("getWordRangeAt selects only the whitespace run before a break char", () => {
            // Previously, a click on the space in `foo  (` would select `  (`
            // because the space, second space, and `(` are all non-word chars
            // and got grouped. With break chars, the run stops at `(`.
            const m = new EditorModel("foo  (bar")
            expect(m.getWordRangeAt(3)).toEqual({ start: 3, end: 5 }) // "  "
            expect(m.getWordRangeAt(4)).toEqual({ start: 3, end: 5 }) // still "  "
            expect(m.getWordRangeAt(5)).toEqual({ start: 5, end: 6 }) // "("
        })

        test("getLineRangeAt returns whole single line", () => {
            const r = model.getLineRangeAt(2)
            expect(r).toEqual({ start: 0, end: 11 })
        })

        test("getLineRangeAt includes trailing newline on multi-line text", () => {
            const m = new EditorModel("foo\nbar\nbaz")
            expect(m.getLineRangeAt(1)).toEqual({ start: 0, end: 4 })  // "foo\n"
            expect(m.getLineRangeAt(5)).toEqual({ start: 4, end: 8 })  // "bar\n"
            expect(m.getLineRangeAt(10)).toEqual({ start: 8, end: 11 }) // "baz" (last line, no newline)
        })
    })

    // Undo / Redo

    describe("undo/redo", () => {
        test("undo reverses insert", () => {
            model.setCursor(5)
            model.insert("X")
            expect(model.getText()).toBe("helloX world")
            model.undo()
            expect(model.getText()).toBe("hello world")
            expect(model.getCursor()).toBe(5)
        })

        test("redo re-applies insert", () => {
            model.setCursor(5)
            model.insert("X")
            model.undo()
            model.redo()
            expect(model.getText()).toBe("helloX world")
        })

        test("undo reverses delete", () => {
            model.setCursor(5)
            model.deleteBackward()
            expect(model.getText()).toBe("hell world")
            model.undo()
            expect(model.getText()).toBe("hello world")
        })

        test("insert clears redo stack", () => {
            model.insert("A")
            model.undo()
            model.insert("B")
            model.redo() // should do nothing
            expect(model.getText()).toBe("Bhello world")
        })
    })

    // Line/col conversion

    describe("offsetToLineCol / lineColToOffset", () => {
        test("single line offset to line/col", () => {
            const lc = model.offsetToLineCol(5)
            expect(lc.line).toBe(0)
            expect(lc.col).toBe(5)
        })

        test("multiline offset to line/col", () => {
            model.setText("aaa\nbbb\nccc")
            const lc = model.offsetToLineCol(6)
            expect(lc.line).toBe(1)
            expect(lc.col).toBe(2)
        })

        test("lineColToOffset round-trips", () => {
            model.setText("aaa\nbbb\nccc")
            const offset = model.lineColToOffset(2, 1)
            expect(offset).toBe(9) // "ccc" starts at 8, col 1 = 9
        })

        test("offset at newline", () => {
            model.setText("aaa\nbbb")
            const lc = model.offsetToLineCol(3) // the \n
            expect(lc.line).toBe(0)
            expect(lc.col).toBe(3)
        })

        test("offset just after newline", () => {
            model.setText("aaa\nbbb")
            const lc = model.offsetToLineCol(4) // first char of "bbb"
            expect(lc.line).toBe(1)
            expect(lc.col).toBe(0)
        })
    })

    // Cursor context

    describe("getCursorContext", () => {
        test("word at cursor in middle of word", () => {
            model.setText("vec3 color = vec4(1.0);")
            model.setCursor(7) // after "co" in "color" (col 7 = 2 chars into "color")
            const ctx = model.getCursorContext()
            expect(ctx.wordAtCursor).toBe("co")
            expect(ctx.line).toBe(0)
            expect(ctx.col).toBe(7)
        })

        test("word at cursor at word start", () => {
            model.setText("vec3 color")
            model.setCursor(5) // start of "color"
            const ctx = model.getCursorContext()
            expect(ctx.wordAtCursor).toBe("")
        })

        test("word at cursor at end of word", () => {
            model.setText("vec3 color")
            model.setCursor(10) // end of "color"
            const ctx = model.getCursorContext()
            expect(ctx.wordAtCursor).toBe("color")
        })

        test("lineText returns current line", () => {
            model.setText("line1\nline2\nline3")
            model.setCursor(8) // middle of "line2"
            const ctx = model.getCursorContext()
            expect(ctx.lineText).toBe("line2")
            expect(ctx.line).toBe(1)
        })
    })

    // External value sync

    describe("setText", () => {
        test("setText replaces content", () => {
            model.setText("new text")
            expect(model.getText()).toBe("new text")
            expect(model.getCursor()).toBe(0)
        })

        test("setText with preserveCursor clamps cursor", () => {
            model.setCursor(8)
            model.setText("hi", true)
            expect(model.getCursor()).toBe(2) // clamped to new length
        })

        test("setText with same text is no-op", () => {
            const v = model.getVersion()
            model.setText("hello world")
            expect(model.getVersion()).toBe(v) // version shouldn't change
        })
    })

    // Tab indentation

    describe("tab with selection", () => {
        test("tab indents selected lines", () => {
            model.setText("aaa\nbbb\nccc")
            model.setSelection(0, 11) // select all
            model.tab(4)
            expect(model.getText()).toBe("    aaa\n    bbb\n    ccc")
        })
    })

    // deleteLine

    describe("deleteLine", () => {
        test("deletes middle line including newline", () => {
            model.setText("aaa\nbbb\nccc")
            model.setCursor(5) // on "bbb"
            model.deleteLine()
            expect(model.getText()).toBe("aaa\nccc")
        })

        test("deletes first line", () => {
            model.setText("aaa\nbbb\nccc")
            model.setCursor(1) // on "aaa"
            model.deleteLine()
            expect(model.getText()).toBe("bbb\nccc")
        })

        test("deletes last line", () => {
            model.setText("aaa\nbbb\nccc")
            model.setCursor(9) // on "ccc"
            model.deleteLine()
            expect(model.getText()).toBe("aaa\nbbb")
        })

        test("deletes only line leaves empty", () => {
            model.setText("hello")
            model.setCursor(2)
            model.deleteLine()
            expect(model.getText()).toBe("")
        })

        test("is undoable", () => {
            model.setText("aaa\nbbb\nccc")
            model.setCursor(5)
            model.deleteLine()
            model.undo()
            expect(model.getText()).toBe("aaa\nbbb\nccc")
        })
    })

    // outdent

    describe("outdent", () => {
        test("removes leading spaces from current line", () => {
            model.setText("    hello")
            model.setCursor(6)
            model.outdent(4)
            expect(model.getText()).toBe("hello")
        })

        test("removes partial indent", () => {
            model.setText("  hello")
            model.setCursor(4)
            model.outdent(4)
            expect(model.getText()).toBe("hello")
        })

        test("no-op when no leading spaces", () => {
            model.setText("hello")
            model.setCursor(2)
            model.outdent(4)
            expect(model.getText()).toBe("hello")
        })

        test("outdents selected lines", () => {
            model.setText("    aaa\n    bbb\n    ccc")
            model.setSelection(0, 23)
            model.outdent(4)
            expect(model.getText()).toBe("aaa\nbbb\nccc")
        })

        test("is undoable", () => {
            model.setText("    hello")
            model.setCursor(6)
            model.outdent(4)
            model.undo()
            expect(model.getText()).toBe("    hello")
        })
    })

    // Goal column (sticky column for up/down)

    describe("goal column", () => {
        test("preserves column when moving through short line", () => {
            model.setText("long line here\nhi\nlong line here")
            model.setCursor(10) // col 10 on first line
            model.moveCursor("down", false) // → "hi", clamped to col 2
            model.moveCursor("down", false) // → third line, should restore col 10
            expect(model.getCursor()).toBe(28) // "long line here\nhi\n" = 18, + 10 = 28
        })

        test("resets on horizontal move", () => {
            // 4 lines so "down" from line 1 goes to line 2 (not doc end)
            model.setText("long line here\nhi\nlong line here\nend")
            model.setCursor(10) // col 10 on line 0
            model.moveCursor("down", false) // → line 1 "hi", clamped to col 2
            model.moveCursor("left", false) // horizontal move resets goal, col 1
            model.moveCursor("down", false) // should use current col 1, not 10
            // "left" on "hi" at col 2 → col 1. Down to line 2 at col 1 → offset 18+1=19
            expect(model.getCursor()).toBe(19)
        })

        test("resets on text edit", () => {
            model.setText("long line here\nhi\nlong line here")
            model.setCursor(10)
            model.moveCursor("down", false) // → "hi"
            model.insert("x") // text edit resets goal
            model.moveCursor("down", false) // should use current col, not 10
            const { col } = model.offsetToLineCol(model.getCursor())
            expect(col).toBeLessThan(10)
        })
    })
})
