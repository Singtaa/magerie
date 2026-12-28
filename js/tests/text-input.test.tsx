// TextInput Component Tests
// Tests focus, typing, onChange callback, and controlled/uncontrolled modes

import { useState } from "react"
import { View, Text, TextInput } from "magerie-react"
import {
    describe,
    describeIf,
    test,
    expect,
    beforeEach,
    advanceFrames,
    getElement,
    mountTestHarness,
    getText,
    getTextInputElement,
    primaryModifier,
    pointerSequence,
} from "./framework"
import { isWindowsPlatform } from "../src/utils"

// bare Meta: the macOS keymap's Cmd, for the blocks that run only there
const MAC_CMD = magerie.Modifier.Meta

// Test Harness Component

interface TextInputState {
    controlledValue: string
    uncontrolledChangeCount: number
    lastUncontrolledValue: string
    focusCount: number
    blurCount: number
}

function TextInputTestHarness() {
    const [state, setState] = useState<TextInputState>({
        controlledValue: "",
        uncontrolledChangeCount: 0,
        lastUncontrolledValue: "",
        focusCount: 0,
        blurCount: 0,
    })

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            {/* Controlled TextInput */}
            <TextInput
                testID="controlled-input"
                value={state.controlledValue}
                onChangeText={(text) => setState(s => ({ ...s, controlledValue: text }))}
                placeholder="Controlled input..."
                style={{
                    width: 200,
                    backgroundColor: "#2a2a4e",
                    borderRadius: 6,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    textColor: "#ffffff",
                    placeholderColor: "#666666",
                }}
            />

            {/* Uncontrolled TextInput */}
            <TextInput
                testID="uncontrolled-input"
                defaultValue="initial"
                onChangeText={(text) => setState(s => ({
                    ...s,
                    uncontrolledChangeCount: s.uncontrolledChangeCount + 1,
                    lastUncontrolledValue: text,
                }))}
                placeholder="Uncontrolled input..."
                style={{
                    width: 200,
                    backgroundColor: "#2a2a4e",
                    borderRadius: 6,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    textColor: "#ffffff",
                }}
            />

            {/* Disabled TextInput */}
            <TextInput
                testID="disabled-input"
                editable={false}
                placeholder="Disabled..."
                style={{
                    width: 200,
                    backgroundColor: "#4a4a5a",
                    borderRadius: 6,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    textColor: "#888888",
                }}
            />

            {/* Input with placeholder */}
            <TextInput
                testID="placeholder-input"
                placeholder="Enter text here..."
                onChangeText={() => {}}
                style={{
                    width: 200,
                    backgroundColor: "#2a2a4e",
                    borderRadius: 6,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    textColor: "#ffffff",
                    placeholderColor: "#888888",
                }}
            />

            {/* Multiline TextInput */}
            <TextInput
                testID="multiline-input"
                defaultValue={"Line one\nLine two\nLine three"}
                multiline
                onChangeText={() => {}}
                style={{
                    width: 200,
                    height: 100,
                    backgroundColor: "#2a2a4e",
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    color: "#ffffff",
                    fontSize: 13,
                }}
            />

            {/* State display */}
            <View style={{ gap: 4 }}>
                <Text testID="controlled-value" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.controlledValue}
                </Text>
                <Text testID="uncontrolled-change-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.uncontrolledChangeCount.toString()}
                </Text>
                <Text testID="last-uncontrolled-value" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.lastUncontrolledValue}
                </Text>
            </View>
        </View>
    )
}

// Mount the test harness
function ensureMounted() {
    mountTestHarness(<TextInputTestHarness />)
    advanceFrames(2)
}

// Tests

describe("TextInput - Focus", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("setFocusByTestId focuses TextInput", () => {
        const result = magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        expect(result).toBe(true)

        const focusedId = magerie.getFocusedTestId()
        expect(focusedId).toBe("controlled-input")
    })

    test("clicking TextInput focuses it", () => {
        // First unfocus by clicking elsewhere
        pointerSequence([
            { type: "down", x: 0, y: 0 },
            { type: "up", x: 0, y: 0 },
        ], { flush: "layout" })
        advanceFrames(1)

        magerie.injectClickOnElement("controlled-input")
        magerie.flushLayout()
        advanceFrames(1)

        const focusedId = magerie.getFocusedTestId()
        expect(focusedId).toBe("controlled-input")
    })

    test("can focus different TextInputs", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()
        expect(magerie.getFocusedTestId()).toBe("controlled-input")

        magerie.setFocusByTestId("uncontrolled-input")
        magerie.flushLayout()
        expect(magerie.getFocusedTestId()).toBe("uncontrolled-input")
    })
})

