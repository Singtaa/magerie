// Extension commands as the app's commands (docs/develop-your-own-tool.md
// Part 8, "How a key and an Action Bar slot bind"). Pinned: each loaded
// command is registered under its id and listed on the Shortcuts page under
// Extensions, last, each row naming its extension; its default key fires it where the board takes
// keys; a default key an app command, a person's binding or an earlier
// extension holds stays unbound, and the holder is named; a reload keeps a
// person's rebind; a removed extension's commands leave the registry.

import React, { useCallback, useMemo, useState } from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, getText, getRect, pressKey, click, elementExists } from "./framework"
import { View, Text } from "../src/components"
import { CommandProvider, CommandRegistry, createCommand, registerAppCommands } from "../src/commands"
import type { AppCommandContext, CommandContext } from "../src/commands"
import { KeybindingsProvider, useScope } from "../src/keybindings"
import type { UserKeybinding } from "../src/keybindings"
import { SettingsPage, getDefaultSettings } from "../src/settings"
import type { AppSettings } from "../src/settings"
import { ThemeProvider, getTheme } from "../src/theme"
import { ExtensionHost, bindExtensionKeys } from "../src/extensions"
import type { ExtensionKeys } from "../src/extensions"

const roots: string[] = []
let stops: ExtensionKeys[] = []

function freshRoot(): string {
    const root = magerie.fs.join(magerie.fs.tempDir, `extension-keys-${Date.now()}-${roots.length}`)
    magerie.fs.mkdir(root, true)
    roots.push(root)
    return root
}

/** An extension folder whose setup adds `commands` (each `{ id, label, key? }`). */
function put(root: string, id: string, name: string, commands: Array<{ id: string; label: string; key?: string }>): void {
    const dir = magerie.fs.join(root, id)
    magerie.fs.mkdir(dir, true)
    magerie.fs.writeFile(magerie.fs.join(dir, "extension.json"), JSON.stringify({ name, version: "1.0.0", api: 1 }))
    const adds = commands.map(c => `    commands.add({ id: ${JSON.stringify(c.id)}, label: ${JSON.stringify(c.label)}, ${c.key ? `key: ${JSON.stringify(c.key)}, ` : ""}run() {} })`).join("\n")
    magerie.fs.writeFile(magerie.fs.join(dir, "extension.js"), `export default function setup({ commands }) {\n${adds}\n}\n`)
}

function cleanUp(): void {
    for (const s of stops.splice(0)) s.stop()
    for (const root of roots.splice(0)) magerie.fs.deleteRecursive(root)
}

/** The host over `root`, scanned, and its commands in `registry`. */
function bound<T extends CommandContext>(root: string, registry: CommandRegistry<T>, users: UserKeybinding[] = [], ran: string[] = []): { host: ExtensionHost; keys: ExtensionKeys } {
    const host = new ExtensionHost({ root })
    host.scan()
    const keys = bindExtensionKeys(host, { registry, userBindings: () => users, run: (id) => { ran.push(id) } })
    stops.push(keys)
    return { host, keys }
}

/** The board's key scope, pushed as the board pushes it. */
function Board({ children }: { children?: React.ReactNode }) {
    useScope("board")
    return <View style={{ flex: 1 }}>{children}</View>
}

function mountKeys(registry: CommandRegistry<CommandContext>, users: UserKeybinding[] = []): void {
    mountTestHarness(
        <CommandProvider getContext={() => ({ timestamp: Date.now() })} registry={registry}>
            <KeybindingsProvider userOverrides={users}>
                <Board><Text testID="keys-ready">ready</Text></Board>
            </KeybindingsProvider>
        </CommandProvider>,
    )
    flushAll()
}

