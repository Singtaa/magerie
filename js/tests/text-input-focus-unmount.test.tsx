// isTextInputFocused must clear when a focused TextInput unmounts.
//
// Repro for the "keyboard goes dead after Omni Enter" regression: open the
// Omni menu, press Enter to create the highlighted node, and the menu closes
// while its search TextInput is still focused. B / L / Delete then do nothing
// until you click the board.
//
// Mechanism: TextInput only calls setTextInputFocused(false) from its native
// onBlur (handleBlur). App::SetFocus is the only thing that fires OnBlur, and
// the unmount path (ElementBindings::UnregisterElementAndDescendants ->
// App::ClearElementReferences, wired in a48dd4d5) nulls _focusedElement
// WITHOUT firing OnBlur. So a TextInput that unmounts while focused never
// blurs, the global isTextInputFocused flag sticks true, and every printable /
// non-suppressInTextInput shortcut stays suppressed (KeybindingsProvider).
//
// Pre-a48dd4d5 this was masked: the unmounted input left a dangling
// _focusedElement, and the next SetFocus fired OnBlur on it, clearing the flag.
// Killing the dangling pointer (a real use-after-free fix) removed that
// accidental blur, so the flag now sticks for good.

import React, { useState, useCallback } from "react"
import { describe, test, expect, getText } from "./framework"
import { View, Text, TextInput, Pressable } from "magerie-react"
import { ThemeProvider } from "../src/theme"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider, useShortcut, useIsTextInputFocused } from "../src/keybindings"
import { mountTestHarness, advanceFrames, click, pressKey, getElement, elementExists, stubNative, withMockTimers } from "./framework"

declare const magerie: {
    setFocusByTestId: (testId: string) => boolean
    getFocusedTestId: () => string | undefined
    findElementByTestId: (testId: string) => unknown
}

let bPresses = 0

function Inner() {
    const [showInput, setShowInput] = useState(true)
    const [value, setValue] = useState("")
    const textInputFocused = useIsTextInputFocused()

    // Stand-in for a board shortcut like Brush ("B"). Printable, so it is
    // suppressed while a text input is focused — exactly the family the bug
    // leaves dead.
    useShortcut("b", useCallback(() => { bPresses++ }, []), { scope: "app" })

    return (
        <View testID="tif-root" style={{ flex: 1, padding: 20 }}>
            <Text testID="tif-flag">{String(textInputFocused)}</Text>

            {/* Non-focusable Pressable: clicking it does NOT move native focus,
                so toggling the input off mirrors Enter closing the Omni menu
                (the focused search box unmounts with no intervening blur). */}
            <Pressable testID="tif-toggle" onPress={() => setShowInput(s => !s)}>
                <Text>Toggle</Text>
            </Pressable>

            {showInput && (
                <TextInput
                    testID="tif-input"
                    value={value}
                    onChangeText={setValue}
                    style={{ width: 120, height: 24 }}
                />
            )}
        </View>
    )
}

const testRegistry = new CommandRegistry<{ timestamp: number }>()

function Harness() {
    const getContext = useCallback(() => ({ timestamp: 0 }), [])
    return (
        <ThemeProvider>
            <CommandProvider getContext={getContext} registry={testRegistry}>
                <KeybindingsProvider>
                    <Inner />
                </KeybindingsProvider>
            </CommandProvider>
        </ThemeProvider>
    )
}

describe("TextInput focus flag on unmount", () => {
    test("isTextInputFocused clears when a focused TextInput unmounts", () => {
        bPresses = 0
        mountTestHarness(<Harness />)
        advanceFrames(3) // let the global key handler effect register

        // Focus the input the way OmniMenu focuses omni-search.
        magerie.setFocusByTestId("tif-input")
        advanceFrames(2)
        expect(getText("tif-flag")).toBe("true")

        // Sanity: while the input is focused, the printable "b" shortcut is
        // correctly suppressed.
        pressKey("b", "KeyB")
        advanceFrames(1)
        expect(bPresses).toBe(0)

        // Unmount the focused input without moving focus first.
        click("tif-toggle")
        advanceFrames(2)
        expect(elementExists("tif-input")).toBe(false)

        // No text input is focused now: the flag must be false and "b" must
        // reach the shortcut. The regression leaves the flag stuck true, so
        // both of these fail.
        expect(getText("tif-flag")).toBe("false")
        pressKey("b", "KeyB")
        advanceFrames(1)
        expect(bPresses).toBe(1)
    })
})

