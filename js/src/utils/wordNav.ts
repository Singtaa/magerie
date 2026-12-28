// Word moves (Option-arrow macOS, Ctrl-arrow Windows), word Backspace /
// Delete and double-click selection, for every text editor.
// StyledTextEdit (line array) and EditorModel (flat string) both call these on
// flat text, so they cannot disagree. Positions: offsets into `text`; line
// break "\n".
//
// Right: word END on macOS (whitespace, then one run), next word START on
// Windows (one run, then whitespace). Left: previous word start on both.
// Forward word delete follows Right.
//
// Classes: whitespace, word (ASCII letters, digits, "_", and any non-ASCII
// non-space, so accented and CJK text are words), punctuation (the rest). A
// move covers whitespace (line breaks included) and one run of one class:
// "foo.bar" stops at "foo", ".", "bar"; in "a  +=  b", "+=" is one stop.
//
// Selection is finer: double-click selects the clicked class's run, but a line
// break and each BREAK_CHARS character is its own token ("(" selects "(").

import { isWindowsPlatform } from "./platform"
import type { LinePos, WordStop } from "./types"

const SPACE = 0
const WORD = 1
const PUNCT = 2
const BREAK = 3

const BREAK_CHARS = "()[]{}<>'\"`.,;:\n"

// Non-ASCII whitespace (the \s set above 0x7f).
const UNICODE_SPACES = new Set([0x85, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff])

function isSpaceCode(c: number): boolean {
    if (c < 128) return c === 32 || (c >= 9 && c <= 13)
    return UNICODE_SPACES.has(c) || (c >= 0x2000 && c <= 0x200a)
}

function isWordCode(c: number): boolean {
    if (c >= 128) return !isSpaceCode(c)
    return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95
}

/** Class for word MOVES: a line break is plain whitespace. */
function moveClass(c: number): number {
    if (isSpaceCode(c)) return SPACE
    return isWordCode(c) ? WORD : PUNCT
}

/** Class for word SELECTION: break characters stand alone. */
function selectClass(text: string, i: number): number {
    if (BREAK_CHARS.includes(text[i])) return BREAK
    return moveClass(text.charCodeAt(i))
}

/** Back over whitespace, then one run of a class. */
export function wordLeft(text: string, pos: number): number {
    let i = Math.max(0, Math.min(pos, text.length))
    while (i > 0 && isSpaceCode(text.charCodeAt(i - 1))) i--
    if (i === 0) return 0
    const cls = moveClass(text.charCodeAt(i - 1))
    while (i > 0 && moveClass(text.charCodeAt(i - 1)) === cls) i--
    return i
}

function platformWordStop(): WordStop {
    return isWindowsPlatform() ? "start" : "end"
}

/** "end": whitespace, then one run. "start": one run, then whitespace. */
export function wordRight(text: string, pos: number, stop: WordStop = platformWordStop()): number {
    const len = text.length
    let i = Math.max(0, Math.min(pos, len))
    if (stop === "end") while (i < len && isSpaceCode(text.charCodeAt(i))) i++
    if (i === len) return len
    const cls = moveClass(text.charCodeAt(i))
    if (cls !== SPACE) while (i < len && moveClass(text.charCodeAt(i)) === cls) i++
    if (stop === "start") while (i < len && isSpaceCode(text.charCodeAt(i))) i++
    return i
}

/** The run of the character after the caret (before it at the end of the
 *  text). Empty only for empty text. */
export function wordRangeAt(text: string, pos: number): { start: number; end: number } {
    const len = text.length
    let at = Math.max(0, Math.min(pos, len))
    if (at === len) {
        if (at === 0 || text[at - 1] === "\n") return { start: at, end: at }
        at--
    }
    const cls = selectClass(text, at)
    if (cls === BREAK) return { start: at, end: at + 1 }
    let start = at
    let end = at + 1
    while (start > 0 && selectClass(text, start - 1) === cls) start--
    while (end < len && selectClass(text, end) === cls) end++
    return { start, end }
}

/** The identifier being typed (autocomplete): start of the word run ending at
 *  `pos`, else `pos`. */
export function wordStartBefore(text: string, pos: number): number {
    let i = Math.max(0, Math.min(pos, text.length))
    while (i > 0 && isWordCode(text.charCodeAt(i - 1))) i--
    return i
}

// Line-array editors (StyledTextEdit): the same functions on the joined
// text, so moves cross line breaks exactly as the flat editor's.

function toOffset(lines: readonly string[], pos: LinePos): number {
    let offset = 0
    for (let i = 0; i < pos.line; i++) offset += lines[i].length + 1
    return offset + pos.col
}

function toLinePos(lines: readonly string[], offset: number): LinePos {
    let line = 0
    while (line < lines.length - 1 && offset > lines[line].length) {
        offset -= lines[line].length + 1
        line++
    }
    return { line, col: offset }
}

/** Joins the lines: fine for a keypress, not a per-frame path. */
export function wordLeftInLines(lines: readonly string[], pos: LinePos): LinePos {
    return toLinePos(lines, wordLeft(lines.join("\n"), toOffset(lines, pos)))
}

export function wordRightInLines(lines: readonly string[], pos: LinePos, stop: WordStop = platformWordStop()): LinePos {
    return toLinePos(lines, wordRight(lines.join("\n"), toOffset(lines, pos), stop))
}

/** Only the clicked line and its break: a run never crosses a break (its own
 *  token). Cheap enough for every move of a word drag. */
export function wordRangeInLines(lines: readonly string[], pos: LinePos): { start: LinePos; end: LinePos } {
    const text = lines[pos.line] ?? ""
    const hasBreak = pos.line < lines.length - 1
    const r = wordRangeAt(hasBreak ? text + "\n" : text, pos.col)
    const at = (col: number): LinePos => col > text.length ? { line: pos.line + 1, col: 0 } : { line: pos.line, col }
    return { start: at(r.start), end: at(r.end) }
}
