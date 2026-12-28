// Keybindings System Tests
// Tests for shortcut parsing, normalization, and keybinding functionality

import React, { useState, useCallback, useEffect } from "react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    getElement,
    advanceFrames,
    primaryKeyFlag,
} from "./framework"

import {
    normalizeShortcut,
    parseKeyboardEvent,
    buildShortcutString,
    formatShortcutForDisplay,
    shortcutsConflict,
    isPrintableKeyEvent,
    parseShortcutString,
} from "../src/keybindings"

import type { NativeKeyboardEvent, ParsedShortcut } from "../src/keybindings/types"

import {
    CommandProvider,
    CommandRegistry,
    createCommand,
    getCommandRegistry,
} from "../src/commands"

import type { Command, CommandContext } from "../src/commands"

import {
    KeybindingsProvider,
    useKeybindings,
    useScope,
    useCommandShortcut,
} from "../src/keybindings"

import { View, Text, TextInput } from "../src/components"

// Test Utilities

function createMockKeyboardEvent(options: {
    key: string
    code?: string
    shiftKey?: boolean
    ctrlKey?: boolean
    altKey?: boolean
    metaKey?: boolean
    repeat?: boolean
}): NativeKeyboardEvent {
    let prevented = false
    let stopped = false
    return {
        key: options.key,
        code: options.code ?? options.key,
        shiftKey: options.shiftKey ?? false,
        ctrlKey: options.ctrlKey ?? false,
        altKey: options.altKey ?? false,
        metaKey: options.metaKey ?? false,
        repeat: options.repeat ?? false,
        preventDefault: () => { prevented = true },
        stopPropagation: () => { stopped = true },
    }
}

// Shortcut Parsing Tests

describe("Keybindings - normalizeShortcut", () => {
    test("normalizes basic shortcuts", () => {
        expect(normalizeShortcut("Cmd+Z")).toBe("cmd+z")
        expect(normalizeShortcut("cmd+z")).toBe("cmd+z")
        expect(normalizeShortcut("CMD+Z")).toBe("cmd+z")
    })

    test("normalizes Meta to Cmd", () => {
        expect(normalizeShortcut("Meta+Z")).toBe("cmd+z")
        expect(normalizeShortcut("meta+z")).toBe("cmd+z")
    })

    test("normalizes Command to Cmd", () => {
        expect(normalizeShortcut("Command+Z")).toBe("cmd+z")
        expect(normalizeShortcut("command+z")).toBe("cmd+z")
    })

    test("normalizes Control to Ctrl", () => {
        expect(normalizeShortcut("Control+Z")).toBe("ctrl+z")
        expect(normalizeShortcut("control+z")).toBe("ctrl+z")
        expect(normalizeShortcut("Ctrl+Z")).toBe("ctrl+z")
    })

    test("normalizes Option to Alt", () => {
        expect(normalizeShortcut("Option+Z")).toBe("alt+z")
        expect(normalizeShortcut("option+z")).toBe("alt+z")
        expect(normalizeShortcut("Alt+Z")).toBe("alt+z")
    })

    test("sorts modifiers alphabetically", () => {
        expect(normalizeShortcut("Shift+Cmd+Z")).toBe("cmd+shift+z")
        expect(normalizeShortcut("Cmd+Shift+Z")).toBe("cmd+shift+z")
        expect(normalizeShortcut("Alt+Ctrl+Shift+A")).toBe("alt+ctrl+shift+a")
    })

    test("handles complex shortcuts", () => {
        expect(normalizeShortcut("Cmd+Shift+Alt+K")).toBe("alt+cmd+shift+k")
        expect(normalizeShortcut("Ctrl+Shift+Enter")).toBe("ctrl+shift+enter")
    })

    test("deduplicates equivalent modifiers", () => {
        expect(normalizeShortcut("Alt+Option+X")).toBe("alt+x")
        expect(normalizeShortcut("Cmd+Meta+Z")).toBe("cmd+z")
    })
})

