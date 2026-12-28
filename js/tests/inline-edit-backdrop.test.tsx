// Every inline value edit is a normal text field: a click inside sets the
// caret, a drag inside selects, and neither ends the edit or moves the
// control. Only Enter (commit), Escape (cancel) or a click outside (commit)
// end it. One case per editor with its own click-outside backdrop (the
// slider row's typed value, Number mode, a colour's hex, a range slider's
// end), each mounted under the app's overlay and keybindings providers, as
// in the app: the backdrop lives in the overlay slot. The layer rename's
// pins are layer-rename-inline-edit.test.tsx.

import React from "react"
import {
    describe, test, expect, mountTestHarness, elementExists, flushAll, advanceFrames,
    clickAt, pointerSequence, pressKey, getRect, getTextInputElement,
} from "./framework"
import { View } from "magerie-react"
import { AppOverlayProvider, NodeColorEditor, registerUiIcons, registerAppIcons } from "../src/components"
import { ThemeProvider, carbonTheme } from "../src/theme"
import { KeybindingsProvider } from "../src/keybindings"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { NumberControl, BrushRangeSlider } from "../src/node-graph/controls"

registerUiIcons()
registerAppIcons()

const registry = new CommandRegistry<{}>()

interface Change { value: unknown; phase?: string }

interface Case {
    name: string
    /** The TextInput the edit opens. */
    field: string
    render: (changes: Change[]) => React.ReactElement
    /** Opens the edit (the field exists after). */
    open: () => void
    /** What a typed `typed` commits as. */
    typed: string
    committed: unknown
    /** The field centres its text (a drag at its left edge would sweep
     *  empty space). */
    textCentred?: boolean
}

const fmt = (v: number) => v.toFixed(4)
const record = (changes: Change[]) => (value: unknown, phase?: string) => { changes.push({ value, phase }) }

const clickCentre = (id: string) => {
    const r = getRect(id)
    clickAt(r.x + r.width / 2, r.y + r.height / 2)
}

const CASES: Case[] = [
    {
        name: "a slider row's typed value (NodeSliderRow)",
        field: "node-slider-edit",
        render: changes => (
            <NumberControl label="Amount" value={0.5} min={0} max={1} step={0.0001} formatValue={fmt}
                valueTestID="sweep-slider-value" onChange={record(changes)} />
        ),
        open: () => clickCentre("sweep-slider-value"),
        typed: "0.25",
        committed: 0.25,
    },
    {
        name: "a Number-mode value (NumberControl)",
        field: "number-control-edit",
        render: changes => (
            <NumberControl label="Offset" value={12.5} step={0.0001} formatValue={fmt}
                valueTestID="sweep-number-value" onChange={record(changes)} />
        ),
        open: () => clickCentre("sweep-number-value"),
        typed: "3",
        committed: 3,
    },
    {
        name: "a colour's hex (NodeColorEditor)",
        field: "sweep-color-edit",
        render: changes => (
            <NodeColorEditor value="#336699" onChange={record(changes)} testIDPrefix="sweep-color" swatchTestID="sweep-color-swatch" />
        ),
        open: () => clickCentre("sweep-color-value-hit"),
        typed: "#00ff00",
        committed: "#00ff00",
    },
    {
        name: "a range slider's end (BrushRangeSlider)",
        field: "range-slider-edit",
        render: changes => (
            <BrushRangeSlider testID="sweep-range" label="Size" minValue={0.25} maxValue={0.75} formatValue={fmt}
                parseValue={parseFloat} onChangeMin={record(changes)} onChangeMax={() => { }} />
        ),
        // The min value sits at the label row's left (brush-range-slider-edit.test).
        open: () => {
            const host = getRect("sweep-host")
            clickAt(host.x + 30, host.y + 18)
        },
        typed: "0.5",
        committed: 0.5,
        textCentred: true,
    },
]

const settle = () => { flushAll(); advanceFrames(2); flushAll() }

// Mounts the case and opens its edit; returns the changes from then on.
function openEdit(c: Case): Change[] {
    const changes: Change[] = []
    mountTestHarness(
        <CommandProvider getContext={() => ({})} registry={registry}>
            <KeybindingsProvider>
                <ThemeProvider theme={carbonTheme}>
                    <AppOverlayProvider>
                        <View testID="sweep-host" style={{ width: 260, padding: 12 }}>
                            {c.render(changes)}
                        </View>
                    </AppOverlayProvider>
                </ThemeProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
    advanceFrames(2)
    c.open()
    settle()
    // Liveness: the edit is open.
    expect(elementExists(c.field)).toBe(true)
    changes.length = 0
    return changes
}

for (const c of CASES) {
    describe(`inline edit, ${c.name}: clicks and drags inside`, () => {
        test("a click inside keeps the edit open and leaves a caret there", () => {
            const changes = openEdit(c)
            const r = getRect(c.field)
            clickAt(r.x + 10, r.y + r.height / 2)
            settle()
            expect(elementExists(c.field)).toBe(true)
            const el = getTextInputElement(c.field)
            const sel = el.getSelection()
            expect(sel.start).toBe(sel.end)
            expect(sel.start).toBeLessThan(el.getText().length)
            expect(changes.filter(ch => ch.phase !== "live")).toEqual([])
        })

        test("a drag inside selects text and changes no value", () => {
            const changes = openEdit(c)
            const r = getRect(c.field)
            const y = r.y + r.height / 2
            const x = c.textCentred ? r.x + r.width / 2 - 14 : r.x + 8
            pointerSequence([
                { type: "down", x, y },
                { type: "move", x: x + 8, y },
                { type: "move", x: x + 16, y },
                { type: "move", x: x + 22, y },
                { type: "up", x: x + 22, y },
            ])
            settle()
            expect(elementExists(c.field)).toBe(true)
            const el = getTextInputElement(c.field)
            const sel = el.getSelection()
            expect(sel.end - sel.start).toBeGreaterThan(0)
            expect(sel.end - sel.start).toBeLessThan(el.getText().length)
            expect(changes).toEqual([])
        })
    })

    describe(`inline edit, ${c.name}: what ends it`, () => {
        test("Enter commits the typed value", () => {
            const changes = openEdit(c)
            getTextInputElement(c.field).setText(c.typed)
            flushAll()
            pressKey("Enter", "Enter")
            settle()
            expect(elementExists(c.field)).toBe(false)
            expect(changes.filter(ch => ch.phase !== "live").map(ch => ch.value)).toContain(c.committed)
        })

        test("Escape cancels: the edit closes and nothing is committed", () => {
            const changes = openEdit(c)
            getTextInputElement(c.field).setText(c.typed)
            flushAll()
            pressKey("Escape", "Escape")
            settle()
            expect(elementExists(c.field)).toBe(false)
            expect(changes.filter(ch => ch.phase !== "live" && ch.value === c.committed)).toEqual([])
        })

        test("a click outside commits the typed value", () => {
            const changes = openEdit(c)
            getTextInputElement(c.field).setText(c.typed)
            flushAll()
            const host = getRect("sweep-host")
            clickAt(host.x + host.width + 200, host.y + 300)
            settle()
            expect(elementExists(c.field)).toBe(false)
            expect(changes.filter(ch => ch.phase !== "live").map(ch => ch.value)).toContain(c.committed)
        })
    })
}
