// A number field keeps the keys as Figma's do (editing W, Tab jumps to H):
// - Tab, while editing, commits and opens the next field in reading order
//   with its text selected; Shift+Tab goes back.
// - Enter commits and Escape drops the typing; either way the editor closes
//   and the field keeps the keys (held). Tab then goes on, and a typed key
//   opens it with that key.
// - Escape again lets go: the keys go back to what had them, so the board's
//   Escape works again. A click on another field opens it at once; focus
//   going elsewhere lets go.
// While a field has the keys, the board's Tab, Escape and letters do not
// fire. Number mode (NumberControl's bar) and slider rows (NodeSliderRow)
// alike: the keys live in components/nodes/fieldKeys.tsx.

import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, elementExists, flushAll, advanceFrames, click, type, pressKey } from "./framework"
import { View } from "magerie-react"
import { AppOverlayProvider, registerUiIcons, registerAppIcons } from "../src/components"
import { ThemeProvider, carbonTheme } from "../src/theme"
import { KeybindingsProvider, useScope, useShortcut } from "../src/keybindings"
import { scopesForTests } from "../src/keybindings/testing"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { NumberControl } from "../src/node-graph/controls"

registerUiIcons()
registerAppIcons()

const registry = new CommandRegistry<{}>()
const SHIFT = magerie.Modifier.Shift

const board = { tab: 0, escape: 0, letter: 0 }

/** What each field committed last. */
let committed: Record<string, number> = {}

/** The board under the fields: its own Tab, Escape and a letter key. */
function Board({ children }: { children: React.ReactNode }) {
    useScope("board", true)
    useShortcut("Tab", () => { board.tab++ }, { scope: "board" })
    useShortcut("Escape", () => { board.escape++ }, { scope: "board" })
    useShortcut("V", () => { board.letter++ }, { scope: "board" })
    return (
        <View testID="board" focusable={true} style={{ width: 420, padding: 12 }}>
            {children}
        </View>
    )
}

/** Four fields in two rows, as a Frame's inspector shows them: X Y, then
 *  W H. Number mode, or slider rows with `sliders`. */
function Fields({ sliders }: { sliders: boolean }) {
    const [v, setV] = useState({ x: 10, y: 20, w: 30, h: 40 })
    const field = (k: "x" | "y" | "w" | "h") => (
        <NumberControl
            label={k.toUpperCase()}
            value={v[k]}
            min={sliders ? 0 : undefined}
            max={sliders ? 1000 : undefined}
            inRow
            valueTestID={`f-${k}`}
            onChange={(n, phase) => {
                if (phase === "live") return
                committed[k] = n
                setV(p => ({ ...p, [k]: n }))
            }}
        />
    )
    return (
        <View>
            <View style={{ flexDirection: "row", gap: 8 }}>{field("x")}{field("y")}</View>
            <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>{field("w")}{field("h")}</View>
        </View>
    )
}

const EDIT = { bar: "number-control-edit", slider: "node-slider-edit" }