describe("TextInput - Typing", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("injectType types text into focused input", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        const result = magerie.injectType("Hello")
        magerie.flushLayout()
        advanceFrames(1)

        expect(result).toBe(true)

        // Check controlled value updated
        const value = getText("controlled-value")
        expect(value).toContain("Hello")
    })

    test("typing updates controlled value", () => {
        // Clear first by selecting all and deleting
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        magerie.flushLayout()
        advanceFrames(1)

        // Type new text
        magerie.injectType("Test")
        magerie.flushLayout()
        advanceFrames(1)

        const value = getText("controlled-value")
        expect(value).toBe("Test")
    })

    test("onChange fires when typing", () => {
        const initialCount = parseInt(getText("uncontrolled-change-count") ?? "0", 10)

        magerie.setFocusByTestId("uncontrolled-input")
        magerie.flushLayout()

        magerie.injectType("x")
        magerie.flushLayout()
        advanceFrames(1)

        const newCount = parseInt(getText("uncontrolled-change-count") ?? "0", 10)
        expect(newCount).toBeGreaterThan(initialCount)
    })
})

describe("TextInput - Controlled Mode", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("controlled input value updates from state", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        // Clear and type
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        magerie.flushLayout()

        magerie.injectType("Controlled")
        magerie.flushLayout()
        advanceFrames(1)

        const value = getText("controlled-value")
        expect(value).toBe("Controlled")
    })
})

describe("TextInput - Programmatic value-prop change does not fire onChange", () => {
    // Pins the React-controlled-component invariant: onChange fires only
    // for user-driven mutations. Setting the value prop from JS state
    // (e.g. a recall-from-history setInputText) must NOT round-trip
    // through onChangeText. The reconciler routes value-prop updates
    // through TextInputElement::SetTextSilent precisely to enforce this.
    // Without this guarantee, every consumer that does programmatic
    // writes with related state needs a workaround to identify the echo
    // (#98).

    test("setting value from external state does not invoke onChangeText", () => {
        let changeCalls = 0
        let externalSetValue: ((v: string) => void) | null = null

        function Harness() {
            const [value, setValue] = useState("initial")
            externalSetValue = setValue
            return (
                <View testID="prog-host" style={{ width: 200, height: 60, padding: 8 }}>
                    <TextInput
                        testID="prog-input"
                        value={value}
                        onChangeText={() => { changeCalls++ }}
                        style={{ flex: 1, fontSize: 13, color: "#fff" }}
                    />
                </View>
            )
        }

        mountTestHarness(<Harness />)
        advanceFrames(1)
        // Mount-time render shouldn't have invoked onChange.
        expect(changeCalls).toBe(0)
        expect(getText("prog-input")).toBe("initial")

        // Programmatic update — what a recall-from-history or async state
        // refresh does in real code.
        externalSetValue!("updated by code")
        advanceFrames(2)

        expect(getText("prog-input")).toBe("updated by code")
        // Load-bearing assertion: programmatic writes must NOT fire onChange.
        expect(changeCalls).toBe(0)
    })

    test("user typing still fires onChangeText after the silent path", () => {
        // Sanity that the silent reconciler path didn't accidentally
        // suppress legitimate user-input notifications.
        let changeCalls = 0
        let lastValue = ""

        function Harness() {
            const [value, setValue] = useState("")
            return (
                <View testID="user-host" style={{ width: 200, height: 60, padding: 8 }}>
                    <TextInput
                        testID="user-input"
                        value={value}
                        onChangeText={(t) => { changeCalls++; lastValue = t; setValue(t) }}
                        style={{ flex: 1, fontSize: 13, color: "#fff" }}
                    />
                </View>
            )
        }

        mountTestHarness(<Harness />)
        advanceFrames(1)
        magerie.setFocusByTestId("user-input")
        magerie.flushLayout()
        advanceFrames(1)

        magerie.injectType("hi")
        advanceFrames(2)

        expect(changeCalls).toBeGreaterThan(0)
        expect(lastValue).toBe("hi")
    })
})