describe("Keybindings - parseKeyboardEvent", () => {
    test("parses basic key", () => {
        const event = createMockKeyboardEvent({ key: "z" })
        const parsed = parseKeyboardEvent(event)
        expect(parsed.key).toBe("z")
        expect(parsed.modifiers.cmd).toBe(false)
        expect(parsed.modifiers.shift).toBe(false)
    })

    test("parses key with modifiers", () => {
        const event = createMockKeyboardEvent({ key: "z", ...primaryKeyFlag(), shiftKey: true })
        const parsed = parseKeyboardEvent(event)
        expect(parsed.key).toBe("z")
        expect(parsed.modifiers.cmd).toBe(true)
        expect(parsed.modifiers.shift).toBe(true)
    })

    test("normalizes arrow keys", () => {
        const up = parseKeyboardEvent(createMockKeyboardEvent({ key: "ArrowUp" }))
        const down = parseKeyboardEvent(createMockKeyboardEvent({ key: "ArrowDown" }))
        const left = parseKeyboardEvent(createMockKeyboardEvent({ key: "ArrowLeft" }))
        const right = parseKeyboardEvent(createMockKeyboardEvent({ key: "ArrowRight" }))

        expect(up.key).toBe("up")
        expect(down.key).toBe("down")
        expect(left.key).toBe("left")
        expect(right.key).toBe("right")
    })

    test("normalizes space key", () => {
        const event = createMockKeyboardEvent({ key: " " })
        const parsed = parseKeyboardEvent(event)
        expect(parsed.key).toBe("space")
    })

    test("normalizes escape key", () => {
        const event = createMockKeyboardEvent({ key: "Escape" })
        const parsed = parseKeyboardEvent(event)
        expect(parsed.key).toBe("esc")
    })

    test("a dead key with Cmd (Ctrl on Windows) is read from its physical code, as with Shift or Alt", () => {
        // Where ' is a dead key (US-International), the key arrives unnamed:
        // "Unidentified" from the Windows host, "Dead" from a browser.
        for (const key of ["Unidentified", "Dead"]) {
            const parsed = parseKeyboardEvent(createMockKeyboardEvent({ key, code: "Quote", ...primaryKeyFlag() }))
            expect(parsed.key).toBe("'")
            expect(parsed.modifiers.cmd).toBe(true)
        }
        // A named key keeps its name: only an unnamed one falls back.
        expect(parseKeyboardEvent(createMockKeyboardEvent({ key: "a", code: "KeyQ", ...primaryKeyFlag() })).key).toBe("a")
    })

    test("a letter key on a non-Latin layout is read from its code", () => {
        // Cyrillic, Greek and Hebrew: the F key types a letter no binding names.
        for (const key of ["а", "φ", "כ"]) expect(parseKeyboardEvent(createMockKeyboardEvent({ key, code: "KeyF" })).key).toBe("f")
        const cmdA = parseKeyboardEvent(createMockKeyboardEvent({ key: "ф", code: "KeyA", ...primaryKeyFlag() }))
        expect(cmdA.key).toBe("a")
        expect(cmdA.modifiers.cmd).toBe(true)
    })

    test("a Latin letter follows the layout", () => {
        // Dvorak's U sits where QWERTY's F is; AZERTY's A where Q is.
        expect(parseKeyboardEvent(createMockKeyboardEvent({ key: "u", code: "KeyF" })).key).toBe("u")
        expect(parseKeyboardEvent(createMockKeyboardEvent({ key: "a", code: "KeyQ" })).key).toBe("a")
        // With Shift or Alt too: AZERTY's Shift+A is Shift+A, not the Q
        // key's place; Option+F on a Mac (ƒ) is still read from its code.
        const shiftA = parseKeyboardEvent(createMockKeyboardEvent({ key: "A", code: "KeyQ", shiftKey: true }))
        expect(shiftA.key).toBe("a")
        expect(shiftA.modifiers.shift).toBe(true)
        expect(parseKeyboardEvent(createMockKeyboardEvent({ key: "U", code: "KeyF", shiftKey: true, ...primaryKeyFlag() })).key).toBe("u")
        expect(parseKeyboardEvent(createMockKeyboardEvent({ key: "ƒ", code: "KeyF", altKey: true })).key).toBe("f")
        // A non-Latin key off the letter rows keeps its own name.
        expect(parseKeyboardEvent(createMockKeyboardEvent({ key: "ö", code: "Semicolon" })).key).toBe("ö")
    })

    test("full-width punctuation on a punctuation key is read from its code (#1112)", () => {
        // Pinyin's layout: [ and ] type 【 and 】, the backslash 、, the period 。.
        const pinyin: [string, string, string][] = [["【", "BracketLeft", "["], ["】", "BracketRight", "]"], ["、", "Backslash", "\\"], ["。", "Period", "."]]
        for (const [key, code, want] of pinyin) expect(parseKeyboardEvent(createMockKeyboardEvent({ key, code })).key).toBe(want)
        // A letter there still follows the layout: German's [ key types ü.
        expect(parseKeyboardEvent(createMockKeyboardEvent({ key: "ü", code: "BracketLeft" })).key).toBe("ü")
        // So does an ASCII character on another layout's key (AZERTY's ] key types $).
        expect(parseKeyboardEvent(createMockKeyboardEvent({ key: "$", code: "BracketRight" })).key).toBe("$")
    })

    test("the number row is read from its code on every layout", () => {
        // AZERTY: the unshifted 1 and 2 keys type & and é.
        expect(parseKeyboardEvent(createMockKeyboardEvent({ key: "&", code: "Digit1" })).key).toBe("1")
        expect(parseKeyboardEvent(createMockKeyboardEvent({ key: "é", code: "Digit2", ...primaryKeyFlag() })).key).toBe("2")
        // Shift and the 1 key is Shift+1 on every layout, the digit it types or not.
        const shifted = parseKeyboardEvent(createMockKeyboardEvent({ key: "1", code: "Digit1", shiftKey: true }))
        expect(shifted.key).toBe("1")
        expect(shifted.modifiers.shift).toBe(true)
        // The keypad's digits keep their own name.
        expect(parseKeyboardEvent(createMockKeyboardEvent({ key: "3", code: "Numpad3" })).key).toBe("3")
    })
})

