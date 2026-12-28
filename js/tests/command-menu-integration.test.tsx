// Command Menu Integration Tests
// Tests integration of context menu with command system

import React, { useState, useRef } from "react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    getElement,
    advanceFrames,
    getText,
} from "./framework"

import { View, Text, Pressable, ContextMenuProvider, useContextMenu, isCommandMenuItem } from "../src/components"
import type { PointerEvent } from "../src/styles"

import {
    CommandProvider,
    CommandRegistry,
    createCommand,
} from "../src/commands"

import type { CommandContext } from "../src/commands"

import { KeybindingsProvider } from "../src/keybindings"
import type { MenuItemOrSeparator, CommandMenuItem } from "../src/components/types"

// Test Context

interface TestContext extends CommandContext {
    counter: number
    lastCommand: string
}

// Tests - Type Guards

describe("CommandMenu - isCommandMenuItem type guard", () => {
    test("identifies CommandMenuItem", () => {
        const cmdItem: CommandMenuItem = { commandType: "test.foo" }
        expect(isCommandMenuItem(cmdItem)).toBe(true)
    })

    test("rejects regular MenuItem", () => {
        const menuItem = { label: "Test", onSelect: () => {} }
        expect(isCommandMenuItem(menuItem)).toBe(false)
    })

    test("rejects separator", () => {
        const separator = { separator: true as const }
        expect(isCommandMenuItem(separator)).toBe(false)
    })

    test("identifies CommandMenuItem with optional props", () => {
        const cmdItem: CommandMenuItem = {
            commandType: "test.foo",
            label: "Custom Label",
            disabled: true,
            payload: { key: "value" },
        }
        expect(isCommandMenuItem(cmdItem)).toBe(true)
    })
})

// Tests - Basic CommandMenuItem Integration