describe("TextInput - Uncontrolled Mode", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("uncontrolled input reports value via onChange", () => {
        magerie.setFocusByTestId("uncontrolled-input")
        magerie.flushLayout()

        magerie.injectType("Y")
        magerie.flushLayout()
        advanceFrames(1)

        const lastValue = getText("last-uncontrolled-value")
        // The uncontrolled input starts with "initial"; typing "Y" inserts at cursor position (start)
        expect(lastValue).toBe("Yinitial")
    })
})

// TextInput disabled state: editable={false} is tested at the native level.
// The TextInput element does not expose disabled state via getStyle or debug elements,
// so this section is intentionally empty.

describe("TextInput - Keyboard Events", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("backspace deletes characters", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        // Clear and type
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        magerie.flushLayout()

        magerie.injectType("ABC")
        magerie.flushLayout()
        advanceFrames(1)

        // Delete one character
        magerie.injectKey("Backspace", "Backspace")
        magerie.flushLayout()
        advanceFrames(1)

        const value = getText("controlled-value")
        expect(value).toBe("AB")
    })

    test("select all (Cmd+A) and delete clears input", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        // Type something first
        magerie.injectType("SomeText")
        magerie.flushLayout()
        advanceFrames(1)

        // Select all and delete
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        magerie.flushLayout()
        advanceFrames(1)

        const value = getText("controlled-value")
        expect(value).toBe("")
    })
})

describe("TextInput - getText returns input value", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("getText returns text input value", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        // Clear and type
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        magerie.flushLayout()

        magerie.injectType("TestValue")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getTextInputElement("controlled-input")
        expect(elem.getText()).toBe("TestValue")
    })

    test("getText reflects latest typed input", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        magerie.injectType("X")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getTextInputElement("controlled-input")
        expect(elem.getText()).toBe("X")
    })
})

describe("TextInput - getSelection API", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("getSelection returns selection object", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        const elem = getTextInputElement("controlled-input")
        const selection = elem.getSelection()
        expect(selection).toBeDefined()
        expect(typeof selection.start).toBe("number")
        expect(typeof selection.end).toBe("number")
    })

    test("getSelection start <= end", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        const elem = getTextInputElement("controlled-input")
        const selection = elem.getSelection()
        expect(selection.start).toBeLessThanOrEqual(selection.end)
    })

    test("selection updates after typing", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        // Clear
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        magerie.flushLayout()
        advanceFrames(1)

        // Type some text
        magerie.injectType("Hello")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getTextInputElement("controlled-input")
        const selection = elem.getSelection()
        // After typing "Hello", cursor should be at position 5
        expect(selection.start).toBe(5)
        expect(selection.end).toBe(5)
    })

    test("selection after select all", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        // Clear and type
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        magerie.flushLayout()

        magerie.injectType("Test")
        magerie.flushLayout()
        advanceFrames(1)

        // Select all
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getTextInputElement("controlled-input")
        const selection = elem.getSelection()
        // After select all, should have start=0 and end=4 (text length)
        expect(selection.start).toBe(0)
        expect(selection.end).toBe(4)
    })
})

describeIf(!isWindowsPlatform(), "TextInput - Line Selection Shortcuts (macOS keymap)", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("Cmd+Shift+Left extends selection to line start (single-line)", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        // Clear and type
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        magerie.flushLayout()
        magerie.injectType("hello world")
        magerie.flushLayout()
        advanceFrames(1)

        // Park cursor mid-text with no selection (at byte offset 6, just before "world").
        const elem = getTextInputElement("controlled-input")
        elem.setCursorPosition(6)
        magerie.flushLayout()

        magerie.injectKey("ArrowLeft", "ArrowLeft", {
            modifiers: MAC_CMD | magerie.Modifier.Shift,
        })
        magerie.flushLayout()
        advanceFrames(1)

        // Selection can be stored in reverse direction (anchor > focus) when
        // extending leftward, so normalize before asserting the covered range.
        const selection = elem.getSelection()
        const lo = Math.min(selection.start, selection.end)
        const hi = Math.max(selection.start, selection.end)
        expect(lo).toBe(0)
        expect(hi).toBe(6)
        expect(elem.getSelectedText()).toBe("hello ")
    })

    test("Cmd+Shift+Right extends selection to line end (single-line)", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        magerie.flushLayout()
        magerie.injectType("hello world")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getTextInputElement("controlled-input")
        elem.setCursorPosition(6)
        magerie.flushLayout()

        magerie.injectKey("ArrowRight", "ArrowRight", {
            modifiers: MAC_CMD | magerie.Modifier.Shift,
        })
        magerie.flushLayout()
        advanceFrames(1)

        const selection = elem.getSelection()
        const lo = Math.min(selection.start, selection.end)
        const hi = Math.max(selection.start, selection.end)
        expect(lo).toBe(6)
        expect(hi).toBe(11)
        expect(elem.getSelectedText()).toBe("world")
    })
}, { platformGated: isWindowsPlatform() })

