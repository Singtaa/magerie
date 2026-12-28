// The widgets' own keys live in scopes (hotkeys Phase 2 slice B):
// - a focused field, and a field editor from the press that opens it, is the
//   text scope, where the editor's Escape lives;
// - an open color picker and an open dropdown are overlay scopes;
// - a selected gradient stop is edit:gradient-stops (Delete, Backspace,
//   Escape), under any overlay, so an open picker still closes first.

import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, advanceFrames, getRect, getText } from "./framework"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { scopesForTests } from "../src/keybindings/testing"
import { TextInput, ColorPickerPanel } from "../src/components"
import { NodeParameters, GradientStopsEditor, DropdownOverlay } from "../src/node-graph"
import type { GradientStop } from "../src/nodes"
import { View, Text } from "magerie-react"

const emptyRegistry = new CommandRegistry<{}>()

function Keys({ children }: { children?: React.ReactNode }) {
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>{children}</KeybindingsProvider>
        </CommandProvider>
    )
}

function key(k: string, code: string) {
    magerie.injectKey(k, code)
    flushAll()
    advanceFrames(1)
}

let closed = 0

function Picker({ open = true }: { open?: boolean }) {
    return open
        ? <ColorPickerPanel color="#ff0000" onChangeEnd={() => {}} onClose={() => { closed++ }} />
        : null
}

function Stops() {
    const [stops, setStops] = useState<GradientStop[]>([
        { position: 0, color: "#000000" },
        { position: 0.5, color: "#888888" },
        { position: 1, color: "#ffffff" },
    ])
    return (
        <View testID="wrapper" style={{ width: 220, padding: 8 }}>
            <GradientStopsEditor label="Gradient" value={stops} onChange={v => setStops(v)} />
            <Text testID="stop-count">{String(stops.length)}</Text>
        </View>
    )
}

function selectMiddleStop() {
    magerie.flushLayout()
    advanceFrames(3)
    const bar = getRect("gradient-bar")
    magerie.injectClick(bar.x + bar.width * 0.5, bar.y + bar.height / 2)
    flushAll()
    advanceFrames(3)
    expect(getText("gradient-color-value")).toBe("#888888")
    magerie.setFocusByTestId("wrapper")
    flushAll()
}

describe("a field is the text scope", () => {
    test("a focused TextInput pushes text; blurring it pops it", () => {
        mountTestHarness(<Keys><View testID="host"><TextInput testID="field" value="" onChangeText={() => {}} /></View></Keys>)
        flushAll()
        expect(scopesForTests()).toEqual([])
        magerie.setFocusByTestId("field")
        flushAll()
        expect(scopesForTests()).toEqual(["text"])
        magerie.setFocusByTestId("host")
        flushAll()
        expect(scopesForTests()).toEqual([])
    })

    test("a slider's typed-value editor is the text scope from the press; its Escape cancels it, the field keeping the keys, and a second lets go", () => {
        mountTestHarness(<Keys>
            <NodeParameters nodeId="b1" nodeType="blur" params={{ radius: 5, quality: "medium" }} onChange={() => {}} />
        </Keys>)
        click("driven-value-b1-radius")
        expect(magerie.findElementByTestId("node-slider-edit")).toBeTruthy()
        expect(scopesForTests()).toContain("text")
        key("Escape", "Escape")
        expect(magerie.findElementByTestId("node-slider-edit")).toBeFalsy()
        expect(scopesForTests()).toEqual(["text"])
        key("Escape", "Escape")
        expect(scopesForTests()).toEqual([])
    })
})

describe("overlays are overlay scopes", () => {
    test("an open color picker is overlay:color-picker, and Escape closes it", () => {
        closed = 0
        mountTestHarness(<Keys><Picker /></Keys>)
        flushAll()
        expect(scopesForTests()).toEqual(["overlay:color-picker"])
        key("Escape", "Escape")
        expect(closed).toBe(1)
    })

    test("an open dropdown is overlay:dropdown", () => {
        let dropClosed = 0
        mountTestHarness(<Keys>
            <DropdownOverlay
                dropdown={{
                    nodeId: "n1", paramKey: "mode", worldPosition: { x: 0, y: 0 }, width: 120,
                    options: [{ label: "A", value: "a" }, { label: "B", value: "b" }], currentValue: "a",
                }}
                screenPosition={{ x: 100, y: 100 }}
                onSelect={() => {}}
                onClose={() => { dropClosed++ }}
            />
        </Keys>)
        flushAll()
        expect(scopesForTests()).toEqual(["overlay:dropdown"])
        key("Escape", "Escape")
        expect(dropClosed).toBe(1)
    })
})

describe("a selected gradient stop is edit:gradient-stops", () => {
    test("selecting a stop pushes it; Delete removes the stop", () => {
        mountTestHarness(<Keys><Stops /></Keys>)
        selectMiddleStop()
        expect(scopesForTests()).toEqual(["edit:gradient-stops"])
        key("Delete", "Delete")
        expect(getText("stop-count")).toBe("2")
    })

    test("a picker opened over a selected stop closes first on Escape, whichever was pushed last", () => {
        closed = 0
        let showPicker: ((v: boolean) => void) | null = null
        function Both() {
            const [open, setOpen] = useState(false)
            showPicker = setOpen
            return <><Stops /><Picker open={open} /></>
        }
        mountTestHarness(<Keys><Both /></Keys>)
        showPicker!(true)
        flushAll()
        // The stop is selected after the picker opened: it is the newer push.
        selectMiddleStop()
        expect(scopesForTests()).toEqual(["overlay:color-picker", "edit:gradient-stops"])
        key("Escape", "Escape")
        expect(closed).toBe(1)
        expect(getText("gradient-color-value")).toBe("#888888")
    })
})