// Focus applies `selection` from a timer that looks its input up by testID.
// EditableLabel swaps its TextInput for a Text under the same testID when a
// rename commits, so a timer still pending then found the Text and called
// setSelection on it: "Timer callback error: TypeError: not a function" (#1047).
function SwapOnCommit() {
    const [editing, setEditing] = useState(true)
    return (
        <View testID="tift-root" style={{ flex: 1, padding: 20 }}>
            <Pressable testID="tift-commit" onPress={() => setEditing(false)}>
                <Text>Commit</Text>
            </Pressable>
            {editing
                ? <TextInput testID="tift-label" value="Name" selection={{ start: 0, end: 4 }} style={{ width: 120, height: 24 }} />
                : <Text testID="tift-label">Name</Text>}
        </View>
    )
}

describe("TextInput focus timer on unmount (#1047)", () => {
    test("a focus timer still pending when its input unmounts never runs", () => {
        const lookedUp: string[] = []
        const find = magerie.findElementByTestId
        stubNative(magerie, "findElementByTestId", (id: string) => {
            lookedUp.push(id)
            return find(id)
        })
        withMockTimers(timers => {
            // Liveness: with the input still mounted, focus's timer looks it up.
            mountTestHarness(<SwapOnCommit />)
            expect(magerie.setFocusByTestId("tift-label")).toBe(true)
            lookedUp.length = 0
            timers.fireAll()
            expect(lookedUp).toContain("tift-label")

            // The rename commits before the timer fires.
            mountTestHarness(<SwapOnCommit />)
            expect(magerie.setFocusByTestId("tift-label")).toBe(true)
            click("tift-commit")
            expect(getText("tift-label")).toBe("Name")
            lookedUp.length = 0
            timers.fireAll()
            expect(lookedUp).not.toContain("tift-label")
        })
    })
})

// An autoFocus input focuses itself from a 0 ms timer. A dialog that closes
// before that timer fires (a quick Escape) must not have its input take focus
// afterwards: here a later input under the same testID would take it from the
// board. The timer went with nothing and stayed pending into the next test's
// clock (#897).
function AutoFocusInput() {
    return (
        <View testID="tiaf-root" style={{ flex: 1, padding: 20 }}>
            <TextInput testID="tiaf-input" autoFocus value="" style={{ width: 120, height: 24 }} />
        </View>
    )
}

function LaterInputs() {
    return (
        <View testID="tiaf-root-later" style={{ flex: 1, padding: 20 }}>
            <TextInput testID="tiaf-other" value="" style={{ width: 120, height: 24 }} />
            <TextInput testID="tiaf-input" value="" style={{ width: 120, height: 24 }} />
        </View>
    )
}

describe("TextInput autoFocus timer on unmount (#897)", () => {
    test("an autoFocus input that unmounts before its timer fires takes no focus and leaves no timer", () => {
        withMockTimers(timers => {
            // Liveness: mounted, the timer focuses the input.
            mountTestHarness(<AutoFocusInput />)
            timers.fireAll()
            expect(magerie.getFocusedTestId()).toBe("tiaf-input")

            // Unmounted before the timer fires.
            mountTestHarness(<AutoFocusInput />)
            const armed = timers.pending
            mountTestHarness(<LaterInputs />)
            expect(magerie.setFocusByTestId("tiaf-other")).toBe(true)
            const left = timers.pending
            timers.fireAll()
            expect(`armed: ${armed > 0}, left: ${left}, focus: ${magerie.getFocusedTestId()}`).toBe("armed: true, left: 0, focus: tiaf-other")
        })
    })
})