describe("TextInput - Double/Triple Click", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("double-click selects word", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        // Clear and type a phrase with multiple words
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        magerie.flushLayout()

        magerie.injectType("hello world test")
        magerie.flushLayout()
        advanceFrames(1)

        // Double-click (two rapid clicks should trigger word selection)
        magerie.injectClickOnElement("controlled-input")
        magerie.injectClickOnElement("controlled-input")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getTextInputElement("controlled-input")
        const selection = elem.getSelection()
        // Should have selected a word (selection start != end)
        expect(selection.end - selection.start).toBeGreaterThan(0)
    })

    test("triple-click selects all", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        // Clear and type a phrase
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        magerie.flushLayout()

        magerie.injectType("hello world")
        magerie.flushLayout()
        advanceFrames(1)

        // Triple-click (three rapid clicks should select all)
        magerie.injectClickOnElement("controlled-input")
        magerie.injectClickOnElement("controlled-input")
        magerie.injectClickOnElement("controlled-input")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getTextInputElement("controlled-input")
        const selection = elem.getSelection()
        // Should have selected everything (start=0, end=text length)
        expect(selection.start).toBe(0)
        expect(selection.end).toBe(11) // "hello world" length
    })
})

describe("TextInput - Drag Selection", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("drag creates text selection", () => {
        magerie.setFocusByTestId("controlled-input")
        magerie.flushLayout()

        // Clear and type text
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        magerie.flushLayout()

        magerie.injectType("drag test")
        magerie.flushLayout()
        advanceFrames(1)

        // Get element position to drag across it
        const elem = getElement("controlled-input")
        const rect = elem.getScreenRect()

        // Drag from left to right across the input
        const startX = rect.x + 10
        const endX = rect.x + rect.width - 10
        const y = rect.y + rect.height / 2

        magerie.injectDrag(startX, y, endX, y)
        magerie.flushLayout()
        advanceFrames(1)

        const selection = getTextInputElement("controlled-input").getSelection()
        // Drag should create a selection (start != end)
        expect(selection.end - selection.start).toBeGreaterThan(0)
    })

    test("double-click + drag snaps selection to whole-word boundaries", () => {
        ensureMounted()
        magerie.setFocusByTestId("multiline-input")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getTextInputElement("multiline-input") as any
        const rect = elem.getScreenRect()
        // TextInputElement.HitTestPosition expects element-local coords
        // (matches what the JS pointer handler passes via containerX/containerY).
        const xAnchor = 12       // within "Line" on line 0
        const yLine0 = 12

        // Double-click → selects "Line"
        elem.handleClick(xAnchor, yLine0)
        elem.handleClick(xAnchor, yLine0)
        magerie.flushLayout()
        advanceFrames(1)

        const afterDouble = elem.getText().substring(elem.getSelection().start, elem.getSelection().end)
        expect(afterDouble).toBe("Line")

        // Drag forward — find an x that grows the selection past "Line one"
        elem.handleDragStart(xAnchor, yLine0)
        for (let dx = 14; dx < rect.width; dx += 4) {
            elem.handleDragMove(dx, yLine0)
            const sel = elem.getSelection()
            const len = Math.abs(sel.end - sel.start)
            if (len > "Line one".length) break
        }
        elem.handleDragEnd()
        magerie.flushLayout()

        const sel = elem.getSelection()
        const start = Math.min(sel.start, sel.end)
        const end = Math.max(sel.start, sel.end)
        const selected = elem.getText().substring(start, end)
        const text = elem.getText()
        // Word-snap invariant: selection start AND end land on word boundaries
        // (transition between word and non-word, or text edges; \n counts as non-word).
        const isAtWordBoundary = (pos: number) => {
            if (pos === 0 || pos === text.length) return true
            return /\w/.test(text[pos - 1]) !== /\w/.test(text[pos])
        }
        expect(selected.length).toBeGreaterThan("Line".length)
        expect(isAtWordBoundary(start)).toBe(true)
        expect(isAtWordBoundary(end)).toBe(true)
    })

    test("triple-click + drag snaps selection to whole-line boundaries", () => {
        ensureMounted()
        magerie.setFocusByTestId("multiline-input")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getTextInputElement("multiline-input") as any
        const rect = elem.getScreenRect()
        // Element-local coords (see comment on the word-drag test above).
        const xClick = 14
        const yLine0 = 12

        // Triple-click → selects "Line one\n"
        elem.handleClick(xClick, yLine0)
        elem.handleClick(xClick, yLine0)
        elem.handleClick(xClick, yLine0)
        magerie.flushLayout()
        advanceFrames(1)

        const sel0 = elem.getSelection()
        const start0 = Math.min(sel0.start, sel0.end)
        const end0 = Math.max(sel0.start, sel0.end)
        expect(elem.getText().substring(start0, end0)).toBe("Line one\n")

        // Drag down — selection should grow to a whole-line union
        elem.handleDragStart(xClick, yLine0)
        for (let dy = 18; dy < rect.height; dy += 4) {
            elem.handleDragMove(xClick, dy)
            const s = elem.getSelection()
            const len = Math.abs(s.end - s.start)
            if (len > "Line one\n".length) break
        }
        elem.handleDragEnd()
        magerie.flushLayout()

        const sel = elem.getSelection()
        const start = Math.min(sel.start, sel.end)
        const end = Math.max(sel.start, sel.end)
        const selected = elem.getText().substring(start, end)
        // Line-snap invariant: selection starts at line 0 and ends on a line boundary.
        const validEnds = ["Line one\n", "Line one\nLine two\n", "Line one\nLine two\nLine three"]
        expect(validEnds.includes(selected)).toBe(true)
    })
})