function mount(sliders = false) {
    board.tab = 0
    board.escape = 0
    board.letter = 0
    committed = { x: 10, y: 20, w: 30, h: 40 }
    mountTestHarness(
        <CommandProvider getContext={() => ({})} registry={registry}>
            <KeybindingsProvider>
                <ThemeProvider theme={carbonTheme}>
                    <AppOverlayProvider>
                        <Board><Fields sliders={sliders} /></Board>
                    </AppOverlayProvider>
                </ThemeProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
    flushAll()
    advanceFrames(2)
    magerie.setFocusByTestId("board")
    flushAll()
}

const settle = () => { flushAll(); advanceFrames(2); flushAll() }

function key(k: string, code: string, modifiers?: number) {
    pressKey(k, code, modifiers)
    settle()
}

/** Opens a field's editor the way a click on its value does. */
function open(k: string) {
    click(`f-${k}`)
    settle()
}

/** The open editor's text, typed over its selection. */
function typeOver(editor: string, text: string) {
    type(editor, text)
    settle()
}

for (const sliders of [false, true]) {
    const editor = sliders ? EDIT.slider : EDIT.bar
    const kind = sliders ? "slider rows" : "number fields"

    describe(`${kind}: Tab, Enter and Escape keep the keys in the fields`, () => {
        test("Tab while editing commits and opens the next field, its text selected; Shift+Tab goes back", () => {
            mount(sliders)
            open("w")
            typeOver(editor, "33")
            key("Tab", "Tab")
            expect(committed.w).toBe(33)
            // H is open, its text selected: what is typed replaces it.
            expect(elementExists(editor)).toBe(true)
            typeOver(editor, "44")
            key("Shift+Tab", "Tab", SHIFT)
            expect(committed.h).toBe(44)
            // Back on W, its text selected.
            typeOver(editor, "35")
            key("Enter", "Enter")
            expect(committed.w).toBe(35)
            expect(board.tab).toBe(0)
        })

        test("Enter commits and the field keeps the keys; Tab then opens the next field", () => {
            mount(sliders)
            open("w")
            typeOver(editor, "31")
            key("Enter", "Enter")
            expect(committed.w).toBe(31)
            // Held: the editor closed, the field has the keys.
            expect(elementExists(editor)).toBe(false)
            expect(magerie.getFocusedTestId?.()).toBe(`${editor}-held`)
            expect(scopesForTests()).toContain("text")
            key("Tab", "Tab")
            typeOver(editor, "41")
            key("Enter", "Enter")
            expect(committed.h).toBe(41)
            // W kept what Enter committed.
            expect(committed.w).toBe(31)
            expect(board.tab).toBe(0)
        })

        test("Escape cancels the typing and the field keeps the keys; Tab then opens the next field", () => {
            mount(sliders)
            open("w")
            typeOver(editor, "99")
            key("Escape", "Escape")
            expect(committed.w).toBe(30)
            expect(elementExists(editor)).toBe(false)
            expect(magerie.getFocusedTestId?.()).toBe(`${editor}-held`)
            expect(board.escape).toBe(0)
            key("Tab", "Tab")
            typeOver(editor, "42")
            key("Enter", "Enter")
            expect(committed.h).toBe(42)
            expect(committed.w).toBe(30)
        })

        test("a second Escape lets go: the keys are back with the board, and its Escape works", () => {
            mount(sliders)
            open("w")
            typeOver(editor, "99")
            key("Escape", "Escape")
            key("Escape", "Escape")
            expect(elementExists(editor)).toBe(false)
            expect(committed.w).toBe(30)
            expect(scopesForTests()).not.toContain("text")
            expect(magerie.getFocusedTestId?.()).toBe("board")
            expect(board.escape).toBe(0)
            key("Escape", "Escape")
            expect(board.escape).toBe(1)
        })

        test("while a field has the keys, the board's Tab, Escape and letters do not fire", () => {
            mount(sliders)
            open("w")
            key("Enter", "Enter")
            key("v", "KeyV")
            key("Escape", "Escape")
            expect(board.letter).toBe(0)
            expect(board.escape).toBe(0)
            // Liveness: let go, the same keys reach the board.
            key("Escape", "Escape")
            key("v", "KeyV")
            key("Tab", "Tab")
            expect(board.letter).toBe(1)
            expect(board.tab).toBe(1)
        })

        test("a key typed into a held field opens it on that key", () => {
            mount(sliders)
            open("w")
            key("Enter", "Enter")
            typeOver(`${editor}-held`, "3")
            expect(elementExists(editor)).toBe(true)
            typeOver(editor, "7")
            key("Enter", "Enter")
            expect(committed.w).toBe(37)
        })

        test("a held field: a click on another field opens it at once; a click on the board lets go", () => {
            mount(sliders)
            open("w")
            key("Enter", "Enter")
            open("h")
            expect(elementExists(editor)).toBe(true)
            typeOver(editor, "45")
            key("Enter", "Enter")
            expect(committed.h).toBe(45)
            // Held on H; the board takes focus on a click, and the field
            // lets go.
            magerie.setFocusByTestId("board")
            settle()
            expect(scopesForTests()).not.toContain("text")
            key("Escape", "Escape")
            expect(board.escape).toBe(1)
        })

        test("reading order: Tab from the end of a row goes to the start of the next, and round from the last", () => {
            mount(sliders)
            open("y")
            typeOver(editor, "21")
            key("Tab", "Tab")
            typeOver(editor, "32")
            key("Tab", "Tab")
            typeOver(editor, "43")
            key("Tab", "Tab")
            typeOver(editor, "11")
            key("Enter", "Enter")
            expect([committed.x, committed.y, committed.w, committed.h]).toEqual([11, 21, 32, 43])
        })
    })
}
