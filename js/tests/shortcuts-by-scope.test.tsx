// The Shortcuts page across scopes (hotkeys Phase 3 slice b): a key in a
// scope that is pushed only at times (a node selected) takes its chord from a
// lower scope's command while it is up, and the lower row says so: muted for
// a default pair, in the warning colour once a remap made the pair. A pair
// that never meets (Flipbook's and Frame's ",") gets no note.

import React, { useCallback, useMemo, useState } from "react"
import { describe, test, expect, mountTestHarness, click, elementExists, getText, getTextElement, expectElement, auditLayout, type as typeText } from "./framework"
import { View } from "magerie-react"
import { SettingsPage } from "../src/settings"
import { CommandProvider, CommandRegistry, registerAppCommands } from "../src/commands"
import type { AppCommandContext } from "../src/commands"
import { KeybindingsProvider, chordMeeting } from "../src/keybindings"
import type { UserKeybinding } from "../src/keybindings"
import { registerNodeKeys } from "../src/node-graph"
import { getDefaultSettings } from "../src/settings"
import type { AppSettings } from "../src/settings"
import { ThemeProvider, getTheme } from "../src/theme"

function ShortcutsHarness({ overrides }: { overrides?: UserKeybinding[] }) {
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
                <KeybindingsProvider userOverrides={overrides}>
                    <View style={{ width: 1000, height: 1400 }}>
                        <SettingsPage settings={settings} onSettingsChange={handleChange} />
                    </View>
                </KeybindingsProvider>
            </CommandProvider>
        </ThemeProvider>
    )
}

const colors = getTheme(getDefaultSettings().theme).colors

/** A Text's drawn ink, as the contrast check reads it. */
function inkHex(testId: string): string {
    const tc = getTextElement(testId).getTextColor()
    const h = (v: number) => Math.round(v * 255).toString(16).padStart(2, "0")
    return `#${h(tc.r)}${h(tc.g)}${h(tc.b)}`
}

describe("chordMeeting: how two scopes meet on one chord", () => {
    test("one scope, or board and app, clash; a pushed-at-times scope is over a lower one; two of a kind never meet", () => {
        expect(chordMeeting("board", "board")).toBe("clash")
        expect(chordMeeting("board", "app")).toBe("clash")
        expect(chordMeeting("node:flipbook", "board")).toBe("over")
        expect(chordMeeting("board", "node:flipbook")).toBe("under")
        expect(chordMeeting("members", "node:vectorFrame")).toBe("over")
        expect(chordMeeting("node:flipbook", "node:vectorFrame")).toBe("apart")
    })
})

describe("Shortcuts page: a key a node takes while selected", () => {
    test("Marker's P, Lasso's L and Show Hidden Nodes' Shift+H name the Frame's keys: no conflict", () => {
        mountTestHarness(<ShortcutsHarness />)
        click("settings-nav-shortcuts")
        expect(getText("settings-shortcut-shadow-tool.pen")).toBe("Frame, while selected: Pen tool")
        expect(getText("settings-shortcut-shadow-tool.lasso")).toBe("Frame, while selected: Line tool")
        expect(getText("settings-shortcut-shadow-graph.toggleShowHidden")).toBe("Frame members: Flip the selected members horizontally")
        expect(elementExists("settings-shortcut-conflict-graph.toggleShowHidden")).toBe(false)
        expect(elementExists("settings-shortcut-conflict-tool.pen")).toBe(false)
        expect(elementExists("settings-shortcut-label-vectorFrame.toolArrow")).toBe(true)
    })

    test("the Path tool's N row names Flipbook's Add frame, muted: a default pair", () => {
        mountTestHarness(<ShortcutsHarness />)
        click("settings-nav-shortcuts")
        expect(getText("settings-shortcut-shadow-tool.path")).toBe("Flipbook, while selected: Add frame")
        expect(inkHex("settings-shortcut-shadow-tool.path")).toBe(colors.textSecondary.toLowerCase())
        // The Flipbook's own row is the upper one: no note there, and no conflict either.
        expect(elementExists("settings-shortcut-label-flipbook.addFrame")).toBe(true)
        expect(elementExists("settings-shortcut-shadow-flipbook.addFrame")).toBe(false)
        expect(elementExists("settings-shortcut-conflict-tool.path")).toBe(false)
        // The note fits its row: readable, nothing clipped, the list audits
        // clean. The search brings the row on screen.
        typeText("settings-shortcuts-search", "path tool")
        expectElement("settings-shortcut-shadow-tool.path").toBeVisible()
        expectElement("settings-shortcut-shadow-tool.path").toMeetWCAG("AA")
        expectElement("settings-shortcut-shadow-tool.path").toNotBeTruncated()
        expectElement("settings-shortcut-label-tool.path").toNotBeTruncated()
        expect(auditLayout("settings-shortcuts-list").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("remapping Brush onto N marks the Brush row in the warning colour", () => {
        mountTestHarness(<ShortcutsHarness overrides={[{ commandType: "tool.brush", shortcut: "N", originalShortcut: "B" }]} />)
        click("settings-nav-shortcuts")
        expect(getText("settings-shortcut-shadow-tool.brush")).toBe("Flipbook, while selected: Add frame")
        expect(inkHex("settings-shortcut-shadow-tool.brush")).toBe(colors.warning.toLowerCase())
        // Brush and the Path tool now clash in one scope: that stays a conflict.
        expect(elementExists("settings-shortcut-conflict-tool.brush")).toBe(true)
    })

    test("Flipbook's and Frame's \",\" never meet: neither row gets a note", () => {
        mountTestHarness(<ShortcutsHarness />)
        click("settings-nav-shortcuts")
        // Liveness: both rows are there.
        expect(elementExists("settings-shortcut-label-flipbook.prevFrame")).toBe(true)
        expect(elementExists("settings-shortcut-label-vectorFrame.prevFrame")).toBe(true)
        expect(elementExists("settings-shortcut-shadow-flipbook.prevFrame")).toBe(false)
        expect(elementExists("settings-shortcut-shadow-vectorFrame.prevFrame")).toBe(false)
    })
})
