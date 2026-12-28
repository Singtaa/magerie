// Caret keymaps of both text editors, per platform: the code editor
// (editor/EditorKeyHandler) and StyledTextEdit (useTextEditModel).
// Windows: Ctrl = word, Home/End = line, Alt = nothing.
// macOS: Option = word, Cmd = line.

import React, { useState } from "react"
import { View, Text } from "magerie-react"
import { describe, describeIf, test, expect, mountTestHarness, getText, pressKey, advanceFrames, flushAll, click } from "./framework"
import { CodeEditor, editorCaretCommand } from "../src/editor"
import { StyledTextEdit, textEditCaretCommand } from "../src/components/styled-text-edit"
import { ThemeProvider } from "../src/theme"
import { isWindowsPlatform } from "../src/utils"
import type { KeyChord } from "../src/utils"

// "ctrl+shift+ArrowRight" -> the chord.
function chord(spec: string): KeyChord {
    const parts = spec.split("+")
    const key = parts.pop()!
    return {
        key,
        shiftKey: parts.includes("shift"),
        ctrlKey: parts.includes("ctrl"),
        altKey: parts.includes("alt"),
        metaKey: parts.includes("meta"),
    }
}

type Row = [string, string | null]

function mismatches(map: (c: KeyChord) => string | null, rows: Row[]): string[] {
    return rows
        .filter(([spec, want]) => map(chord(spec)) !== want)
        .map(([spec, want]) => `${spec}: got ${map(chord(spec))}, want ${want}`)
}

// Rows both editors share.
const WINDOWS_ROWS: Row[] = [
    ["ctrl+ArrowRight", "wordRight"],
    ["ctrl+shift+ArrowRight", "wordRight"],
    ["ctrl+ArrowLeft", "wordLeft"],
    ["ctrl+shift+ArrowLeft", "wordLeft"],
    ["alt+ArrowRight", null],
    ["alt+ArrowLeft", null],
    ["ArrowRight", "right"],
    ["shift+ArrowLeft", "left"],
    ["ctrl+Backspace", "deleteWordBackward"],
    ["ctrl+Delete", "deleteWordForward"],
    ["alt+Backspace", null],
    ["alt+Delete", null],
    ["Backspace", "deleteBackward"],
    ["Delete", "deleteForward"],
    ["Home", "lineStart"],
    ["End", "lineEnd"],
    ["shift+Home", "lineStart"],
    ["shift+End", "lineEnd"],
    ["ctrl+Home", "docStart"],
    ["ctrl+End", "docEnd"],
]

const MAC_ROWS: Row[] = [
    ["alt+ArrowRight", "wordRight"],
    ["alt+shift+ArrowRight", "wordRight"],
    ["alt+ArrowLeft", "wordLeft"],
    ["meta+ArrowRight", "lineEnd"],
    ["meta+shift+ArrowLeft", "lineStart"],
    ["ctrl+ArrowRight", "lineEnd"],
    ["ArrowRight", "right"],
    ["alt+Backspace", "deleteWordBackward"],
    ["alt+Delete", "deleteWordForward"],
    ["meta+Backspace", "deleteToLineStart"],
    ["Home", "lineStart"],
    ["End", "lineEnd"],
    ["meta+Home", "docStart"],
    ["meta+End", "docEnd"],
]

describe("caret keymap: code editor", () => {
    const map = (platform: "macos" | "windows") => (c: KeyChord) => editorCaretCommand(c, true, platform)

    test("Windows: Ctrl moves and deletes by word, Home/End by line, Alt is no editing key", () => {
        expect(mismatches(map("windows"), WINDOWS_ROWS)).toEqual([])
    })

    test("macOS: Option by word, Cmd (or Ctrl) by line, Ctrl-Backspace / -Delete by word", () => {
        expect(mismatches(map("macos"), [
            ...MAC_ROWS,
            ["meta+alt+ArrowRight", "wordRight"],
            ["ctrl+Backspace", "deleteWordBackward"],
            ["ctrl+Delete", "deleteWordForward"],
            ["meta+Delete", "deleteForward"],
        ])).toEqual([])
    })

    test("read-only: arrows move, Backspace / Delete are left unhandled", () => {
        for (const platform of ["macos", "windows"] as const) {
            expect(editorCaretCommand(chord("ArrowRight"), false, platform)).toBe("right")
            expect(editorCaretCommand(chord("Backspace"), false, platform)).toBe(null)
            expect(editorCaretCommand(chord("ctrl+Delete"), false, platform)).toBe(null)
        }
    })
})

