// @census nodes
// Node keys are declared on the node definition and run as commands in the
// one registry (hotkeys review 6.2, Phase 3 slice a): a remap moves the key,
// a disabled override silences it, and every selected node of the type still
// runs it.

import React, { useCallback, useMemo, useState } from "react"
import {
    skip,
    describe, test, expect, beforeEach, mountTestHarness, flushAll, advanceFrames, pressKey,
    missing, click, elementExists, expectElement,
} from "./framework"
import { getText } from "./framework/utils"
import { View } from "magerie-react"
import { releaseAllFlipbookSessions } from "../src/canvas"
import { ContextMenuProvider } from "../src/components"
import { SettingsPage } from "../src/settings"
import { NodeGraph, createGraphNode, registerNodeKeys } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { TooltipProvider } from "../src/tooltip"
import { ActionLog } from "../src/actions"
import { CMD, CommandProvider, CommandRegistry, registerAppCommands } from "../src/commands"
import type { AppCommandContext } from "../src/commands"
import { KeybindingsProvider, normalizeShortcut } from "../src/keybindings"
import type { UserKeybinding } from "../src/keybindings"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import type { AppSettings } from "../src/settings"
import { ThemeProvider, getTheme } from "../src/theme"
import { getNodeRegistry } from "../src/nodes"

const emptyRegistry = new CommandRegistry<{}>()

function Harness({ graph, actionLog, overrides }: { graph: Graph; actionLog: ActionLog; overrides: UserKeybinding[] }) {
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider userOverrides={overrides}>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <TooltipProvider>
                            <View style={{ width: 1200, height: 900 }}>
                                <NodeGraph initialGraph={graph} actionLog={actionLog} toolMode="select" />
                            </View>
                        </TooltipProvider>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function flipbookGraph(): Graph {
    return { nodes: [createGraphNode({ type: "flipbook", id: "fb1", x: 300, y: 150 })], connections: [] }
}

function selectNode(id: string) {
    const el = magerie.findElementByTestId(`node-${id}`)
    if (!el) throw new Error(`node-${id} not found`)
    const r = el.getScreenRect()
    magerie.injectPointerEvent("down", r.x + 20, r.y + 20)
    flushAll()
    magerie.injectPointerEvent("up", r.x + 20, r.y + 20)
    flushAll()
    advanceFrames(2)
}

describe("Node keys: declared commands, remappable", () => {
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        actionLog = new ActionLog()
    })

    test("a remap of Flipbook's Add Frame moves it: M adds a frame, N does not", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(<Harness graph={flipbookGraph()} actionLog={actionLog}
            overrides={[{ commandType: "flipbook.addFrame", shortcut: "M" }]} />)
        advanceFrames(3)
        selectNode("fb1")
        expect(getText("flipbook-counter-fb1")).toBe("1/1")

        pressKey("n", "KeyN")
        advanceFrames(2)
        expect(getText("flipbook-counter-fb1")).toBe("1/1")

        pressKey("m", "KeyM")
        advanceFrames(2)
        expect(getText("flipbook-counter-fb1")).toBe("2/2")

        // The other Flipbook keys keep their defaults: , flips back.
        pressKey(",", "Comma")
        advanceFrames(2)
        expect(getText("flipbook-counter-fb1")).toBe("1/2")
    })

    test("a disabled override silences the key; the default chord stays retired", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(<Harness graph={flipbookGraph()} actionLog={actionLog}
            overrides={[{ commandType: "flipbook.addFrame", shortcut: "N", disabled: true }]} />)
        advanceFrames(3)
        selectNode("fb1")

        // Liveness: the Flipbook takes its keys (Shift+N adds the other way).
        pressKey("N", "KeyN", magerie.Modifier.Shift)
        advanceFrames(2)
        expect(getText("flipbook-counter-fb1")).toBe("2/2")

        pressKey("n", "KeyN")
        advanceFrames(2)
        expect(getText("flipbook-counter-fb1")).toBe("2/2")
    })
})

