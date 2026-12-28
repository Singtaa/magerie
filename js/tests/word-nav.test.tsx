// Both text editors call utils/wordNav: StyledTextEdit (line array) and
// EditorModel (flat string) must agree, across line breaks and on a
// double-click past a line's end.
//
// Left: whitespace (line breaks included), then one run of one class, both
// platforms. Right: word END on macOS (whitespace, then one run), next word
// START on Windows (one run, then whitespace).

import React, { useState } from "react"
import { View, Text } from "magerie-react"
import { describe, test, expect, mountTestHarness, getText, pressKey, advanceFrames, flushAll } from "./framework"
import { EditorModel } from "../src/editor"
import { StyledTextEdit } from "../src/components"
import { ThemeProvider } from "../src/theme"
import { wordLeftInLines, wordRightInLines, wordRangeInLines, wordRight, isWindowsPlatform } from "../src/utils"
import type { LinePos } from "../src/utils"

// Word key: Option on macOS, Ctrl on Windows.
const WORD = () => isWindowsPlatform() ? magerie.Modifier.Ctrl : magerie.Modifier.Alt

const STRINGS = [
    "hello world",
    "foo.bar(baz, 42);",
    "  indented   text  ",
    "a  +=  b",
    "line one\n\n  line three\nend",
    "x;\n  y",
    "café au lait",
    "trailing space \nnext",
]

// Every word-Right stop from the start (macOS: word ends; Windows: next word
// starts), and every word-Left stop from the end (both platforms).
const EXPECTED_STOPS: [string, number[], number[], number[]][] = [
    ["hello world", [5, 11], [6, 11], [6, 0]],
    ["foo.bar(baz, 42);", [3, 4, 7, 8, 11, 12, 15, 17], [3, 4, 7, 8, 11, 13, 15, 17], [15, 13, 11, 8, 7, 4, 3, 0]],
    ["  indented   text  ", [10, 17, 19], [2, 13, 19], [13, 2, 0]],
    ["a  +=  b", [1, 5, 8], [3, 7, 8], [7, 3, 0]],
    ["line one\n\n  line three\nend", [4, 8, 16, 22, 26], [5, 12, 17, 23, 26], [23, 17, 12, 5, 0]],
    ["x;\n  y", [1, 2, 6], [1, 5, 6], [5, 1, 0]],
    ["café au lait", [4, 7, 12], [5, 8, 12], [8, 5, 0]],
    ["trailing space \nnext", [8, 14, 20], [9, 16, 20], [16, 9, 0]],
]

function toOffset(lines: string[], p: LinePos): number {
    let o = p.col
    for (let i = 0; i < p.line; i++) o += lines[i].length + 1
    return o
}

function toLinePos(lines: string[], offset: number): LinePos {
    let line = 0
    while (line < lines.length - 1 && offset > lines[line].length) {
        offset -= lines[line].length + 1
        line++
    }
    return { line, col: offset }
}

function flatMove(text: string, offset: number, dir: "wordLeft" | "wordRight"): number {
    const m = new EditorModel(text)
    m.setCursor(offset)
    m.moveCursor(dir, false)
    return m.getCursor()
}