describe("extension keys: the registry", () => {
    afterEach(cleanUp)

    test("each loaded command is registered under its id, with its label, under Extensions, naming its extension", () => {
        const root = freshRoot()
        put(root, "sprite-sheet", "Sprite Sheet", [{ id: "packSheet", label: "Pack sprite sheet", key: "F5" }, { id: "unpack", label: "Unpack sheet" }])
        const registry = new CommandRegistry<CommandContext>()
        bound(root, registry)
        const pack = registry.get("sprite-sheet.packSheet")
        expect(pack?.label).toBe("Pack sprite sheet")
        expect(pack?.category).toBe("Extensions")
        expect(pack?.detail).toBe("Sprite Sheet")
        expect(pack?.shortcut).toBe("F5")
        expect(pack?.scope).toBe("board")
        expect(registry.get("sprite-sheet.unpack")?.shortcut).toBe(undefined)
    })

    test("a default key an app command holds stays unbound, and the holder is named", () => {
        const root = freshRoot()
        const registry = new CommandRegistry<AppCommandContext>()
        registerAppCommands(registry)
        const appHolder = registry.getByShortcut("Cmd+Z")
        expect(appHolder !== undefined).toBe(true)
        put(root, "sprite-sheet", "Sprite Sheet", [{ id: "packSheet", label: "Pack sprite sheet", key: "Cmd+Z" }])
        const { keys } = bound(root, registry)
        expect(registry.get("sprite-sheet.packSheet")?.shortcut).toBe(undefined)
        expect(registry.getByShortcut("Cmd+Z")).toBe(appHolder)
        expect(keys.heldKey("sprite-sheet.packSheet")).toEqual({ key: "Cmd+Z", heldBy: registry.get(appHolder!)?.label ?? appHolder! })
    })

    test("a default key a person's binding holds stays unbound; an off binding holds nothing", () => {
        const root = freshRoot()
        put(root, "sprite-sheet", "Sprite Sheet", [{ id: "packSheet", label: "Pack sprite sheet", key: "F5" }])
        put(root, "tiles", "Tiles", [{ id: "seamless", label: "Seamless set", key: "F6" }])
        const registry = new CommandRegistry<CommandContext>()
        registry.register({ type: "test.mine", label: "My thing", factory: (json) => createCommand<CommandContext, {}>({ type: json.type, label: json.label, payload: {}, execute: () => {}, undo: () => {} }) })
        const users: UserKeybinding[] = [
            { commandType: "test.mine", shortcut: "F5" },
            { commandType: "test.other", shortcut: "F6", disabled: true },
        ]
        const { keys } = bound(root, registry, users)
        expect(registry.get("sprite-sheet.packSheet")?.shortcut).toBe(undefined)
        expect(keys.heldKey("sprite-sheet.packSheet")).toEqual({ key: "F5", heldBy: "My thing" })
        expect(registry.get("tiles.seamless")?.shortcut).toBe("F6")
        expect(keys.heldKey("tiles.seamless")).toBe(null)
    })

    test("two extensions on one default key: the first by name takes it, the second names it", () => {
        const root = freshRoot()
        put(root, "alpha", "Alpha", [{ id: "go", label: "Alpha go", key: "F5" }])
        put(root, "beta", "Beta", [{ id: "go", label: "Beta go", key: "F5" }])
        const registry = new CommandRegistry<CommandContext>()
        const { keys } = bound(root, registry)
        expect(registry.get("alpha.go")?.shortcut).toBe("F5")
        expect(registry.get("beta.go")?.shortcut).toBe(undefined)
        expect(keys.heldKey("beta.go")).toEqual({ key: "F5", heldBy: "Alpha go" })
    })

    test("a reload re-registers what the folder says now; a removal unregisters; stop clears the rest", () => {
        const root = freshRoot()
        put(root, "sprite-sheet", "Sprite Sheet", [{ id: "packSheet", label: "Pack sprite sheet", key: "F5" }, { id: "unpack", label: "Unpack sheet" }])
        put(root, "tiles", "Tiles", [{ id: "seamless", label: "Seamless set" }])
        const registry = new CommandRegistry<CommandContext>()
        const { host, keys } = bound(root, registry)
        put(root, "sprite-sheet", "Sprite Sheet", [{ id: "packSheet", label: "Pack the sheet", key: "F7" }])
        host.load("sprite-sheet")
        expect(registry.get("sprite-sheet.packSheet")?.label).toBe("Pack the sheet")
        expect(registry.get("sprite-sheet.packSheet")?.shortcut).toBe("F7")
        expect(registry.getByShortcut("F5")).toBe(undefined)
        expect(registry.has("sprite-sheet.unpack")).toBe(false)
        host.remove("sprite-sheet")
        expect(registry.has("sprite-sheet.packSheet")).toBe(false)
        expect(registry.has("tiles.seamless")).toBe(true)
        keys.stop()
        expect(registry.has("tiles.seamless")).toBe(false)
        host.load("sprite-sheet")
        expect(registry.has("sprite-sheet.packSheet")).toBe(false)
    })
})

