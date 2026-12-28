// FillColorPicker Tests — extracted from NodeGraph.tsx during the #37
// monolithic refactor. Pins the behaviour that was previously locked only
// by the component living inline in NodeGraph.

import React, { useEffect } from "react"
import {
    describe,
    test,
    expect,
    expectElement,
    mountTestHarness,
    click,
    type as typeText,
    pressKey,
    flushAll,
    getElement,
    elementExists,
    getText,
} from "./framework"
import { FillColorPicker } from "../src/node-graph/FillColorPicker"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider, useKeybindings } from "../src/keybindings"

const emptyRegistry = new CommandRegistry<{}>()
const KeybindingsHarness = ({ children }: { children: React.ReactNode }) => (
    <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
        <KeybindingsProvider>{children}</KeybindingsProvider>
    </CommandProvider>
)

describe("FillColorPicker: rendering", () => {
    test("renders backdrop, dialog, swatch, hex input, confirm, cancel", () => {
        mountTestHarness(
            <FillColorPicker
                initialColor="#ff0000"
                onConfirm={() => { /* noop */ }}
                onCancel={() => { /* noop */ }}
            />
        )
        expectElement("fill-color-backdrop").toBeVisible()
        expectElement("fill-color-dialog").toBeVisible()
        expectElement("fill-color-swatch").toBeVisible()
        expectElement("fill-color-hex-input").toBeVisible()
        expectElement("fill-color-confirm").toBeVisible()
        expectElement("fill-color-cancel").toBeVisible()
    })

    test("dialog is centred inside the backdrop", () => {
        mountTestHarness(
            <FillColorPicker
                initialColor="#00ff00"
                onConfirm={() => { /* noop */ }}
                onCancel={() => { /* noop */ }}
            />
        )
        expectElement("fill-color-dialog").toBeInsideOf("fill-color-backdrop")
    })

    test("hex input reflects the initial color (without the # prefix)", () => {
        mountTestHarness(
            <FillColorPicker
                initialColor="#c0ffee"
                onConfirm={() => { /* noop */ }}
                onCancel={() => { /* noop */ }}
            />
        )
        expect(getText("fill-color-hex-input")).toBe("C0FFEE")
    })
})

describe("FillColorPicker: dismiss", () => {
    test("cancel button calls onCancel", () => {
        let cancels = 0
        mountTestHarness(
            <FillColorPicker
                initialColor="#112233"
                onConfirm={() => { /* noop */ }}
                onCancel={() => cancels++}
            />
        )
        click("fill-color-cancel")
        expect(cancels).toBe(1)
    })

    test("clicking the backdrop calls onCancel", () => {
        let cancels = 0
        mountTestHarness(
            <FillColorPicker
                initialColor="#112233"
                onConfirm={() => { /* noop */ }}
                onCancel={() => cancels++}
            />
        )
        // The dialog body is centred and would be hit by click()'s center-of-rect
        // behaviour, and stops propagation. Click near the backdrop corner.
        const backdrop = getElement("fill-color-backdrop").getScreenRect()
        magerie.injectClick(backdrop.x + 8, backdrop.y + 8)
        flushAll()
        expect(cancels).toBe(1)
    })

    test("clicking inside the dialog body does not dismiss", () => {
        let cancels = 0
        mountTestHarness(
            <FillColorPicker
                initialColor="#112233"
                onConfirm={() => { /* noop */ }}
                onCancel={() => cancels++}
            />
        )
        click("fill-color-dialog")
        expect(cancels).toBe(0)
    })

    test("Escape key calls onCancel without first focusing an input", () => {
        let cancels = 0
        mountTestHarness(
            <KeybindingsHarness>
                <FillColorPicker
                    initialColor="#112233"
                    onConfirm={() => { /* noop */ }}
                    onCancel={() => cancels++}
                />
            </KeybindingsHarness>
        )
        pressKey("Escape", "Escape")
        expect(cancels).toBe(1)
    })

    test("Escape inside the hex input also calls onCancel", () => {
        let cancels = 0
        mountTestHarness(
            <KeybindingsHarness>
                <FillColorPicker
                    initialColor="#112233"
                    onConfirm={() => { /* noop */ }}
                    onCancel={() => cancels++}
                />
            </KeybindingsHarness>
        )
        click("fill-color-hex-input")
        pressKey("Escape", "Escape")
        expect(cancels).toBe(1)
    })

    // Regression: pins ColorPickerPanel's overlay-scope Escape against a
    // competing app-scope Escape (a lower key, as GRAPH_CANCEL is). Without
    // the scope the dialog stays open and the competitor fires.
    test("dialog's Escape wins over a competing app-scope Escape", () => {
        let cancels = 0
        let competingCalls = 0
        function CompetingRegistrar() {
            const kb = useKeybindings()
            useEffect(() => {
                kb.registerCallbackShortcut({
                    shortcut: "Escape",
                    id: "test-competing-fill-escape",
                    callback: () => { competingCalls++ },
                    scope: "app",
                })
                return () => kb.unregisterCallbackShortcut("test-competing-fill-escape")
            }, [kb])
            return null
        }
        mountTestHarness(
            <KeybindingsHarness>
                <CompetingRegistrar />
                <FillColorPicker
                    initialColor="#112233"
                    onConfirm={() => { /* noop */ }}
                    onCancel={() => cancels++}
                />
            </KeybindingsHarness>
        )
        pressKey("Escape", "Escape")
        expect(cancels).toBe(1)
        expect(competingCalls).toBe(0)
    })
})

describe("FillColorPicker: confirm", () => {
    test("confirm button passes the current color", () => {
        let confirmed = ""
        mountTestHarness(
            <FillColorPicker
                initialColor="#abcdef"
                onConfirm={(hex) => { confirmed = hex }}
                onCancel={() => { /* noop */ }}
            />
        )
        click("fill-color-confirm")
        expect(confirmed).toBe("#abcdef")
    })
})