describe("word navigation: the code editor and StyledTextEdit agree", () => {
    test("Option-Left / Option-Right land on the same offset from every caret position", () => {
        let checks = 0
        for (const text of STRINGS) {
            const lines = text.split("\n")
            for (let o = 0; o <= text.length; o++) {
                const p = toLinePos(lines, o)
                expect(toOffset(lines, wordLeftInLines(lines, p))).toBe(flatMove(text, o, "wordLeft"))
                expect(toOffset(lines, wordRightInLines(lines, p))).toBe(flatMove(text, o, "wordRight"))
                checks += 2
            }
        }
        expect(checks).toBe(254)
    })

    test("double-click selects the same range from every caret position", () => {
        let checks = 0
        for (const text of STRINGS) {
            const lines = text.split("\n")
            const model = new EditorModel(text)
            for (let o = 0; o <= text.length; o++) {
                const r = wordRangeInLines(lines, toLinePos(lines, o))
                expect({ start: toOffset(lines, r.start), end: toOffset(lines, r.end) }).toEqual(model.getWordRangeAt(o))
                checks++
            }
        }
        expect(checks).toBe(127)
    })

    test("both Right conventions, whatever the platform: word end and next-word start", () => {
        for (const [text, endStops, startStops] of EXPECTED_STOPS) {
            const ends: number[] = []
            for (let o = 0; o < text.length;) { o = wordRight(text, o, "end"); ends.push(o) }
            const starts: number[] = []
            for (let o = 0; o < text.length;) { o = wordRight(text, o, "start"); starts.push(o) }
            expect(ends).toEqual(endStops)
            expect(starts).toEqual(startStops)
        }
    })

    test("the editors use this platform's convention: Right per platform, Left the same", () => {
        for (const [text, endStops, startStops, leftStops] of EXPECTED_STOPS) {
            const rightStops = isWindowsPlatform() ? startStops : endStops
            const right: number[] = []
            for (let o = 0; o < text.length;) { o = flatMove(text, o, "wordRight"); right.push(o) }
            const left: number[] = []
            for (let o = text.length; o > 0;) { o = flatMove(text, o, "wordLeft"); left.push(o) }
            expect(right).toEqual(rightStops)
            expect(left).toEqual(leftStops)
        }
    })

    test("double-click ranges: a word, a punctuation run, a bracket alone, a line break", () => {
        const m = new EditorModel("foo.bar(a  +=  b)\nnext")
        const at = (o: number) => { const r = m.getWordRangeAt(o); return m.getText().slice(r.start, r.end) }
        expect(at(1)).toBe("foo")
        expect(at(3)).toBe(".")
        expect(at(7)).toBe("(")
        expect(at(9)).toBe("  ")
        expect(at(11)).toBe("+=")
        expect(at(17)).toBe("\n")
        expect(at(22)).toBe("next")
    })
})

// End to end: StyledTextEdit's own word-key handling.
function Harness({ text }: { text: string }) {
    const [value, setValue] = useState(text)
    const [stops, setStops] = useState<string[]>([])
    return (
        <View style={{ width: 800, height: 600 }}>
            <StyledTextEdit
                value={value}
                testID="word-nav-editor"
                onAction={action => {
                    if (action.type === "change") setValue(action.text)
                    if (action.type === "cursorChange" && action.cursor) {
                        const c = action.cursor
                        setStops(prev => [...prev, `${c.line}:${c.col}`])
                    }
                }}
            />
            <Text testID="word-nav-stops" style={{ position: "absolute", left: -9999 }}>{stops.join(" ")}</Text>
            <Text testID="word-nav-value" style={{ position: "absolute", left: -9999 }}>{value}</Text>
        </View>
    )
}

function mountEditor(text: string) {
    mountTestHarness(<ThemeProvider><Harness text={text} /></ThemeProvider>)
    advanceFrames(1)
    magerie.setFocusByTestId("word-nav-editor")
    flushAll()
}

describe("word navigation: StyledTextEdit keys", () => {
    const TEXT = "x;\n  y"
    const lines = TEXT.split("\n")

    test("Option-Right and Option-Left cross lines like the code editor", () => {
        mountEditor(TEXT)
        for (let i = 0; i < 3; i++) pressKey("ArrowRight", "ArrowRight", WORD())
        for (let i = 0; i < 3; i++) pressKey("ArrowLeft", "ArrowLeft", WORD())
        const flat: number[] = []
        let o = 0
        for (let i = 0; i < 3; i++) { o = flatMove(TEXT, o, "wordRight"); flat.push(o) }
        for (let i = 0; i < 3; i++) { o = flatMove(TEXT, o, "wordLeft"); flat.push(o) }
        const expected = flat.map(off => { const p = toLinePos(lines, off); return `${p.line}:${p.col}` }).join(" ")
        expect(expected).toBe(isWindowsPlatform() ? "0:1 1:2 1:3 1:2 0:1 0:0" : "0:1 0:2 1:3 1:2 0:1 0:0")
        expect(getText("word-nav-stops")).toBe(expected)
    })

    test("Option-Backspace at a line start deletes what the code editor deletes", () => {
        mountEditor(TEXT)
        pressKey("ArrowDown", "ArrowDown")
        pressKey("Backspace", "Backspace", WORD())
        const model = new EditorModel(TEXT)
        model.setCursor(3)
        model.deleteWordBackward()
        expect(model.getText()).toBe("x  y")
        expect(getText("word-nav-value")).toBe(model.getText())
    })
})
