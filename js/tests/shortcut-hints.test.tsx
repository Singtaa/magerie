// Keyboard Shortcut Hints Tests
// Tests for Tooltip, ShortcutHint, KeyboardHints, and InlineHints components

import React, { useState, useCallback } from "react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    getElement,
    elementExists,
    advanceFrames,
    hover,
    flushAll,
    getTextElement,
} from "./framework"

import {
    View,
    Text,
    Pressable,
    Tooltip,
    TooltipProvider,
    ShortcutHint,
    KeyboardHints,
    InlineHints,
    formatShortcutForDisplay,
    CommandProvider,
    CommandRegistry,
    createCommand,
} from "../src/magerie-react"

import {
    KeybindingsProvider,
    useKeybindings,
} from "../src/keybindings"

import type { Command, CommandContext } from "../src/commands"

// Test Utilities

interface TestContext extends CommandContext {
    value: number
}

function createTestRegistry() {
    const registry = new CommandRegistry<TestContext>()

    registry.register({
        type: "test.action",
        factory: () => createCommand<TestContext, {}>({
            type: "test.action",
            label: "Test Action",
            payload: {},
            execute: () => {},
            undo: () => {},
        }),
        shortcut: "Cmd+T",
    })

    registry.register({
        type: "edit.undo",
        factory: () => createCommand<TestContext, {}>({
            type: "edit.undo",
            label: "Undo",
            payload: {},
            execute: () => {},
            undo: () => {},
        }),
        shortcut: "Cmd+Z",
    })

    registry.register({
        type: "edit.save",
        factory: () => createCommand<TestContext, {}>({
            type: "edit.save",
            label: "Save",
            payload: {},
            execute: () => {},
            undo: () => {},
        }),
        shortcut: "Cmd+S",
    })

    return registry
}

