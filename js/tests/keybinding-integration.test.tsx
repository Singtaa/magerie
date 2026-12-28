// Test that KeybindingsProvider correctly intercepts key events

import React, { useCallback, useState, useRef } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, getText } from "./framework"
import { View, Text } from "magerie-react"
import { KeybindingsProvider, useScope, useShortcut } from "../src/keybindings"
import { CommandProvider, CommandRegistry } from "../src/commands"

const testRegistry = new CommandRegistry<{}>()

function ShortcutTestComponent() {
    const [deletePressCount, setDeletePressCount] = useState(0)
    const [fPressCount, setFPressCount] = useState(0)
    const callbackRef = useRef(0)

    // Test Delete shortcut
    useShortcut("Delete", useCallback(() => {
        callbackRef.current++
        setDeletePressCount(c => c + 1)
    }, []), { scope: "app" })

    // Test F shortcut
    useShortcut("F", useCallback(() => {
        setFPressCount(c => c + 1)
    }, []), { scope: "app" })

    return (
        <View testID="root" style={{ width: 400, height: 300 }}>
            <Text testID="delete-count">{deletePressCount}</Text>
            <Text testID="f-count">{fPressCount}</Text>
            <Text testID="callback-ref">{callbackRef.current}</Text>
        </View>
    )
}

function TestApp() {
    return (
        <CommandProvider getContext={() => ({})} registry={testRegistry}>
            <KeybindingsProvider>
                <ShortcutTestComponent />
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describe("KeybindingsProvider integration", () => {
    test("useShortcut callback is triggered by injected key", () => {
        mountTestHarness(<TestApp />)
        magerie.flushLayout()
        advanceFrames(3)

        // Initial state
        expect(getText("delete-count")).toBe("0")

        // Focus root element
        magerie.setFocusByTestId("root")

        magerie.injectKey("Delete", "Delete", {})
        magerie.flushLayout()
        advanceFrames(2)

        // Check if callback was triggered
        const count = getText("delete-count")
        if (count !== "1") {
            throw new Error(`Delete callback not triggered. Count: ${count}`)
        }
    })

    test("useShortcut works with letter key", () => {
        mountTestHarness(<TestApp />)
        magerie.flushLayout()
        advanceFrames(3)

        expect(getText("f-count")).toBe("0")

        // Focus and press F
        magerie.setFocusByTestId("root")
        magerie.injectKey("f", "KeyF", {})
        magerie.flushLayout()
        advanceFrames(2)

        const count = getText("f-count")
        if (count !== "1") {
            throw new Error(`F callback not triggered. Count: ${count}`)
        }
    })
})

// Test scope-restricted shortcuts
function ContextRestrictedComponent() {
    const [gPressCount, setGPressCount] = useState(0)

    useScope("overlay:test")

    // This shortcut only works while "overlay:test" is pushed
    useShortcut("G", useCallback(() => {
        setGPressCount(c => c + 1)
    }, []), { scope: "overlay:test" })

    return (
        <View testID="ctx-root" style={{ width: 400, height: 300 }}>
            <Text testID="g-count">{gPressCount}</Text>
        </View>
    )
}

function ContextTestApp() {
    return (
        <CommandProvider getContext={() => ({})} registry={testRegistry}>
            <KeybindingsProvider>
                <ContextRestrictedComponent />
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describe("Scope-restricted shortcuts", () => {
    test("a shortcut in a scope works while the scope is pushed", () => {
        mountTestHarness(<ContextTestApp />)
        magerie.flushLayout()
        advanceFrames(3)

        expect(getText("g-count")).toBe("0")

        // Focus and press G
        magerie.setFocusByTestId("ctx-root")
        magerie.injectKey("g", "KeyG", {})
        magerie.flushLayout()
        advanceFrames(2)

        const count = getText("g-count")
        if (count !== "1") {
            throw new Error(`G callback not triggered in its scope. Count: ${count}`)
        }
    })
})
