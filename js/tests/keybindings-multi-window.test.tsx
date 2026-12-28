// Keyboard shortcut overrides with more than one window open (#808).
//
// The overrides live in the one shared settings store under one key,
// userKeybindings, holding the whole list. Each window read that list once
// at mount (KeybindingsProvider treated the prop as initial-only) and wrote
// its whole list back on every change. So window B never saw a shortcut
// window A set, and B's next change reverted A's on disk.
//
// What a test can reach: the harness is one App, so another window's change
// is a native write of userKeybindings on the shared store, exactly what
// that window's settings write is. The Probe sits under app/'s
// SettingsKeybindingsProvider, the wiring index.tsx's App uses.

import React, { useCallback, useMemo } from "react"
import { describe, test, expect, flushAll, mountTestHarness, TEST_SETTINGS_PATH } from "./framework"
import { SettingsProvider, loadSettings } from "../src/settings"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { useKeybindings } from "../src/keybindings"
import type { UserKeybinding } from "../src/keybindings"
import { SettingsKeybindingsProvider } from "../src/app"

/** The shared settings store: bound in the app and the harness, optional in
 *  the platform types. */
function store(): NonNullable<typeof magerie.settings> {
    const settings = magerie.settings
    if (!settings) throw new Error("magerie.settings is not bound")
    return settings
}

let kb: ReturnType<typeof useKeybindings> | null = null

function Probe(): null {
    kb = useKeybindings()
    return null
}

function Window(): React.ReactElement {
    const registry = useMemo(() => new CommandRegistry<{ timestamp: number }>(), [])
    const getContext = useCallback(() => ({ timestamp: 0 }), [])
    return (
        <SettingsProvider>
            <CommandProvider getContext={getContext} registry={registry}>
                <SettingsKeybindingsProvider>
                    <Probe />
                </SettingsKeybindingsProvider>
            </CommandProvider>
        </SettingsProvider>
    )
}

/** Another window's change: its write of the whole list on the shared store. */
function otherWindowOverrides(overrides: UserKeybinding[]): void {
    store().set("userKeybindings", JSON.stringify(overrides))
    flushAll()
}

/** This window's writes, debounced or not, reach the store. */
function settle(): void {
    flushAll()
    magerie.advanceTime(1000)
    flushAll()
}

function storedShortcuts(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const o of loadSettings().userKeybindings ?? []) out[o.commandType] = o.shortcut
    return out
}

function shownShortcuts(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const o of kb!.getUserOverrides()) out[o.commandType] = o.shortcut
    return out
}

function withScratch(fn: () => void): void {
    const path = magerie.fs.join(magerie.fs.tempDir, `magerie-keybindings-mw-${Date.now()}.json`)
    store()._setPathForTests(path)
    try {
        store().replace({})
        mountTestHarness(<Window />)
        flushAll()
        if (!kb) throw new Error("Probe did not mount")
        fn()
    } finally {
        mountTestHarness(null)
        kb = null
        if (magerie.fs.exists(path)) magerie.fs.delete(path)
        store()._setPathForTests(TEST_SETTINGS_PATH)
    }
}

describe("keyboard shortcuts with two windows open (#808)", () => {
    test("another window's shortcut shows in this window", () => withScratch(() => {
        otherWindowOverrides([{ commandType: "app.save", shortcut: "Cmd+Shift+9" }])
        expect(shownShortcuts()).toEqual({ "app.save": "Cmd+Shift+9" })
    }))

    test("this window's next shortcut keeps another window's", () => withScratch(() => {
        otherWindowOverrides([{ commandType: "app.save", shortcut: "Cmd+Shift+9" }])

        kb!.setUserOverride({ commandType: "app.open", shortcut: "Cmd+Shift+8" })
        settle()
        // Liveness: this window's shortcut was written.
        expect(storedShortcuts()["app.open"]).toBe("Cmd+Shift+8")
        expect(storedShortcuts()).toEqual({ "app.save": "Cmd+Shift+9", "app.open": "Cmd+Shift+8" })
    }))

    test("removing a shortcut here keeps another window's", () => withScratch(() => {
        kb!.setUserOverride({ commandType: "app.open", shortcut: "Cmd+Shift+8" })
        settle()
        otherWindowOverrides([
            { commandType: "app.open", shortcut: "Cmd+Shift+8" },
            { commandType: "app.save", shortcut: "Cmd+Shift+9" },
        ])

        kb!.removeUserOverride("app.open")
        settle()
        // Liveness: this window's removal was written.
        expect("app.open" in storedShortcuts()).toBe(false)
        expect(storedShortcuts()).toEqual({ "app.save": "Cmd+Shift+9" })
    }))

    test("another window changing a shortcut this window set wins", () => withScratch(() => {
        kb!.setUserOverride({ commandType: "app.open", shortcut: "Cmd+Shift+8" })
        settle()
        otherWindowOverrides([{ commandType: "app.open", shortcut: "Cmd+Shift+7" }])
        expect(shownShortcuts()).toEqual({ "app.open": "Cmd+Shift+7" })

        kb!.setUserOverride({ commandType: "app.save", shortcut: "Cmd+Shift+9" })
        settle()
        expect(storedShortcuts()).toEqual({ "app.open": "Cmd+Shift+7", "app.save": "Cmd+Shift+9" })
    }))
})
