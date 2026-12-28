// Native TextInput caret keys match the JS editors (utils/caretKeys, utils/wordNav), #924.
// Windows: Ctrl = word, Home/End = line, Alt edits nothing. macOS: Option = word, Cmd = line.

import React, { useState } from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, getElement, pressKey, primaryModifier } from "./framework"
import { View, TextInput } from "magerie-react"

interface TextInputHandle {
    getText(): string
    setCursorPosition(pos: number): unknown
    getCursorPosition(): number
    getSelection(): { start: number; end: number }
}

const WINDOWS = magerie.platform === "windows"
// bare Meta: the macOS keymap's Cmd, for the block that runs only there
const { Shift, Ctrl, Alt, Meta } = magerie.Modifier
const WORD = WINDOWS ? Ctrl : Alt

// [text, word-Right stops on macOS (word end), on Windows (next word start), word-Left stops from the end]
const STOPS: [string, number[], number[], number[]][] = [
    ["foo.bar(baz, 42);", [3, 4, 7, 8, 11, 12, 15, 17], [3, 4, 7, 8, 11, 13, 15, 17], [15, 13, 11, 8, 7, 4, 3, 0]],
    ["  indented   text  ", [10, 17, 19], [2, 13, 19], [13, 2, 0]],
    ["café au lait", [4, 7, 12], [5, 8, 12], [8, 5, 0]],
]

function Field({ initial, multiline }: { initial: string; multiline?: boolean }) {
    const [value, setValue] = useState(initial)
    return (
        <TextInput testID="wk-input" value={value} onChangeText={setValue} multiline={multiline}
            style={{ width: 400, height: multiline ? 80 : 28 }} />
    )
}

function mount(text: string, cursor: number, multiline?: boolean): TextInputHandle {
    mountTestHarness(<View style={{ padding: 20 }}><Field initial={text} multiline={multiline} /></View>)
    flushAll()
    magerie.setFocusByTestId("wk-input")
    flushAll()
    const el = getElement("wk-input") as unknown as TextInputHandle
    el.setCursorPosition(cursor)
    return el
}

function stops(text: string, from: number, key: "ArrowLeft" | "ArrowRight"): number[] {
    const el = mount(text, from)
    const out: number[] = []
    for (let i = 0; i < text.length; i++) {
        pressKey(key, key, WORD)
        const pos = el.getCursorPosition()
        if (out.length > 0 && pos === out[out.length - 1]) break
        out.push(pos)
    }
    return out
}

describe("TextInput word moves use the editors' word stops", () => {
    test("word Right stops per platform, word Left the same on both", () => {
        for (const [text, macEnd, winStart, left] of STOPS) {
            expect(stops(text, 0, "ArrowRight")).toEqual(WINDOWS ? winStart : macEnd)
            expect(stops(text, text.length, "ArrowLeft")).toEqual(left)
        }
    })

    test("word Shift+Right extends the selection", () => {
        const el = mount("hello world", 0)
        pressKey("ArrowRight", "ArrowRight", WORD | Shift)
        expect(el.getSelection()).toEqual({ start: 0, end: WINDOWS ? 6 : 5 })
    })

    test("word Backspace deletes to the previous word start", () => {
        const el = mount("hello world", 11)
        pressKey("Backspace", "Backspace", WORD)
        expect(el.getText()).toBe("hello ")
    })

    test("word Delete deletes to the word-Right stop", () => {
        const el = mount("hello world", 0)
        pressKey("Delete", "Delete", WORD)
        expect(el.getText()).toBe(WINDOWS ? "world" : " world")
    })

    test("Home / End: the line; with Cmd (Ctrl on Windows) the whole text", () => {
        const el = mount("one two\nthree four", 12, true)
        pressKey("Home", "Home")
        expect(el.getCursorPosition()).toBe(8)
        pressKey("End", "End")
        expect(el.getCursorPosition()).toBe(18)
        pressKey("Home", "Home", primaryModifier())
        expect(el.getCursorPosition()).toBe(0)
    })
})

describeIf(WINDOWS, "TextInput caret keys on Windows", () => {
    test("Alt moves and deletes nothing", () => {
        const el = mount("hello world", 5)
        pressKey("ArrowRight", "ArrowRight", Alt)
        expect(el.getCursorPosition()).toBe(5)
        pressKey("Backspace", "Backspace", Alt)
        expect(el.getText()).toBe("hello world")
        pressKey("ArrowRight", "ArrowRight")
        expect(el.getCursorPosition()).toBe(6)   // liveness: the field takes keys
    })

    test("Ctrl+Backspace deletes a word, not the line", () => {
        const el = mount("alpha beta gamma", 16)
        pressKey("Backspace", "Backspace", Ctrl)
        expect(el.getText()).toBe("alpha beta ")
    })
}, { platformGated: !WINDOWS })

describeIf(!WINDOWS, "TextInput caret keys on macOS", () => {
    test("Cmd+Left / Cmd+Right go to the line ends, Cmd+Backspace deletes to the line start", () => {
        const el = mount("alpha beta gamma", 8)
        pressKey("ArrowRight", "ArrowRight", Meta)
        expect(el.getCursorPosition()).toBe(16)
        pressKey("ArrowLeft", "ArrowLeft", Meta)
        expect(el.getCursorPosition()).toBe(0)
        el.setCursorPosition(6)
        pressKey("Backspace", "Backspace", Meta)
        expect(el.getText()).toBe("beta gamma")
    })
}, { platformGated: WINDOWS })
