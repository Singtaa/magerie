// TextInput positions across the JS/native boundary (field 2026-10-05).
//
// JS strings index in UTF-16 code units; the native TextInput keeps UTF-8
// byte offsets. Every caller passes JS lengths (`selection={{ start: 0, end:
// value.length }}` in ten inputs), and the bindings passed them through as
// bytes. A number field showing "0°" (3 bytes, length 2) then put the cursor
// INSIDE the two-byte "°"; measuring the text before the cursor handed
// CoreText invalid UTF-8, the conversion came back nil, and the throw left
// the Mac frame loop stopped for good (no more frames, agent server silent).
// The bindings now convert both ways, and native setters snap to character
// boundaries.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, getElement } from "./framework"
import { View, TextInput } from "magerie-react"

interface TextInputHandle {
    getText(): string
    setSelection(start: number, end: number): unknown
    getSelection(): { start: number; end: number }
    getSelectedText(): string
    setCursorPosition(pos: number): unknown
    getCursorPosition(): number
    getCursorScreenRect(): { x: number; y: number; height: number }
}

function mount(value: string) {
    mountTestHarness(
        <View style={{ padding: 20 }}>
            <TextInput testID="u16-input" value={value} onChangeText={() => {}} style={{ width: 200, height: 28 }} />
        </View>,
    )
    flushAll()
    magerie.setFocusByTestId("u16-input")
    flushAll()
    return getElement("u16-input") as unknown as TextInputHandle
}

describe("TextInput positions are JS string indices", () => {
    test("a selection of value.length covers \"0°\" exactly, and the field still renders", () => {
        const el = mount("0°")
        expect("0°".length).toBe(2)   // liveness: shorter in JS than its 3 UTF-8 bytes
        el.setSelection(0, "0°".length)
        expect(el.getSelectedText()).toBe("0°")
        expect(el.getSelection()).toEqual({ start: 0, end: 2 })
        advanceFrames(2)   // renders the cursor: measures the text before it
        expect(el.getCursorScreenRect().height > 0).toBe(true)
    })

    test("a cursor after \"°\" reads back as the JS index", () => {
        const el = mount("0°C")
        el.setCursorPosition(2)
        expect(el.getCursorPosition()).toBe(2)
        el.setSelection(2, 3)
        expect(el.getSelectedText()).toBe("C")
    })

    test("characters outside the BMP count as two units, like JS", () => {
        const s = "a🎨b"
        expect(s.length).toBe(4)
        const el = mount(s)
        el.setSelection(1, 3)
        expect(el.getSelectedText()).toBe("🎨")
        el.setSelection(3, 4)
        expect(el.getSelectedText()).toBe("b")
        expect(el.getSelection()).toEqual({ start: 3, end: 4 })
    })

    test("an index inside a surrogate pair rounds down to the character's start", () => {
        const el = mount("🎨b")
        el.setSelection(0, 1)   // half of the emoji in UTF-16
        expect(el.getSelectedText()).toBe("")
        advanceFrames(2)
        expect(el.getCursorScreenRect().height > 0).toBe(true)
    })
})