describe("caret keymap: StyledTextEdit", () => {
    const map = (platform: "macos" | "windows") => (c: KeyChord) => textEditCaretCommand(c, platform)

    test("Windows: Ctrl moves and deletes by word, Home/End by line, Alt is no editing key", () => {
        expect(mismatches(map("windows"), WINDOWS_ROWS)).toEqual([])
    })

    test("macOS: Option by word, Cmd (or Ctrl) by line", () => {
        expect(mismatches(map("macos"), [
            ...MAC_ROWS,
            ["meta+alt+ArrowRight", "lineEnd"],
            ["ctrl+Backspace", "deleteToLineStart"],
            ["meta+Delete", "deleteToLineEnd"],
        ])).toEqual([])
    })
})

// Key-driven, Windows only: the chords through a mounted editor.

const TEXT = "hello big world"
const CTRL = () => magerie.Modifier.Ctrl
const ALT = () => magerie.Modifier.Alt
const SHIFT = () => magerie.Modifier.Shift

function StyledHarness() {
    const [value, setValue] = useState(TEXT)
    return (
        <View style={{ width: 800, height: 600 }}>
            <StyledTextEdit
                value={value}
                testID="caret-keymap-styled"
                onAction={action => { if (action.type === "change") setValue(action.text) }}
            />
            <Text testID="caret-keymap-styled-value" style={{ position: "absolute", left: -9999 }}>{value}</Text>
        </View>
    )
}

function CodeHarness() {
    const [value, setValue] = useState(TEXT)
    return (
        <View style={{ width: 800, height: 600 }}>
            <CodeEditor testID="caret-keymap-code" value={value} onChangeText={setValue} />
        </View>
    )
}

const EDITORS = [
    {
        name: "StyledTextEdit",
        mount: () => {
            mountTestHarness(<ThemeProvider><StyledHarness /></ThemeProvider>)
            advanceFrames(1)
            magerie.setFocusByTestId("caret-keymap-styled")
            flushAll()
        },
        value: () => getText("caret-keymap-styled-value"),
    },
    {
        name: "code editor",
        mount: () => {
            mountTestHarness(<ThemeProvider><CodeHarness /></ThemeProvider>)
            click("caret-keymap-code")
        },
        value: () => getText("caret-keymap-code"),
    },
]

/** Caret to the start of the text: Ctrl+Home on Windows. */
function toStart() {
    pressKey("Home", "Home", CTRL())
}

describeIf(isWindowsPlatform(), "caret keymap: Windows keys through a mounted editor", () => {
    for (const editor of EDITORS) {
        test(`${editor.name}: Ctrl+Right lands on the next word's start`, () => {
            editor.mount()
            toStart()
            pressKey("ArrowRight", "ArrowRight", CTRL())
            pressKey("x", "KeyX")
            expect(editor.value()).toBe("hello xbig world")
        })

        test(`${editor.name}: Ctrl+Shift+Right selects by word`, () => {
            editor.mount()
            toStart()
            pressKey("ArrowRight", "ArrowRight", CTRL() | SHIFT())
            pressKey("ArrowRight", "ArrowRight", CTRL() | SHIFT())
            pressKey("x", "KeyX")
            expect(editor.value()).toBe("xworld")
        })

        test(`${editor.name}: Ctrl+Backspace deletes the word before the caret`, () => {
            editor.mount()
            pressKey("End", "End")
            pressKey("Backspace", "Backspace", CTRL())
            expect(editor.value()).toBe("hello big ")
        })

        test(`${editor.name}: Ctrl+Delete deletes up to the next word`, () => {
            editor.mount()
            toStart()
            pressKey("Delete", "Delete", CTRL())
            expect(editor.value()).toBe("big world")
        })

        test(`${editor.name}: Home / End and Shift+End`, () => {
            editor.mount()
            toStart()
            pressKey("End", "End")
            pressKey("x", "KeyX")
            expect(editor.value()).toBe("hello big worldx")
            pressKey("Home", "Home")
            pressKey("End", "End", SHIFT())
            pressKey("y", "KeyY")
            expect(editor.value()).toBe("y")
        })

        test(`${editor.name}: Alt+Right moves nothing`, () => {
            editor.mount()
            toStart()
            pressKey("ArrowRight", "ArrowRight")
            pressKey("ArrowRight", "ArrowRight", ALT())
            pressKey("x", "KeyX")
            expect(editor.value()).toBe("hxello big world")
        })
    }
}, { platformGated: magerie.platform !== "windows" })