// Multiline Arrow Key Navigation

describe("TextInput - Multiline Arrow Keys", () => {
    // Text: "Line one\nLine two\nLine three"
    // Byte offsets: "Line one" = 0-7, \n = 8, "Line two" = 9-16, \n = 17, "Line three" = 18-27

    function focusMultiline() {
        ensureMounted()
        magerie.setFocusByTestId("multiline-input")
        magerie.flushLayout()
        advanceFrames(2)
    }

    function getCursor(): number {
        return (getElement("multiline-input") as any).getCursorPosition()
    }

    function setCursor(pos: number) {
        ;(getElement("multiline-input") as any).setCursorPosition(pos)
        magerie.flushLayout()
        advanceFrames(1)
    }

    function pressArrow(direction: "Up" | "Down" | "Left" | "Right") {
        magerie.injectKey(`Arrow${direction}`, `Arrow${direction}`)
        magerie.flushLayout()
        advanceFrames(1)
    }

    test("ArrowDown from middle of line 1 moves to line 2", () => {
        focusMultiline()
        setCursor(4) // middle of "Line one"
        pressArrow("Down")
        const pos = getCursor()
        // Should be on line 2 (somewhere in "Line two", positions 9-16)
        expect(pos).toBeGreaterThanOrEqual(9)
        expect(pos).toBeLessThanOrEqual(17)
    })

    test("ArrowUp from middle of line 2 moves to line 1", () => {
        focusMultiline()
        setCursor(13) // middle of "Line two"
        pressArrow("Up")
        const pos = getCursor()
        // Should be on line 1 (somewhere in "Line one", positions 0-8)
        expect(pos).toBeGreaterThanOrEqual(0)
        expect(pos).toBeLessThanOrEqual(8)
    })

    test("ArrowUp from beginning of line 2 moves to line 1", () => {
        focusMultiline()
        setCursor(9) // start of "Line two"
        pressArrow("Up")
        const pos = getCursor()
        // Should be on line 1
        expect(pos).toBeGreaterThanOrEqual(0)
        expect(pos).toBeLessThanOrEqual(8)
    })

    test("ArrowDown from beginning of line 2 moves to line 3", () => {
        focusMultiline()
        setCursor(9) // start of "Line two"
        pressArrow("Down")
        const pos = getCursor()
        // Should be on line 3 (positions 18-28)
        expect(pos).toBeGreaterThanOrEqual(18)
        expect(pos).toBeLessThanOrEqual(28)
    })

    test("ArrowUp from beginning of line 1 stays at line 1", () => {
        focusMultiline()
        setCursor(0) // start of text
        pressArrow("Up")
        const pos = getCursor()
        // Should stay on line 1 (can't go higher)
        expect(pos).toBeGreaterThanOrEqual(0)
        expect(pos).toBeLessThanOrEqual(8)
    })

    test("ArrowDown from line 3 stays at line 3", () => {
        focusMultiline()
        setCursor(22) // middle of "Line three"
        pressArrow("Down")
        const pos = getCursor()
        // Should stay on line 3 (can't go lower)
        expect(pos).toBeGreaterThanOrEqual(18)
        expect(pos).toBeLessThanOrEqual(28)
    })
})

