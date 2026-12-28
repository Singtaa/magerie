// Every way out of an inline value editor must leave the board's keys alive
// (#767: "after a while I can't even change the brush size down").
//
// The value editors (slider rows, number fields, the range slider, list-row
// rename, text fields) mount a TextInput while editing, and KeybindingsProvider
// drops printable shortcuts - [ and ] among them - while a text input has
// focus. If any exit leaves "a text input has focus" true with no input
// focused, the brackets are dead until something clears it. This walks each
// editor through each exit, then presses [. A number field (slider row,
// number field) keeps the keys after Enter or Escape (fieldKeys): its way
// out by either key is that key, then Escape.

import React, { useCallback, useState } from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, elementExists, getRect } from "./framework"
import { View, Text } from "magerie-react"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider, useShortcut, useIsTextInputFocused } from "../src/keybindings"
import { AppOverlayProvider } from "../src/components"
import { NodeSliderRow, NodeListRowLabel } from "../src/components/nodes"
import { NumberControl, BrushRangeSlider, TextControl } from "../src/node-graph/controls"

const registry = new CommandRegistry<{ timestamp: number }>()

let brackets = 0
let setShown: ((v: boolean) => void) | null = null

function Editors() {
    const [shown, setShownState] = useState(true)
    setShown = setShownState
    const focused = useIsTextInputFocused()
    useShortcut("[", useCallback(() => { brackets++ }, []), { scope: "app" })
    return (
        <View testID="ed-root" style={{ flex: 1, padding: 20, flexDirection: "row" }}>
            <Text testID="ed-flag" style={{ position: "absolute", left: -9999, top: -9999 }}>{String(focused)}</Text>
            {shown && (
                <View style={{ width: 260, gap: 12 }}>
                    <NodeSliderRow label="Size" value={40} min={1} max={200} step={1} valueTestID="ed-slider-val" onChange={() => {}} />
                    {/* No range: the drag-bar number field with its own editor (a ranged one is a slider row). */}
                    <NumberControl label="Count" value={4} step={1} valueTestID="ed-num-val" onChange={() => {}} />
                    <View testID="ed-range-host" style={{ width: 220, padding: 12 }}>
                        <BrushRangeSlider testID="ed-range" label="Range" minValue={0.25} maxValue={0.75} onChangeMin={() => {}} onChangeMax={() => {}} />
                    </View>
                    <NodeListRowLabel testID="ed-label" name="Layer 1" onRename={() => {}} />
                    <TextControl label="Name" value="abc" paramKey="ed" onChange={() => {}} />
                </View>
            )}
            {/* Focusable, like the board (`node-graph`): a press there takes focus. */}
            <View testID="ed-outside" focusable={true} style={{ flex: 1, height: 300, marginLeft: 40 }} />
        </View>
    )
}

function Harness() {
    const getContext = useCallback(() => ({ timestamp: 0 }), [])
    return (
        <CommandProvider getContext={getContext} registry={registry}>
            <KeybindingsProvider>
                <AppOverlayProvider>
                    <Editors />
                </AppOverlayProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function settle() {
    flushAll()
    advanceFrames(2)
    flushAll()
}

const flag = () => (magerie.findElementByTestId("ed-flag") as unknown as { getText(): string }).getText()

interface Editor { name: string, input: string, open: () => void, keepsKeys?: boolean }

const EDITORS: Editor[] = [
    { name: "slider row", input: "node-slider-edit", keepsKeys: true, open: () => { magerie.injectClickOnElement("ed-slider-val") } },
    { name: "number field", input: "number-control-edit", keepsKeys: true, open: () => { magerie.injectClickOnElement("ed-num-val") } },
    {
        name: "range slider", input: "range-slider-edit", open: () => {
            const r = getRect("ed-range-host")
            magerie.injectClick(r.x + 30, r.y + 18)
        },
    },
    {
        name: "list-row rename", input: "ed-label-input", open: () => {
            magerie.injectClickOnElement("ed-label")
            flushAll()
            magerie.injectClickOnElement("ed-label")
        },
    },
    { name: "text field", input: "text-control-edit-ed", open: () => { magerie.injectClickOnElement("text-control-body-ed") } },
]

/** A field that keeps the keys after `key` lets go on Escape. */
function keyOut(ed: Editor, key: string) {
    magerie.injectKey(key, key)
    if (!ed.keepsKeys) return
    settle()
    // Held: [ is still the field's.
    expect(flag()).toBe("true")
    magerie.injectKey("Escape", "Escape")
}

const EXITS: Array<{ name: string, run: (ed: Editor) => void }> = [
    { name: "Enter", run: (ed) => keyOut(ed, "Enter") },
    { name: "Escape", run: (ed) => keyOut(ed, "Escape") },
    {
        name: "a click outside (the canvas, a tool, a stroke start)", run: () => {
            const r = getRect("ed-outside")
            magerie.injectClick(r.x + r.width / 2, r.y + r.height / 2)
        },
    },
    { name: "the editor unmounting (node deleted or scrolled away)", run: () => { setShown?.(false) } },
    {
        name: "the window losing focus, then a click outside", run: () => {
            magerie.injectPointerCaptureLoss()
            flushAll()
            const r = getRect("ed-outside")
            magerie.injectClick(r.x + r.width / 2, r.y + r.height / 2)
        },
    },
]

describe("text-input flag: every editor exit leaves [ alive (#767)", () => {
    for (const ed of EDITORS) {
        for (const exit of EXITS) {
            test(`${ed.name}, out by ${exit.name}`, () => {
                brackets = 0
                magerie.setWindowSize(1280, 800)
                mountTestHarness(<Harness />)
                settle()
                // Liveness: [ works before, and the editor really opens.
                magerie.injectKey("[", "BracketLeft")
                settle()
                expect(brackets).toBe(1)
                ed.open()
                settle()
                expect(elementExists(ed.input)).toBe(true)
                expect(flag()).toBe("true")
                magerie.injectKey("[", "BracketLeft")   // typed into the field, not a shortcut
                settle()
                expect(brackets).toBe(1)

                exit.run(ed)
                settle()
                expect(elementExists(ed.input)).toBe(false)
                expect(flag()).toBe("false")
                magerie.injectKey("[", "BracketLeft")
                settle()
                expect(brackets).toBe(2)
            })
        }
    }
})