describe("extension keys: a press", () => {
    afterEach(cleanUp)

    test("the default key runs the command where the board takes keys, and a person's rebind holds across a reload", () => {
        const root = freshRoot()
        put(root, "sprite-sheet", "Sprite Sheet", [{ id: "packSheet", label: "Pack sprite sheet", key: "F5" }])
        const registry = new CommandRegistry<CommandContext>()
        const ran: string[] = []
        const { host } = bound(root, registry, [], ran)
        mountKeys(registry)
        expect(getText("keys-ready")).toBe("ready")
        pressKey("F5", "F5")
        expect(ran).toEqual(["sprite-sheet.packSheet"])

        const rebind: UserKeybinding[] = [{ commandType: "sprite-sheet.packSheet", shortcut: "F8", originalShortcut: "F5" }]
        mountKeys(registry, rebind)
        host.load("sprite-sheet")
        flushAll()
        pressKey("F5", "F5")
        expect(ran).toEqual(["sprite-sheet.packSheet"])
        pressKey("F8", "F8")
        expect(ran).toEqual(["sprite-sheet.packSheet", "sprite-sheet.packSheet"])
    })
})

function ShortcutsHarness({ registry }: { registry: CommandRegistry<AppCommandContext> }) {
    useState(() => { magerie.setWindowSize(1000, 1400); return null })
    const [settings, setSettings] = useState<AppSettings>(getDefaultSettings())
    const getContext = useCallback((): AppCommandContext => ({ timestamp: 0 }), [])
    const handleChange = useCallback((p: Partial<AppSettings>) => setSettings(s => ({ ...s, ...p })), [])
    const theme = useMemo(() => getTheme(settings.theme), [settings.theme])
    return (
        <ThemeProvider theme={theme}>
            <CommandProvider getContext={getContext} registry={registry}>
                <KeybindingsProvider>
                    <View style={{ width: 1000, height: 1400 }}>
                        <SettingsPage settings={settings} onSettingsChange={handleChange} />
                    </View>
                </KeybindingsProvider>
            </CommandProvider>
        </ThemeProvider>
    )
}

describe("extension keys: the Shortcuts page", () => {
    afterEach(cleanUp)

    test("extensions loaded while the page is open are listed together under Extensions, last, each row naming its extension, its key cell beside it", () => {
        const root = freshRoot()
        const registry = new CommandRegistry<AppCommandContext>()
        registerAppCommands(registry)
        mountTestHarness(<ShortcutsHarness registry={registry} />)
        click("settings-nav-shortcuts")
        expect(elementExists("settings-shortcut-group-Extensions")).toBe(false)
        expect(elementExists("settings-shortcut-group-Edit")).toBe(true)
        put(root, "sprite-sheet", "Sprite Sheet", [{ id: "packSheet", label: "Pack sprite sheet", key: "F5" }])
        put(root, "rock-set", "Rock Set", [{ id: "rockSet", label: "Export rock set", key: "F6" }])
        bound(root, registry)
        flushAll()
        expect(getText("settings-shortcut-category-Extensions")).toBe("EXTENSIONS")
        expect(elementExists("settings-shortcut-group-Sprite-Sheet")).toBe(false)
        expect(elementExists("settings-shortcut-group-Rock-Set")).toBe(false)
        expect(getText("settings-shortcut-label-sprite-sheet.packSheet")).toBe("Pack sprite sheet")
        expect(getText("settings-shortcut-detail-sprite-sheet.packSheet")).toBe("Sprite Sheet")
        expect(getText("settings-shortcut-label-rock-set.rockSet")).toBe("Export rock set")
        expect(getText("settings-shortcut-detail-rock-set.rockSet")).toBe("Rock Set")
        expect(elementExists("settings-shortcut-sprite-sheet.packSheet")).toBe(true)
        // Last: below every other group the registry holds, the alphabetical ones included.
        const extensionsY = getRect("settings-shortcut-group-Extensions").y
        const others = [...new Set(registry.getAll().map(r => r.category).filter((c): c is string => !!c && c !== "Extensions"))]
        expect(others.length > 5).toBe(true)
        for (const category of others) {
            const id = `settings-shortcut-group-${category.replace(/\s+/g, "-")}`
            if (elementExists(id)) expect(`${category} ${getRect(id).y < extensionsY ? "above" : "below"}`).toBe(`${category} above`)
        }
    })
})