// Multiline Soft-Wrap Arrow Key Navigation

describe("TextInput - Soft-Wrap Arrow Keys", () => {
    // Long text that wraps in a 200px-wide container at ~13px monospace font
    // "AAAA BBBB CCCC DDDD EEEE FFFF GGGG" wraps into multiple visual lines
    const LONG_LINE = "AAAA BBBB CCCC DDDD EEEE FFFF GGGG"
    const WRAP_TEXT = `${LONG_LINE}\nShort line`

    function mountWrapped() {
        mountTestHarness(
            <View style={{ width: 200, height: 200 }}>
                <TextInput
                    testID="wrap-input"
                    defaultValue={WRAP_TEXT}
                    multiline
                    onChangeText={() => {}}
                    style={{
                        flex: 1,
                        fontSize: 13,
                        color: "#ffffff",
                        paddingHorizontal: 8,
                        paddingVertical: 6,
                    }}
                />
            </View>
        )
        advanceFrames(2)
        magerie.setFocusByTestId("wrap-input")
        magerie.flushLayout()
        advanceFrames(2)
    }

    function getCursor(): number {
        return (getElement("wrap-input") as any).getCursorPosition()
    }

    function setCursor(pos: number) {
        ;(getElement("wrap-input") as any).setCursorPosition(pos)
        magerie.flushLayout()
        advanceFrames(1)
    }

    function pressArrow(direction: "Up" | "Down") {
        magerie.injectKey(`Arrow${direction}`, `Arrow${direction}`)
        magerie.flushLayout()
        advanceFrames(1)
    }

    test("ArrowDown from start of wrapped text moves cursor forward", () => {
        mountWrapped()
        setCursor(0)
        const before = getCursor()
        pressArrow("Down")
        const after = getCursor()
        // Cursor should move forward (to the next visual line within the wrapped text)
        expect(after).toBeGreaterThan(before)
    })

    test("ArrowUp from second visual line of wrapped text moves cursor backward", () => {
        mountWrapped()
        // Position cursor well past the wrap point (~23 chars at 13px in 184px)
        // Position 30 should be on the 2nd or 3rd visual line
        setCursor(30)
        const before = getCursor()
        pressArrow("Up")
        const after = getCursor()
        // Cursor should move backward to the previous visual line
        expect(after).toBeLessThan(before)
    })

    test("ArrowDown from end of wrapped text to hard-newline line", () => {
        mountWrapped()
        // Position at end of the long line (just before \n)
        const newlinePos = LONG_LINE.length
        setCursor(newlinePos)
        pressArrow("Down")
        const after = getCursor()
        // Should be on the "Short line" (after the \n)
        expect(after).toBeGreaterThan(newlinePos)
    })

    test("ArrowUp from hard-newline line back to wrapped text", () => {
        mountWrapped()
        // Position at start of "Short line"
        const shortLineStart = LONG_LINE.length + 1
        setCursor(shortLineStart)
        pressArrow("Up")
        const after = getCursor()
        // Should be somewhere in the long line (before the \n)
        expect(after).toBeLessThan(shortLineStart)
    })

    test("ArrowUp from exact start of soft-wrapped line moves backward", () => {
        mountWrapped()
        // First, find where the wrap actually occurs by pressing Down from position 0
        setCursor(0)
        pressArrow("Down")
        const wrapPoint = getCursor()
        // wrapPoint is the start of the second visual line
        // Now set cursor there and press ArrowUp — should go back to first visual line
        setCursor(wrapPoint)
        const before = getCursor()
        expect(before).toBe(wrapPoint)
        pressArrow("Up")
        const after = getCursor()
        expect(after).toBeLessThan(before)
    })
})

