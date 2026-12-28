// Tooltips and Action Bar keycaps read the live chord (hotkeys Phase 3
// slice c): a node key's chip, a remap, a key named inside a tooltip's text
// ({key:<command>}), the note that a node takes the key while selected, and
// the slot keycaps after a remap of Recall.

import React from "react"
import { describe, test, expect, mountTestHarness, hover, flushAll, advanceFrames, getText, elementExists, expectElement, skip, missing } from "./framework"
import { View, Text } from "../src/magerie-react"
import { Tooltip, TooltipProvider, DWELL_DEFAULT_MS } from "../src/tooltip"
import { CMD, CommandProvider, CommandRegistry, registerAppCommands } from "../src/commands"
import type { AppCommandContext } from "../src/commands"
import { KeybindingsProvider, formatShortcutForDisplay } from "../src/keybindings"
import type { UserKeybinding } from "../src/keybindings"
import { createGraphNode, registerNodeKeys } from "../src/node-graph"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"
import { createEmptyActionBar } from "../src/action-bar"

const ALT_MASK = 4
const registry = new CommandRegistry<AppCommandContext>()
registerAppCommands(registry)
registerNodeKeys(registry)

function Harness({ overrides, children }: { overrides?: UserKeybinding[]; children: React.ReactNode }) {
    return (
        <CommandProvider getContext={() => ({ timestamp: 0 })} registry={registry}>
            <KeybindingsProvider userOverrides={overrides}>
                <TooltipProvider>
                    <View testID="root" style={{ flex: 1, backgroundColor: "#1a1a2e" }}>{children}</View>
                </TooltipProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function Trigger() {
    return (
        <View testID="btn" style={{ width: 80, height: 32, marginTop: 40, marginLeft: 40 }}>
            <Text style={{ color: "#fff" }}>Hover</Text>
        </View>
    )
}

function showTip() {
    advanceFrames(2)
    magerie.injectModifierState(0)
    flushAll()
    hover("trigger")
    magerie.advanceTime(DWELL_DEFAULT_MS + 220)
    flushAll()
    advanceFrames(2)
}

describe("Tooltip chips from the live chord", () => {
    test("a node key's tooltip shows its chord", () => {
        mountTestHarness(<Harness><Tooltip command="flipbook.play" title="Play" testID="trigger"><Trigger /></Tooltip></Harness>)
        showTip()
        expect(getText("tooltip-shortcut")).toBe(formatShortcutForDisplay("Enter"))
    })

    test("a remap shows in the chip", () => {
        mountTestHarness(<Harness overrides={[{ commandType: "flipbook.play", shortcut: "P" }]}>
            <Tooltip command="flipbook.play" title="Play" testID="trigger"><Trigger /></Tooltip>
        </Harness>)
        showTip()
        expect(getText("tooltip-shortcut")).toBe(formatShortcutForDisplay("P"))
    })

    test("a key named in the text follows its command", () => {
        mountTestHarness(<Harness overrides={[{ commandType: "vectorFrame.end", shortcut: "E" }]}>
            <Tooltip title="Go to Start" details="{key:vectorFrame.end} goes to the end" testID="trigger"><Trigger /></Tooltip>
        </Harness>)
        showTip()
        magerie.injectModifierState(ALT_MASK)
        flushAll()
        advanceFrames(2)
        expect(getText("tooltip-details")).toBe(`${formatShortcutForDisplay("E")} goes to the end`)
        magerie.injectModifierState(0)
        flushAll()
    })

    test("a tool's tooltip says a selected Flipbook takes its key", () => {
        mountTestHarness(<Harness><Tooltip command={CMD.TOOL_PATH} title="Path" testID="trigger"><Trigger /></Tooltip></Harness>)
        showTip()
        // Liveness: the chip resolved.
        expect(getText("tooltip-shortcut")).toBe(formatShortcutForDisplay("N"))
        expect(getText("tooltip-shadow")).toBe("Flipbook, while selected: Add frame")
        expectElement("tooltip-shadow").toBeVisible()
        expectElement("tooltip-shadow").toMeetWCAG("AA")
        expectElement("tooltip-shadow").toBeInsideOf("tooltip")
    })

    test("a key no node takes gets no such note", () => {
        mountTestHarness(<Harness><Tooltip command={CMD.TOOL_BRUSH} title="Brush" testID="trigger"><Trigger /></Tooltip></Harness>)
        showTip()
        expect(getText("tooltip-shortcut")).toBe(formatShortcutForDisplay("B"))
        expect(elementExists("tooltip-shadow")).toBe(false)
    })
})

describe("Flipbook transport tooltips", () => {
    test("the play button names itself and its key; a remap follows", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        const graph: Graph = { nodes: [createGraphNode({ type: "flipbook", id: "fb1", x: 300, y: 150 })], connections: [] }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} userKeybindings={[{ commandType: "flipbook.play", shortcut: "P" }]} />)
        advanceFrames(3)
        magerie.injectModifierState(0)
        hover("flipbook-play-fb1-tip")
        magerie.advanceTime(DWELL_DEFAULT_MS + 220)
        flushAll()
        advanceFrames(2)
        expect(getText("tooltip-title")).toBe("Play")
        expect(getText("tooltip-shortcut")).toBe(formatShortcutForDisplay("P"))
        expectElement("tooltip").toMeetWCAG("AA")
    })
})

describe("Action Bar keycaps from the live chord", () => {
    test("a remapped Recall shows its new key on the slot; a disabled one shows none", () => {
        const graph: Graph = { nodes: [], connections: [] }
        const bar = createEmptyActionBar()
        for (let i = 0; i < 3; i++) bar.slots[i] = { kind: "color", color: { r: 1, g: 0, b: 0 } }
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} initialActionBar={bar} userKeybindings={[
            { commandType: "actionBar.recall.0", shortcut: "Q" },
            { commandType: "actionBar.recall.1", shortcut: "2", disabled: true },
        ]} />)
        flushAll()
        expect(getText("action-bar-slot-0-key")).toBe(formatShortcutForDisplay("Q"))
        expect(elementExists("action-bar-slot-1")).toBe(true)
        expect(elementExists("action-bar-slot-1-key")).toBe(false)
        // An untouched slot keeps its digit.
        expect(getText("action-bar-slot-2-key")).toBe("3")
    })
})