describe("Keybindings - buildShortcutString", () => {
    test("builds from parsed shortcut", () => {
        const parsed: ParsedShortcut = {
            key: "z",
            modifiers: { cmd: true, ctrl: false, alt: false, shift: false },
        }
        expect(buildShortcutString(parsed)).toBe("cmd+z")
    })

    test("orders modifiers alphabetically", () => {
        const parsed: ParsedShortcut = {
            key: "k",
            modifiers: { cmd: true, ctrl: false, alt: true, shift: true },
        }
        expect(buildShortcutString(parsed)).toBe("alt+cmd+shift+k")
    })

    test("handles no modifiers", () => {
        const parsed: ParsedShortcut = {
            key: "enter",
            modifiers: { cmd: false, ctrl: false, alt: false, shift: false },
        }
        expect(buildShortcutString(parsed)).toBe("enter")
    })
})

describe("Keybindings - shortcutsConflict", () => {
    test("detects identical shortcuts", () => {
        expect(shortcutsConflict("Cmd+Z", "cmd+z")).toBe(true)
        expect(shortcutsConflict("Meta+Z", "Cmd+Z")).toBe(true)
    })

    test("detects non-conflicting shortcuts", () => {
        expect(shortcutsConflict("Cmd+Z", "Cmd+X")).toBe(false)
        expect(shortcutsConflict("Cmd+Z", "Cmd+Shift+Z")).toBe(false)
    })
})

describe("Keybindings - isPrintableKeyEvent", () => {
    test("identifies printable characters", () => {
        const a = parseKeyboardEvent(createMockKeyboardEvent({ key: "a" }))
        const space = parseKeyboardEvent(createMockKeyboardEvent({ key: " " }))
        const one = parseKeyboardEvent(createMockKeyboardEvent({ key: "1" }))

        expect(isPrintableKeyEvent(a)).toBe(true)
        expect(isPrintableKeyEvent(space)).toBe(true)
        expect(isPrintableKeyEvent(one)).toBe(true)
    })

    test("identifies non-printable with modifiers", () => {
        const cmdA = parseKeyboardEvent(createMockKeyboardEvent({ key: "a", metaKey: true }))   // bare Meta: Meta+A, beside Ctrl+A and Alt+A
        const ctrlA = parseKeyboardEvent(createMockKeyboardEvent({ key: "a", ctrlKey: true }))
        const altA = parseKeyboardEvent(createMockKeyboardEvent({ key: "a", altKey: true }))

        expect(isPrintableKeyEvent(cmdA)).toBe(false)
        expect(isPrintableKeyEvent(ctrlA)).toBe(false)
        expect(isPrintableKeyEvent(altA)).toBe(false)
    })

    test("allows shift for printable characters", () => {
        const shiftA = parseKeyboardEvent(createMockKeyboardEvent({ key: "A", shiftKey: true }))
        expect(isPrintableKeyEvent(shiftA)).toBe(true)
    })

    test("identifies non-printable keys", () => {
        const enter = parseKeyboardEvent(createMockKeyboardEvent({ key: "Enter" }))
        const tab = parseKeyboardEvent(createMockKeyboardEvent({ key: "Tab" }))

        expect(isPrintableKeyEvent(enter)).toBe(false)
        expect(isPrintableKeyEvent(tab)).toBe(false)
    })
})