// Controlled Multiline Arrow Key Navigation

describe("TextInput - Controlled Multiline Arrow Keys", () => {
    function mountControlled() {
        function Controlled() {
            const [text, setText] = useState("Line one\nLine two\nLine three")
            return (
                <View style={{ width: 300, height: 200 }}>
                    <TextInput
                        testID="ctrl-multi"
                        value={text}
                        onChangeText={setText}
                        multiline
                        style={{
                            flex: 1,
                            fontSize: 13,
                            color: "#ffffff",
                            paddingHorizontal: 8,
                            paddingVertical: 6,
                        }}
                    />
                </View>
            )
        }
        mountTestHarness(<Controlled />)
        advanceFrames(2)
        magerie.setFocusByTestId("ctrl-multi")
        magerie.flushLayout()
        advanceFrames(2)
    }

    function getCursor(): number {
        return (getElement("ctrl-multi") as any).getCursorPosition()
    }

    function setCursor(pos: number) {
        ;(getElement("ctrl-multi") as any).setCursorPosition(pos)
        magerie.flushLayout()
        advanceFrames(1)
    }

    function pressArrow(direction: "Up" | "Down") {
        magerie.injectKey(`Arrow${direction}`, `Arrow${direction}`)
        magerie.flushLayout()
        advanceFrames(1)
    }

    test("ArrowUp from beginning of line 2 moves to line 1 (controlled)", () => {
        mountControlled()
        setCursor(9)
        pressArrow("Up")
        const pos = getCursor()
        expect(pos).toBeGreaterThanOrEqual(0)
        expect(pos).toBeLessThanOrEqual(8)
    })

    test("ArrowDown then ArrowUp round-trips correctly (controlled)", () => {
        mountControlled()
        setCursor(4)
        pressArrow("Down")
        const afterDown = getCursor()
        expect(afterDown).toBeGreaterThan(8)
        pressArrow("Up")
        const afterUp = getCursor()
        expect(afterUp).toBeGreaterThanOrEqual(0)
        expect(afterUp).toBeLessThanOrEqual(8)
    })
})

// Markdown-like Multiline (controlled, Menlo font, wrapping)

