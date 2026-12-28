// IME composition tests for TextInputElement
//
// Exercises the cross-platform marked-text API directly (setMarkedText /
// unmarkText / hasMarkedText / getMarkedText / commit-via-insertTextAtCursor)
// since the NSTextInputClient plumbing is macOS-only and not reachable from
// the JS test harness. Also verifies the KeyboardEvent.isComposing plumbing
// that downstream consumers (ChatBox) use to gate Enter-as-submit.

import { useState } from "react"
import { View, Text, TextInput } from "magerie-react"
import type { TextInputElement } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    mountTestHarness,
    getText,
    getTextInputElement,
} from "./framework"

// Harness

function ImeHarness() {
    const [value, setValue] = useState("hello")
    const [enterFiredWhileComposing, setEnterFiredWhileComposing] = useState(0)
    const [enterFiredPlain, setEnterFiredPlain] = useState(0)

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
            <TextInput
                testID="ime-input"
                value={value}
                onChangeText={setValue}
                onKeyDown={(e) => {
                    if (e.key === "Enter") {
                        if (e.isComposing) setEnterFiredWhileComposing((n) => n + 1)
                        else setEnterFiredPlain((n) => n + 1)
                    }
                }}
                style={{
                    width: 300,
                    backgroundColor: "#2a2a4e",
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    color: "#ffffff",
                }}
            />
            {/* Second input exists purely so the blur test has somewhere for
                focus to land — focusing it triggers App::SetFocus which fires
                OnBlur on the first input. */}
            <TextInput
                testID="sibling-input"
                defaultValue=""
                style={{ width: 300, backgroundColor: "#2a2a4e", paddingHorizontal: 10, paddingVertical: 8, color: "#fff" }}
            />
            <Text testID="value-echo" style={{ color: "#fff", fontSize: 12 }}>
                {value}
            </Text>
            <Text testID="enter-composing-count" style={{ color: "#fff", fontSize: 12 }}>
                {enterFiredWhileComposing.toString()}
            </Text>
            <Text testID="enter-plain-count" style={{ color: "#fff", fontSize: 12 }}>
                {enterFiredPlain.toString()}
            </Text>
        </View>
    )
}

function ensureMounted() {
    mountTestHarness(<ImeHarness />)
    advanceFrames(2)
    magerie.setFocusByTestId("ime-input")
    magerie.flushLayout()
    advanceFrames(1)
}

// Marked-text state machine

describe("TextInput IME - marked-text state", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("setMarkedText parks composition without mutating _text", () => {
        const input = getTextInputElement("ime-input")
        input.setCursorPosition(5)  // end of "hello"
        input.setMarkedText("ni")

        expect(input.getText()).toBe("hello")
        expect(input.hasMarkedText()).toBe(true)
        expect(input.getMarkedText()).toBe("ni")
        // onChangeText must NOT fire for composition previews — only on commit.
        expect(getText("value-echo")).toBe("hello")
    })

    test("unmarkText clears composition state", () => {
        const input = getTextInputElement("ime-input")
        input.setMarkedText("ni")
        expect(input.hasMarkedText()).toBe(true)

        input.unmarkText()
        expect(input.hasMarkedText()).toBe(false)
        expect(input.getMarkedText()).toBe("")
    })

    test("setMarkedText with empty string unmarks", () => {
        const input = getTextInputElement("ime-input")
        input.setMarkedText("ni")
        expect(input.hasMarkedText()).toBe(true)

        input.setMarkedText("")
        expect(input.hasMarkedText()).toBe(false)
    })

    test("committing via insertTextAtCursor clears marked text and advances cursor", () => {
        const input = getTextInputElement("ime-input")
        input.setText("")
        input.setCursorPosition(0)
        input.setMarkedText("ni")
        expect(input.hasMarkedText()).toBe(true)

        // Commit the composition — the IME settled on "你".
        input.insertTextAtCursor("你")

        expect(input.hasMarkedText()).toBe(false)
        expect(input.getText()).toBe("你")
        // Positions are JS string indices (text-input-utf16-positions.test):
        // 你 is one UTF-16 unit (3 UTF-8 bytes natively); the cursor lands after it.
        expect(input.getCursorPosition()).toBe("你".length)
    })

    test("commit from mid-text inserts at cursor, not at end", () => {
        const input = getTextInputElement("ime-input")
        input.setText("abXYZ")
        input.setCursorPosition(2)      // between "ab" and "XYZ"
        input.setMarkedText("ni")       // composition preview
        input.insertTextAtCursor("你")   // commit

        expect(input.getText()).toBe("ab你XYZ")
        expect(input.getCursorPosition()).toBe(2 + "你".length)  // after 你, in JS string indices
        expect(input.hasMarkedText()).toBe(false)
    })

    test("blur discards in-flight composition", () => {
        const input = getTextInputElement("ime-input")
        input.setMarkedText("ni")
        expect(input.hasMarkedText()).toBe(true)

        // NSTextInputClient contract says composition can't outlive focus, and
        // TextInputElement::OnBlur enforces it. Focus the sibling input so
        // App::SetFocus fires OnBlur on our element.
        magerie.setFocusByTestId("sibling-input")
        magerie.flushLayout()

        expect(input.hasMarkedText()).toBe(false)
    })

    test("consecutive setMarkedText replaces rather than accumulates", () => {
        const input = getTextInputElement("ime-input")
        input.setMarkedText("n")
        input.setMarkedText("ni")
        input.setMarkedText("nih")

        expect(input.getMarkedText()).toBe("nih")
        // The anchor (committed _text) never grew.
        expect(input.getText()).toBe("hello")
    })
})

// KeyboardEvent.isComposing plumbing

describe("TextInput IME - isComposing flag", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("Enter injected with isComposing=true routes through the composing branch", () => {
        // Faking what the macOS path does when the IME doesn't consume a key:
        // it dispatches a raw KeyboardEvent with isComposing=true so JS handlers
        // can tell "Enter while Pinyin is listing candidates" from "Enter to send".
        magerie.injectKeyboardEvent("down", "Enter", "Enter", 0, true)
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("enter-composing-count")).toBe("1")
        expect(getText("enter-plain-count")).toBe("0")
    })

    test("Enter injected without isComposing takes the plain-Enter branch", () => {
        magerie.injectKeyboardEvent("down", "Enter", "Enter", 0, false)
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("enter-composing-count")).toBe("0")
        expect(getText("enter-plain-count")).toBe("1")
    })

    test("omitting the isComposing argument defaults to false", () => {
        // Regression guard: older call sites (4-arg form) must keep working
        // and must NOT be interpreted as composing.
        magerie.injectKeyboardEvent("down", "Enter", "Enter", 0)
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("enter-composing-count")).toBe("0")
        expect(getText("enter-plain-count")).toBe("1")
    })
})
