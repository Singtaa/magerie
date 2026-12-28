// A command registered or removed after the providers mount (an extension's,
// docs/develop-your-own-tool.md Part 8) reaches the key walk and the
// Keyboard Shortcuts list without a remount: the registry tells its
// subscribers, and the KeybindingsProvider rebuilds its chords.

import React from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, getText, pressKey } from "./framework"
import { View, Text } from "../src/components"
import { CommandProvider, CommandRegistry, createCommand } from "../src/commands"
import type { CommandContext, CommandRegistration } from "../src/commands"
import { KeybindingsProvider, useKeybindingsCommands, useKeybindingsLabelsState } from "../src/keybindings"

const LATE = "late.thing"
let fired = 0

function registration(type: string, shortcut: string): CommandRegistration<CommandContext> {
    return {
        type,
        label: "Late Thing",
        category: "Sprite Sheet",
        shortcut,
        factory: (json) => createCommand<CommandContext, {}>({
            type: json.type,
            label: json.label,
            payload: {},
            execute: () => { fired++ },
            undo: () => {},
        }),
    }
}

function Probe() {
    useKeybindingsLabelsState()
    const { getKeybindingForCommand } = useKeybindingsCommands()
    return <Text testID="late-shortcut">{getKeybindingForCommand(LATE) ?? "none"}</Text>
}

function mount(registry: CommandRegistry<CommandContext>): void {
    mountTestHarness(
        <CommandProvider getContext={() => ({ timestamp: Date.now() })} registry={registry}>
            <KeybindingsProvider>
                <View style={{ flex: 1 }}><Probe /></View>
            </KeybindingsProvider>
        </CommandProvider>,
    )
    flushAll()
}

describe("Command registry: live changes reach the keys", () => {
    beforeEach(() => { fired = 0 })

    test("the registry tells a subscriber of each register and unregister, and its version moves", () => {
        const registry = new CommandRegistry<CommandContext>()
        let told = 0
        const off = registry.subscribe(() => { told++ })
        const before = registry.getVersion()
        registry.register(registration(LATE, "F5"))
        expect(told).toBe(1)
        expect(registry.unregister(LATE)).toBe(true)
        expect(told).toBe(2)
        expect(registry.unregister(LATE)).toBe(false)
        expect(told).toBe(2)
        expect(registry.getVersion()).toBe(before + 2)
        off()
        registry.register(registration(LATE, "F5"))
        expect(told).toBe(2)
    })

    test("a command registered after mount fires on its key, and its chord is reported", () => {
        const registry = new CommandRegistry<CommandContext>()
        mount(registry)
        expect(getText("late-shortcut")).toBe("none")
        pressKey("F5", "F5")
        expect(fired).toBe(0)
        registry.register(registration(LATE, "F5"))
        flushAll()
        expect(getText("late-shortcut")).toBe("F5")
        pressKey("F5", "F5")
        expect(fired).toBe(1)
    })

    test("a command removed after mount no longer fires, and reports no chord", () => {
        const registry = new CommandRegistry<CommandContext>()
        registry.register(registration(LATE, "F5"))
        mount(registry)
        pressKey("F5", "F5")
        expect(fired).toBe(1)
        registry.unregister(LATE)
        flushAll()
        expect(getText("late-shortcut")).toBe("none")
        pressKey("F5", "F5")
        expect(fired).toBe(1)
    })
})