describe("TextInput - Markdown-style Controlled Wrapping", () => {
    const MD_TEXT = "# Welcome to Magerie\n\nA procedural painting app where the canvas is a node.\n\n## Getting Started"

    function mountMarkdownLike() {
        function MarkdownLike() {
            const [text, setText] = useState(MD_TEXT)
            return (
                <View style={{ width: 360, height: 420 }}>
                    <TextInput
                        testID="md-input"
                        value={text}
                        onChangeText={setText}
                        multiline
                        style={{
                            flex: 1,
                            fontSize: 12,
                            fontFamily: "Menlo",
                            color: "#ffffff",
                            paddingHorizontal: 12,
                            paddingVertical: 10,
                        }}
                    />
                </View>
            )
        }
        mountTestHarness(<MarkdownLike />)
        advanceFrames(2)
        magerie.setFocusByTestId("md-input")
        magerie.flushLayout()
        advanceFrames(2)
    }

    function getCursor(): number {
        return (getElement("md-input") as any).getCursorPosition()
    }

    function setCursor(pos: number) {
        ;(getElement("md-input") as any).setCursorPosition(pos)
        magerie.flushLayout()
        advanceFrames(1)
    }

    function pressArrow(direction: "Up" | "Down" | "Left" | "Right", mods = 0) {
        magerie.injectKey(`Arrow${direction}`, `Arrow${direction}`, mods ? { modifiers: mods } : undefined)
        magerie.flushLayout()
        advanceFrames(1)
    }

    test("ArrowUp from position 22 UNCONTROLLED", () => {
        // Test with defaultValue (uncontrolled) to isolate controlled vs native issue
        mountTestHarness(
            <View style={{ width: 360, height: 420 }}>
                <TextInput
                    testID="md-unctrl"
                    defaultValue={MD_TEXT}
                    multiline
                    onChangeText={() => {}}
                    style={{ flex: 1, fontSize: 12, fontFamily: "Menlo", color: "#fff", paddingHorizontal: 12, paddingVertical: 10 }}
                />
            </View>
        )
        advanceFrames(2)
        magerie.setFocusByTestId("md-unctrl")
        magerie.flushLayout()
        advanceFrames(2)

        const el = getTextInputElement("md-unctrl") as any
        el.setCursorPosition(22)
        magerie.flushLayout()
        advanceFrames(1)
        expect(el.getCursorPosition()).toBe(22)

        magerie.injectKey("ArrowUp", "ArrowUp")
        magerie.flushLayout()
        advanceFrames(1)
        const after = el.getCursorPosition()
        expect(after).toBeLessThan(22)
    })

    test("ArrowUp from position 22 CONTROLLED", () => {
        mountMarkdownLike()
        setCursor(22)
        expect(getCursor()).toBe(22)
        pressArrow("Up")
        const afterUp = getCursor()
        expect(afterUp).toBeLessThan(22)
    })

    test("ArrowDown from position 21 shows where line breaks are", () => {
        mountMarkdownLike()
        // Position 21 is the first \n. ArrowDown should go to 22 if empty line exists, or 23 if not
        setCursor(21)
        pressArrow("Down")
        const after21 = getCursor()
        // If GetLineInfo split works, ArrowDown from 21 goes to 22 (empty line)
        // If not split, it might go to 23 (paragraph)
        expect(after21).toBeGreaterThan(21)
        // Report the actual value for debugging
        expect(after21).toBe(22) // Will show actual value if wrong
    })

    test("ArrowDown from position 22 moves forward", () => {
        mountMarkdownLike()
        setCursor(22)
        pressArrow("Down")
        const after = getCursor()
        expect(after).toBeGreaterThan(22)
    })

    test("ArrowUp from position 23 (start of paragraph) moves to line above", () => {
        mountMarkdownLike()
        setCursor(23)
        pressArrow("Up")
        const after = getCursor()
        expect(after).toBeLessThan(23)
    })

    test("ArrowUp from start of paragraph line", () => {
        mountMarkdownLike()
        // "A procedural..." starts at position 23
        setCursor(23)
        const before = getCursor()
        pressArrow("Up")
        const after = getCursor()
        expect(after).toBeLessThan(before)
    })

    test("ArrowDown from start of heading", () => {
        mountMarkdownLike()
        setCursor(0)
        pressArrow("Down")
        const after = getCursor()
        expect(after).toBeGreaterThan(0)
    })

    test("ArrowUp from start of wrapped visual line", () => {
        mountMarkdownLike()
        // "A procedural painting app where the canvas is a node." starts at 23
        // In a 336px wide container with Menlo 12, this wraps.
        // Navigate down from position 23 to find the wrap point
        setCursor(23)
        pressArrow("Down")
        const wrapPoint = getCursor()
        // Should be somewhere in the middle of the long sentence (wrapped line)
        expect(wrapPoint).toBeGreaterThan(23)

        // Now ArrowUp from the wrap point should go back
        setCursor(wrapPoint)
        pressArrow("Up")
        const after = getCursor()
        expect(after).toBeLessThan(wrapPoint)
    })

    describeIf(!isWindowsPlatform(), "macOS line keys", () => {
        test("Cmd+Left goes to start of current line, not start of text", () => {
            mountMarkdownLike()
            setCursor(30) // middle of "A procedural..."
            pressArrow("Left", MAC_CMD)
            const after = getCursor()
            // Should be at start of the line containing position 30, not position 0
            expect(after).toBeGreaterThan(0)
            expect(after).toBeLessThanOrEqual(30)
        })

        test("Cmd+Right goes to end of current line, not end of text", () => {
            mountMarkdownLike()
            setCursor(0) // start of heading
            pressArrow("Right", MAC_CMD)
            const after = getCursor()
            // Should be at end of first line, not end of entire text
            expect(after).toBeLessThan(MD_TEXT.length)
            expect(after).toBeGreaterThan(0)
        })
    }, { platformGated: isWindowsPlatform() })
})