describe("Keybindings - parseShortcutString", () => {
    test("parses simple shortcuts", () => {
        const parsed = parseShortcutString("Cmd+Z")
        expect(parsed.key).toBe("z")
        expect(parsed.modifiers.cmd).toBe(true)
        expect(parsed.modifiers.shift).toBe(false)
    })

    test("parses complex shortcuts", () => {
        const parsed = parseShortcutString("Cmd+Shift+Alt+K")
        expect(parsed.key).toBe("k")
        expect(parsed.modifiers.cmd).toBe(true)
        expect(parsed.modifiers.shift).toBe(true)
        expect(parsed.modifiers.alt).toBe(true)
        expect(parsed.modifiers.ctrl).toBe(false)
    })
})

// Integration Tests

interface TestAppContext extends CommandContext {
    counter: number
}

describe("Keybindings - Provider Integration", () => {
    let testRegistry: CommandRegistry<TestAppContext>
    let contextRef: { current: TestAppContext }

    beforeEach(() => {
        // Create fresh registry for each test
        testRegistry = new CommandRegistry<TestAppContext>()
        contextRef = { current: { timestamp: Date.now(), counter: 0 } }
    })

    function createIncrementCommand(): Command<TestAppContext> {
        return createCommand<TestAppContext, { prevValue: number }>({
            type: "counter.increment",
            label: "Increment Counter",
            payload: { prevValue: contextRef.current.counter },
            execute: (ctx) => {
                ctx.counter += 1
            },
            undo: (ctx, payload) => {
                ctx.counter = payload.prevValue
            },
        })
    }

    test("renders without errors", () => {
        testRegistry.register({
            type: "counter.increment",
            factory: () => createIncrementCommand(),
            shortcut: "Cmd+I",
        })

        function TestApp() {
            const getContext = useCallback(() => contextRef.current, [])

            return (
                <CommandProvider getContext={getContext} registry={testRegistry}>
                    <KeybindingsProvider>
                        <View testID="container">
                            <Text testID="counter">Counter: {contextRef.current.counter}</Text>
                        </View>
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }

        mountTestHarness(<TestApp />)
        advanceFrames(2)

        const container = getElement("container")
        expect(container).toBeDefined()
    })

    test("useKeybindings returns context value", () => {
        let keybindingsValue: ReturnType<typeof useKeybindings> | null = null

        testRegistry.register({
            type: "test.command",
            factory: () => createIncrementCommand(),
            shortcut: "Cmd+T",
        })

        function Inspector() {
            keybindingsValue = useKeybindings()
            return <Text testID="inspector">Inspector</Text>
        }

        function TestApp() {
            const getContext = useCallback(() => contextRef.current, [])

            return (
                <CommandProvider getContext={getContext} registry={testRegistry}>
                    <KeybindingsProvider>
                        <Inspector />
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }

        mountTestHarness(<TestApp />)
        advanceFrames(2)

        expect(keybindingsValue).not.toBe(null)
        expect(typeof keybindingsValue!.pushScope).toBe("function")
        expect(typeof keybindingsValue!.getScopes).toBe("function")
        expect(typeof keybindingsValue!.setTextInputFocused).toBe("function")
    })

    test("scope management works", () => {
        let keybindingsValue: ReturnType<typeof useKeybindings> | null = null

        function Inspector() {
            keybindingsValue = useKeybindings()
            return <Text testID="inspector">Inspector</Text>
        }

        function TestApp() {
            const getContext = useCallback(() => contextRef.current, [])

            return (
                <CommandProvider getContext={getContext} registry={testRegistry}>
                    <KeybindingsProvider>
                        <Inspector />
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }

        mountTestHarness(<TestApp />)
        advanceFrames(2)

        // Initially no scopes pushed
        expect(keybindingsValue!.getScopes().length).toBe(0)

        const pop = keybindingsValue!.pushScope({ id: "overlay:graph-editing" })
        expect(keybindingsValue!.getScopes()).toContain("overlay:graph-editing")

        pop()
        expect(keybindingsValue!.getScopes()).not.toContain("overlay:graph-editing")
    })

    test("text input focus tracking works", () => {
        let keybindingsValue: ReturnType<typeof useKeybindings> | null = null

        function Inspector() {
            keybindingsValue = useKeybindings()
            return <Text testID="inspector">Inspector</Text>
        }

        function TestApp() {
            const getContext = useCallback(() => contextRef.current, [])

            return (
                <CommandProvider getContext={getContext} registry={testRegistry}>
                    <KeybindingsProvider>
                        <View>
                            <Inspector />
                            <TextInput testID="input" placeholder="Type here" />
                        </View>
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }

        mountTestHarness(<TestApp />)
        advanceFrames(2)

        // Initially not focused
        expect(keybindingsValue!.state.isTextInputFocused).toBe(false)

        // Focus the text input
        magerie.setFocusByTestId("input")
        magerie.flushLayout()
        advanceFrames(2)

        // Should now be focused and have the text scope
        expect(keybindingsValue!.state.isTextInputFocused).toBe(true)
        expect(keybindingsValue!.getScopes()).toContain("text")
    })

    test("useCommandShortcut returns correct shortcut", () => {
        let shortcut: string | undefined

        testRegistry.register({
            type: "edit.undo",
            factory: () => createIncrementCommand(),
            shortcut: "Cmd+Z",
        })

        function Inspector() {
            shortcut = useCommandShortcut("edit.undo")
            return <Text testID="inspector">Shortcut: {shortcut}</Text>
        }

        function TestApp() {
            const getContext = useCallback(() => contextRef.current, [])

            return (
                <CommandProvider getContext={getContext} registry={testRegistry}>
                    <KeybindingsProvider>
                        <Inspector />
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }

        mountTestHarness(<TestApp />)
        advanceFrames(2)

        expect(shortcut).toBe("Cmd+Z")
    })

    test("useScope hook pushes/pops a scope", () => {
        let keybindingsValue: ReturnType<typeof useKeybindings> | null = null
        let showEditor = true

        function GraphEditor() {
            useScope("overlay:graph-editing")
            return <Text testID="editor">Editor</Text>
        }

        function Inspector() {
            keybindingsValue = useKeybindings()
            return null
        }

        function TestApp() {
            const [show, setShow] = useState(true)
            showEditor = show

            const getContext = useCallback(() => contextRef.current, [])

            return (
                <CommandProvider getContext={getContext} registry={testRegistry}>
                    <KeybindingsProvider>
                        <Inspector />
                        {show && <GraphEditor />}
                        <View
                            testID="toggle"
                            onPress={() => setShow(!show)}
                        >
                            <Text>Toggle</Text>
                        </View>
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }

        mountTestHarness(<TestApp />)
        advanceFrames(2)

        // The scope should be pushed when GraphEditor mounts
        expect(keybindingsValue!.getScopes()).toContain("overlay:graph-editing")

        // Click toggle to unmount GraphEditor
        magerie.injectClickOnElement("toggle")
        magerie.flushLayout()
        advanceFrames(2)

        // And popped when GraphEditor unmounts
        expect(keybindingsValue!.getScopes()).not.toContain("overlay:graph-editing")
    })
})

// Display Formatting Tests

describe("Keybindings - formatShortcutForDisplay", () => {
    // Output is platform-specific: macOS returns compact glyphs, Windows
    // returns word forms ("Ctrl+Z", "Shift", "Enter"). Assertions branch
    // on magerie.platform so the suite runs green on both.
    const isMacPlatform = typeof magerie !== "undefined" && magerie.platform === "macos"

    test("formats Cmd modifier", () => {
        const formatted = formatShortcutForDisplay("Cmd+Z")
        // On macOS test runner, should be "⌘Z"
        expect(formatted).toBe(isMacPlatform ? "\u2318Z" : "Ctrl+Z")
    })

    test("formats multiple modifiers", () => {
        const formatted = formatShortcutForDisplay("Cmd+Shift+Z")
        // On macOS test runner, should be "⌘⇧Z"
        expect(formatted).toBe(isMacPlatform ? "\u2318\u21E7Z" : "Ctrl+Shift+Z")
    })

    test("formats special keys", () => {
        const enter = formatShortcutForDisplay("Enter")
        const backspace = formatShortcutForDisplay("Backspace")
        const tab = formatShortcutForDisplay("Tab")

        expect(enter).toBe(isMacPlatform ? "\u21A9" : "Enter")
        expect(backspace).toBe(isMacPlatform ? "\u232B" : "Backspace")
        expect(tab).toBe(isMacPlatform ? "\u21E5" : "Tab")
    })
})