describe("CommandMenu - Basic integration", () => {
    test("menu opens with command items", () => {
        // Create test registry
        const testRegistry = new CommandRegistry<TestContext>()
        testRegistry.register({
            type: "test.action",
            shortcut: "Cmd+T",
            factory: (json) => createCommand<TestContext, {}>({
                type: json.type,
                label: json.label,
                payload: {},
                execute: (ctx) => { ctx.lastCommand = "action" },
                undo: (ctx) => { ctx.lastCommand = "" },
            }),
        })

        const contextRef = { current: { timestamp: Date.now(), counter: 0, lastCommand: "" } }
        const getContext = () => contextRef.current

        function TestContent() {
            const { openContextMenu } = useContextMenu()

            const handleRightClick = (e: PointerEvent) => {
                if (e.button === 2) {
                    const items: MenuItemOrSeparator[] = [
                        { commandType: "test.action" },
                        { label: "Regular", onSelect: () => {} },
                    ]
                    openContextMenu(items, { x: e.x, y: e.y })
                }
            }

            return (
                <View testID="test-harness" style={{ flex: 1 }}>
                    <Pressable testID="target" onPointerDown={handleRightClick} style={{ width: 100, height: 100, backgroundColor: "#333" }}>
                        <Text style={{ color: "#fff" }}>Click</Text>
                    </Pressable>
                </View>
            )
        }

        function TestHarness() {
            return (
                <CommandProvider getContext={getContext} registry={testRegistry}>
                    <KeybindingsProvider>
                        <ContextMenuProvider>
                            <TestContent />
                        </ContextMenuProvider>
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }

        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        // Open menu
        const target = getElement("target")
        const rect = target.getScreenRect()
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // Menu should open with both items
        const menu = magerie.findElementByTestId("context-menu")
        expect(menu).toBeDefined()

        const item0 = magerie.findElementByTestId("context-menu-item-0")
        const item1 = magerie.findElementByTestId("context-menu-item-1")
        expect(item0).toBeDefined()
        expect(item1).toBeDefined()
    })

    test("clicking command item executes command", () => {
        // Create test registry
        const testRegistry = new CommandRegistry<TestContext>()
        testRegistry.register({
            type: "test.action",
            factory: (json) => createCommand<TestContext, {}>({
                type: json.type,
                label: json.label,
                payload: {},
                execute: (ctx) => { ctx.lastCommand = "executed" },
                undo: (ctx) => { ctx.lastCommand = "" },
            }),
        })

        const contextRef = { current: { timestamp: Date.now(), counter: 0, lastCommand: "" } }
        const getContext = () => contextRef.current

        function TestContent() {
            const { openContextMenu } = useContextMenu()
            const [, setRender] = useState(0)

            const handleRightClick = (e: PointerEvent) => {
                if (e.button === 2) {
                    openContextMenu([{ commandType: "test.action" }], { x: e.x, y: e.y })
                }
            }

            return (
                <View testID="test-harness" style={{ flex: 1 }}>
                    <Pressable testID="target" onPointerDown={handleRightClick} style={{ width: 100, height: 100, backgroundColor: "#333" }}>
                        <Text style={{ color: "#fff" }}>Click</Text>
                    </Pressable>
                    <Pressable testID="update" onPress={() => setRender(r => r + 1)} style={{ width: 50, height: 30, backgroundColor: "#555" }}>
                        <Text style={{ color: "#fff" }}>Update</Text>
                    </Pressable>
                    <Text testID="result" style={{ color: "#fff" }}>{contextRef.current.lastCommand}</Text>
                </View>
            )
        }

        function TestHarness() {
            return (
                <CommandProvider getContext={getContext} registry={testRegistry}>
                    <KeybindingsProvider>
                        <ContextMenuProvider>
                            <TestContent />
                        </ContextMenuProvider>
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }

        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        // Open menu
        const target = getElement("target")
        const rect = target.getScreenRect()
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)

        // Click the command item
        magerie.injectClickOnElement("context-menu-item-0")
        magerie.flushLayout()
        advanceFrames(2)

        // Force update to reflect context changes
        magerie.injectClickOnElement("update")
        magerie.flushLayout()
        advanceFrames(2)

        // Verify command was executed
        const result = getText("result")
        expect(result).toBe("executed")
    })
})

// Tests - Fallback without Command System

describe("CommandMenu - Fallback", () => {
    test("menu works without CommandProvider", () => {
        function TestContent() {
            const { openContextMenu } = useContextMenu()
            const [action, setAction] = useState("")

            const handleRightClick = (e: PointerEvent) => {
                if (e.button === 2) {
                    // Only use regular MenuItem - CommandMenuItem requires CommandProvider
                    openContextMenu([
                        { label: "Regular", onSelect: () => setAction("clicked") },
                    ], { x: e.x, y: e.y })
                }
            }

            return (
                <View testID="fallback-harness" style={{ flex: 1 }}>
                    <Pressable testID="fallback-target" onPointerDown={handleRightClick} style={{ width: 100, height: 100, backgroundColor: "#333" }}>
                        <Text style={{ color: "#fff" }}>Click</Text>
                    </Pressable>
                    <Text testID="fallback-action" style={{ color: "#fff" }}>{action}</Text>
                </View>
            )
        }

        function TestHarness() {
            return (
                <ContextMenuProvider>
                    <TestContent />
                </ContextMenuProvider>
            )
        }

        mountTestHarness(<TestHarness />)
        advanceFrames(3)

        // Open menu
        const target = getElement("fallback-target")
        const rect = target.getScreenRect()
        magerie.injectClick(rect.x + 50, rect.y + 50, { button: 2 })
        magerie.flushLayout()
        advanceFrames(3)

        // Menu should open
        const menu = magerie.findElementByTestId("context-menu")
        expect(menu).toBeDefined()

        // Regular item should be present
        const item0 = magerie.findElementByTestId("context-menu-item-0")
        expect(item0).toBeDefined()

        // Regular item should work
        magerie.injectClickOnElement("context-menu-item-0")
        magerie.flushLayout()
        advanceFrames(3)

        const action = getText("fallback-action")
        expect(action).toBe("clicked")
    })
})