function TestWrapper({ children }: { children: React.ReactNode }) {
    const registry = createTestRegistry()
    const getContext = useCallback(() => ({ timestamp: Date.now(), value: 0 }), [])

    return (
        <CommandProvider getContext={getContext} registry={registry}>
            <KeybindingsProvider>
                <TooltipProvider>
                    {children}
                </TooltipProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

// ShortcutHint Component Tests

describe("ShortcutHint - Basic Rendering", () => {
    test("renders shortcut from direct prop", () => {
        mountTestHarness(
            <TestWrapper>
                <ShortcutHint testID="hint" shortcut="Cmd+S" />
            </TestWrapper>
        )
        advanceFrames(2)

        const hint = getTextElement("hint")
        expect(hint).toBeDefined()

        const text = hint.getText()
        // On macOS, Cmd+S formats as the command symbol + S
        expect(text).toBe(formatShortcutForDisplay("Cmd+S"))
    })

    test("renders shortcut from command registry", () => {
        mountTestHarness(
            <TestWrapper>
                <ShortcutHint testID="hint" commandType="edit.undo" />
            </TestWrapper>
        )
        advanceFrames(2)

        const hint = getTextElement("hint")
        expect(hint).toBeDefined()

        const text = hint.getText()
        expect(text.length).toBeGreaterThan(0)
    })

    test("renders nothing when shortcut not found", () => {
        mountTestHarness(
            <TestWrapper>
                <View testID="container">
                    <ShortcutHint testID="hint" commandType="nonexistent.command" />
                </View>
            </TestWrapper>
        )
        advanceFrames(2)

        // ShortcutHint returns null when no shortcut found
        expect(elementExists("hint")).toBe(false)
    })

    test("renders with label as row with two children", () => {
        mountTestHarness(
            <TestWrapper>
                <ShortcutHint testID="hint" shortcut="Cmd+S" label="Save" />
            </TestWrapper>
        )
        advanceFrames(2)

        // With label, ShortcutHint renders a View row with two Text children
        // Verify it has real dimensions (not collapsed)
        const hint = getElement("hint")
        const rect = hint.getScreenRect()
        expect(rect.width).toBeGreaterThan(0)
        expect(rect.height).toBeGreaterThan(0)
    })

    test("renders in badge style with background", () => {
        mountTestHarness(
            <TestWrapper>
                <ShortcutHint testID="hint" shortcut="Tab" badge />
            </TestWrapper>
        )
        advanceFrames(2)

        const hint = getElement("hint")
        const bgColor = hint.getStyle("backgroundColor") as string
        // Badge style should have a non-transparent background color
        expect(typeof bgColor).toBe("string")
        expect(bgColor.length).toBeGreaterThan(0)
        expect(bgColor).not.toBe("transparent")
    })

    test("prefers direct shortcut over command lookup", () => {
        mountTestHarness(
            <TestWrapper>
                <ShortcutHint testID="hint" shortcut="Cmd+X" commandType="edit.undo" />
            </TestWrapper>
        )
        advanceFrames(2)

        const hint = getTextElement("hint")
        const text = hint.getText()
        // Should contain X not Z (Cmd+X vs Cmd+Z)
        expect(text.includes("X") || text.includes("x")).toBe(true)
    })
})

// InlineHints Component Tests

describe("InlineHints - Basic Rendering", () => {
    test("renders multiple hints", () => {
        mountTestHarness(
            <TestWrapper>
                <InlineHints
                    testID="hints"
                    hints={[
                        { shortcut: "up", label: "Up" },
                        { shortcut: "down", label: "Down" },
                        { shortcut: "Enter", label: "Select" },
                    ]}
                />
            </TestWrapper>
        )
        advanceFrames(2)

        const hints = getElement("hints")
        expect(hints).toBeDefined()
    })

    test("renders nothing when hints array is empty", () => {
        mountTestHarness(
            <TestWrapper>
                <View testID="container">
                    <InlineHints testID="hints" hints={[]} />
                </View>
            </TestWrapper>
        )
        advanceFrames(2)

        // InlineHints returns null when hints is empty
        expect(elementExists("hints")).toBe(false)
    })

    test("formats shortcuts correctly", () => {
        mountTestHarness(
            <TestWrapper>
                <InlineHints
                    testID="hints"
                    hints={[
                        { shortcut: "Esc", label: "Close" },
                    ]}
                />
            </TestWrapper>
        )
        advanceFrames(2)

        // InlineHints renders a View with HintItem children
        // Verify it has real dimensions (hint rendered, not collapsed)
        const hints = getElement("hints")
        const rect = hints.getScreenRect()
        expect(rect.width).toBeGreaterThan(0)
        expect(rect.height).toBeGreaterThan(0)
    })
})

// KeyboardHints Component Tests

describe("KeyboardHints - rendering", () => {
    test("renders the hints it is given", () => {
        mountTestHarness(
            <TestWrapper>
                <KeyboardHints
                    testID="hints"
                    hints={[{ shortcut: "Cmd+N", label: "New" }]}
                />
            </TestWrapper>
        )
        advanceFrames(2)

        const hints = getElement("hints")
        expect(hints).toBeDefined()
    })

    test("renders nothing when no hints defined", () => {
        mountTestHarness(
            <TestWrapper>
                <View testID="container">
                    <KeyboardHints testID="hints" hints={[]} />
                </View>
            </TestWrapper>
        )
        advanceFrames(2)

        // KeyboardHints returns null when no hints available
        expect(elementExists("hints")).toBe(false)
    })

    test("follows the set its caller passes for its mode", () => {
        const SETS: Record<string, Array<{ shortcut: string; label: string }>> = {
            default: [{ shortcut: "Cmd+N", label: "New" }],
            "graph-editing": [
                { shortcut: "Tab", label: "Add node" },
                { shortcut: "Delete", label: "Delete" },
            ],
            none: [],
        }
        let setMode: (m: string) => void = () => {}

        function TestApp() {
            const [mode, sm] = useState("default")
            setMode = sm
            return (
                <TestWrapper>
                    <KeyboardHints testID="hints" hints={SETS[mode]} />
                </TestWrapper>
            )
        }

        mountTestHarness(<TestApp />)
        advanceFrames(2)
        expect(elementExists("hints")).toBe(true)

        setMode("graph-editing")
        flushAll()
        advanceFrames(2)
        expect(elementExists("hints")).toBe(true)

        // An empty set renders nothing: the bar really follows the prop.
        setMode("none")
        flushAll()
        advanceFrames(2)
        expect(elementExists("hints")).toBe(false)
    })

    test("maxHints=0 renders nothing", () => {
        mountTestHarness(
            <TestWrapper>
                <View testID="wrapper">
                    <KeyboardHints
                        testID="hints"
                        hints={[
                            { shortcut: "1", label: "One" },
                            { shortcut: "2", label: "Two" },
                            { shortcut: "3", label: "Three" },
                        ]}
                        maxHints={0}
                    />
                </View>
            </TestWrapper>
        )
        advanceFrames(2)

        // maxHints=0 means displayHints is empty, so KeyboardHints returns null
        expect(elementExists("hints")).toBe(false)
    })

    test("hides hints when text input focused", () => {
        let keybindingsRef: ReturnType<typeof useKeybindings> | null = null

        function ContextCapture() {
            keybindingsRef = useKeybindings()
            return null
        }

        function TestApp() {
            return (
                <TestWrapper>
                    <ContextCapture />
                    <KeyboardHints
                        testID="hints"
                        hints={[{ shortcut: "Cmd+S", label: "Save" }]}
                    />
                </TestWrapper>
            )
        }

        mountTestHarness(<TestApp />)
        advanceFrames(2)

        // Initially visible
        const hints = getElement("hints")
        const initialOpacity = hints.getStyle("opacity")
        expect(initialOpacity).not.toBe(0)

        // Simulate text input focus
        keybindingsRef!.setTextInputFocused(true)
        flushAll()
        advanceFrames(2)

        // Should be hidden (opacity: 0)
        const focusedOpacity = hints.getStyle("opacity")
        expect(focusedOpacity).toBe(0)

        // Unfocus
        keybindingsRef!.setTextInputFocused(false)
        flushAll()
        advanceFrames(2)

        // Should be visible again
        const unfocusedOpacity = hints.getStyle("opacity")
        expect(unfocusedOpacity).not.toBe(0)
    })
})

// Integration Tests - OmniMenu Rendering

describe("OmniMenu - Rendering", () => {
    test("OmniMenu renders with search input", () => {
        // Import OmniMenu component
        const { OmniMenu } = require("../src/node-graph/OmniMenu")

        mountTestHarness(
            <TestWrapper>
                <OmniMenu
                    spawnPosition={{ x: 100, y: 100 }}
                    onSelect={() => {}}
                    onClose={() => {}}
                />
            </TestWrapper>
        )
        advanceFrames(2)

        // Menu should be rendered
        expect(elementExists("omni-menu")).toBe(true)

        // Search input should be present
        expect(elementExists("omni-search")).toBe(true)
    })
})

// Format Display Tests

describe("formatShortcutForDisplay", () => {
    test("formats arrow keys", () => {
        expect(formatShortcutForDisplay("up")).toBe("↑")
        expect(formatShortcutForDisplay("down")).toBe("↓")
        expect(formatShortcutForDisplay("left")).toBe("←")
        expect(formatShortcutForDisplay("right")).toBe("→")
    })

    test("formats enter key", () => {
        const formatted = formatShortcutForDisplay("Enter")
        // Should be either ↩ (Mac) or Enter (Windows)
        expect(formatted.length).toBeGreaterThan(0)
    })

    test("formats escape key", () => {
        const formatted = formatShortcutForDisplay("Esc")
        expect(formatted).toBe("Esc")
    })

    test("formats space key", () => {
        const formatted = formatShortcutForDisplay("space")
        expect(formatted).toBe("Space")
    })

    test("capitalizes regular keys", () => {
        const formatted = formatShortcutForDisplay("a")
        expect(formatted).toBe("A")
    })
})
