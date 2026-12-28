// A disabled override retires the command's chord, so nothing may report it
// as the command's shortcut: a label would show a key that never fires.

import React from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, getText, pressKey, primaryModifier } from "./framework"
import { View, Text } from "../src/components"
import { CommandProvider, CommandRegistry, createCommand } from "../src/commands"
import type { CommandContext } from "../src/commands"
import {
    KeybindingsProvider,
    useCommandShortcut,
    useKeybindingsCommands,
    useKeybindingsLabelsState,
} from "../src/keybindings"
import type { UserKeybinding } from "../src/keybindings"

const CMD = "test.thing"
let fired = 0

const registry = new CommandRegistry<CommandContext>()
registry.register({
    type: CMD,
    label: "Thing",
    // The registry is where a command's chord comes from in production.
    shortcut: "Cmd+K",
    factory: (json) => createCommand<CommandContext, {}>({
        type: json.type,
        label: json.label,
        payload: {},
        execute: () => { fired++ },
        undo: () => {},
    }),
})

function Probe() {
    useKeybindingsLabelsState()   // re-render on a remap
    const { getKeybindingForCommand } = useKeybindingsCommands()
    const hooked = useCommandShortcut(CMD)
    return (
        <View>
            <Text testID="probe-shortcut">{getKeybindingForCommand(CMD) ?? "none"}</Text>
            <Text testID="probe-hook">{hooked ?? "none"}</Text>
        </View>
    )
}

function mount(userOverrides: UserKeybinding[]): void {
    mountTestHarness(
        <CommandProvider getContext={() => ({ timestamp: Date.now() })} registry={registry}>
            <KeybindingsProvider userOverrides={userOverrides}>
                <View style={{ flex: 1 }}><Probe /></View>
            </KeybindingsProvider>
        </CommandProvider>,
    )
    flushAll()
}

describe("Keybindings: a disabled override reports no chord", () => {
    beforeEach(() => { fired = 0 })

    test("no override: the registered chord is reported and fires", () => {
        mount([])
        expect(getText("probe-shortcut")).toBe("Cmd+K")
        expect(getText("probe-hook")).toBe("Cmd+K")
        pressKey("k", "KeyK", primaryModifier())
        expect(fired).toBe(1)
    })

    test("an enabled override reports its own chord", () => {
        mount([{ commandType: CMD, shortcut: "Cmd+J", originalShortcut: "Cmd+K" }])
        expect(getText("probe-shortcut")).toBe("Cmd+J")
        expect(getText("probe-hook")).toBe("Cmd+J")
    })

    test("a disabled override reports no chord, and the old chord does not fire", () => {
        mount([{ commandType: CMD, shortcut: "Cmd+K", originalShortcut: "Cmd+K", disabled: true }])
        pressKey("k", "KeyK", primaryModifier())
        expect(fired).toBe(0)
        expect(getText("probe-shortcut")).toBe("none")
        expect(getText("probe-hook")).toBe("none")
    })
})
