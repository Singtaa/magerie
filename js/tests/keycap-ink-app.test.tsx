// Keycap ink, app pills: the REAL key / count pills, measured from pixels.
//
// keycap-ink.test.tsx pins the engine (a ⌘ keeps the primary baseline) and
// the Keycap component in isolation. This file mounts the pills the way the
// app renders them - the tooltip shortcut chip and the ShortcutHint badge -
// and checks each one's glyph ink sits inside its box with the same room
// above and below. (The Action Bar's keys are corner digits on their tiles
// since 17 Nov 2026, not pills.)
//
// Measured in device pixels (test-helpers/pillInk.ts). Diagnostic lines:
//   ./test.sh --no-build --filter keycap-ink-app
//   build/Magerie.app/Contents/MacOS/Magerie --test 2>&1 | grep KEYCAP-APP

import React from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, hover, flushAll } from "./framework"
import { pillInk, isBalanced } from "./test-helpers"
import type { PillInk } from "./test-helpers"
import { View } from "../src/magerie-react"
import { ThemeProvider, carbonTheme } from "../src/theme"
import { ShortcutHint, ContextMenuProvider } from "../src/components"
import { Tooltip, TooltipProvider, DWELL_DEFAULT_MS } from "../src/tooltip"
import { KeybindingsProvider } from "../src/keybindings"
import { CommandProvider, CommandRegistry } from "../src/commands"

const emptyRegistry = new CommandRegistry<{}>()

function expectCentered(name: string, boxId: string): PillInk | null {
    const m = pillInk(boxId)
    if ("error" in m) {
        expect(`${name}: ${m.error}`).toBe(`${name}: measured`)
        return null
    }
    console.log(`KEYCAP-APP ${name} box=${m.box.y}+${m.box.height} ink=${m.top}-${m.bottom} above=${m.above} below=${m.below} (device px)`)
    expect(`${name}: ink ${m.above >= 1 && m.below >= 1 ? "clear of the edges" : `touches an edge (above=${m.above} below=${m.below})`}`)
        .toBe(`${name}: ink clear of the edges`)
    expect(`${name}: room above ${m.above} vs below ${m.below} device px ${isBalanced(m) ? "balanced" : "UNBALANCED"}`)
        .toBe(`${name}: room above ${m.above} vs below ${m.below} device px balanced`)
    return m
}

describe("keycap ink: the app's pills", () => {
    test("every key and count pill centers its label", () => {
        magerie.setWindowSize(1000, 600)
        mountTestHarness(
            <ThemeProvider theme={carbonTheme}>
                <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
                    <KeybindingsProvider>
                        <ContextMenuProvider>
                            <TooltipProvider>
                                <View style={{ flex: 1, backgroundColor: "#1e1e1e" }}>
                                    <View style={{ position: "absolute", left: 40, top: 40, gap: 16 }}>
                                        <ShortcutHint testID="app-shortcut-badge" shortcut="Cmd+S" badge />
                                        <Tooltip title="Save" shortcut="Cmd+S" testID="app-trigger">
                                            <View style={{ width: 60, height: 24, backgroundColor: "#333333" }} />
                                        </Tooltip>
                                    </View>
                                </View>
                            </TooltipProvider>
                        </ContextMenuProvider>
                    </KeybindingsProvider>
                </CommandProvider>
            </ThemeProvider>,
        )
        advanceFrames(3)
        hover("app-trigger")
        magerie.advanceTime(DWELL_DEFAULT_MS + 300)
        flushAll()
        advanceFrames(4)
        magerie.forceRender()

        expectCentered("tooltip shortcut chip", "tooltip-shortcut-chip")
        expectCentered("ShortcutHint badge", "app-shortcut-badge")
    })
})