describe("Node keys: one registry", () => {
    test("each declared key is a bound command in its node scope, labelled, one chord per scope", () => {
        const r = new CommandRegistry<AppCommandContext>()
        registerNodeKeys(r)
        const seen = new Map<string, string>()
        let declared = 0
        for (const def of getNodeRegistry().getAll()) {
            for (const key of def.keyTable?.keys ?? []) {
                declared++
                const reg = r.get(key.command)
                expect(reg?.bound).toBe(true)
                expect(reg?.scope).toBe(`node:${def.type}`)
                expect(reg?.shortcut).toBe(key.chord)
                expect(!!reg?.label && !!reg?.category).toBe(true)
                const at = `${reg?.scope} ${normalizeShortcut(key.chord)}`
                expect(seen.get(at)).toBe(undefined)
                seen.set(at, key.command)
            }
        }
        // Liveness: Flipbook, Frame and Video Timeline declare theirs.
        expect(declared >= 27).toBe(true)
        // Two scopes share a chord: Flipbook's and Frame's "," both register.
        expect(r.get("flipbook.prevFrame")?.shortcut).toBe(",")
        expect(r.get("vectorFrame.prevFrame")?.shortcut).toBe(",")
        // A bound chord does not take the unbound chord map.
        expect(r.getByShortcut(",")).toBe(undefined)
    })

    test("beside the app's commands, a node key and a tool on one letter both keep it", () => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        registerNodeKeys(r)
        expect(r.getByShortcut("N")).toBe(CMD.TOOL_PATH)
        expect(r.get("flipbook.addFrame")?.shortcut).toBe("N")
    })
})

function ShortcutsHarness() {
    useState(() => { magerie.setWindowSize(1000, 1400); return null })
    const [settings, setSettings] = useState<AppSettings>(getDefaultSettings())
    const registry = useMemo(() => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        registerNodeKeys(r)
        return r
    }, [])
    const getContext = useCallback((): AppCommandContext => ({ timestamp: 0 }), [])
    const handleChange = useCallback((p: Partial<AppSettings>) => setSettings(s => ({ ...s, ...p })), [])
    return (
        <ThemeProvider theme={getTheme(settings.theme)}>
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

describe("Node keys on the Shortcuts page", () => {
    beforeEach(() => {
        mountTestHarness(<ShortcutsHarness />)
        click("settings-nav-shortcuts")
    })

    test("Flipbook's keys are a group of their own, rebindable", () => {
        expect(elementExists("settings-shortcut-group-Flipbook,-while-selected")).toBe(true)
        expectElement("settings-shortcut-flipbook.addFrame").toBeInsideOf("settings-shortcut-group-Flipbook,-while-selected")
        expect(getText("settings-shortcut-label-flipbook.addFrame")).toBe("Add frame")
        expect(elementExists("settings-shortcut-group-Frame,-while-selected")).toBe(true)
        expect(elementExists("settings-shortcut-group-Video-Timeline,-while-selected")).toBe(true)
    })

    test("a fixed key is listed read-only", () => {
        // Liveness: the row is there, as a label without a rebind control.
        expect(getText("settings-shortcut-label-videoTimeline.deselectClip")).toBe("Deselect clip")
        expect(elementExists("settings-shortcut-videoTimeline.deselectClip")).toBe(false)
    })

    test("no node key's default is flagged as a conflict", () => {
        const r = new CommandRegistry<AppCommandContext>()
        registerNodeKeys(r)
        const keys = r.getAll().filter((c) => !c.fixed)
        expect(keys.length > 20).toBe(true)
        for (const c of keys) {
            expect(elementExists(`settings-shortcut-label-${c.type}`)).toBe(true)
            expect(elementExists(`settings-shortcut-conflict-${c.type}`)).toBe(false)
        }
    })
})
