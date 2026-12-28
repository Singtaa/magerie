// Renaming a layer inline (double-click its name in the Layers popover) is a
// normal text field: a click inside sets the caret, a drag inside selects,
// and neither ends the edit or moves a layer. Only Enter (commit), Escape
// (cancel) or a click outside (commit) end it. The selection highlight fits
// the field's height. The shared editor is NodeListRowLabel; mounted here
// under the app's overlay and keybindings providers, as in the app, since
// the click-outside backdrop lives in the overlay slot.

import React from "react"
import {
    describe, test, expect, mountTestHarness, elementExists, flushAll, advanceFrames,
    click, clickAt, pointerSequence, pressKey, getRect, getTextInputElement,
} from "./framework"
import { AppOverlayProvider, registerUiIcons, registerAppIcons } from "../src/components"
import { ThemeProvider, carbonTheme } from "../src/theme"
import { KeybindingsProvider } from "../src/keybindings"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { LayersPopover } from "../src/node-graph/LayersPopover"
import type { Layer, LayerAction } from "../src/nodes/io/image/layers"

registerUiIcons()
registerAppIcons()

const registry = new CommandRegistry<{}>()

function makeLayer(id: string): Layer {
    return {
        id, name: `Layer ${id}`, visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    }
}

const INPUT = "layer-name-input-b"

// Opens the rename on layer b; returns the actions dispatched from then on.
function openRename(): { actions: LayerAction[]; thumbDrags: string[] } {
    const actions: LayerAction[] = []
    const thumbDrags: string[] = []
    mountTestHarness(
        <CommandProvider getContext={() => ({})} registry={registry}>
            <KeybindingsProvider>
                <ThemeProvider theme={carbonTheme}>
                    <AppOverlayProvider>
                        <LayersPopover
                            layers={[makeLayer("a"), makeLayer("b"), makeLayer("c")]}
                            activeLayerId="a"
                            onAction={a => actions.push(a)}
                            onThumbnailDragOut={phase => thumbDrags.push(phase)}
                        />
                    </AppOverlayProvider>
                </ThemeProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
    advanceFrames(2)
    click("layer-name-b")
    click("layer-name-b")
    flushAll()
    advanceFrames(2)
    // Liveness: the edit is open with the whole name selected.
    expect(elementExists(INPUT)).toBe(true)
    expect(getTextInputElement(INPUT).getSelection()).toEqual({ start: 0, end: "Layer b".length })
    actions.length = 0
    thumbDrags.length = 0
    return { actions, thumbDrags }
}

const settle = () => { flushAll(); advanceFrames(2); flushAll() }

describe("layer rename inline edit: clicks and drags inside", () => {
    test("a click inside keeps the edit open and moves the caret there", () => {
        const { actions } = openRename()
        const r = getRect(INPUT)
        clickAt(r.x + 12, r.y + r.height / 2)
        settle()
        expect(elementExists(INPUT)).toBe(true)
        const sel = getTextInputElement(INPUT).getSelection()
        expect(sel.start).toBe(sel.end)                // a caret, not the select-all
        expect(sel.start).toBeLessThan("Layer b".length)
        expect(actions).toEqual([])                     // no rename, no select
    })

    test("a drag inside selects text and moves no layer", () => {
        const { actions, thumbDrags } = openRename()
        const r = getRect(INPUT)
        const y = r.y + r.height / 2
        pointerSequence([
            { type: "down", x: r.x + 8, y },
            { type: "move", x: r.x + 20, y },
            { type: "move", x: r.x + 34, y },
            { type: "move", x: r.x + 44, y },
            { type: "up", x: r.x + 44, y },
        ])
        settle()
        expect(elementExists(INPUT)).toBe(true)
        const sel = getTextInputElement(INPUT).getSelection()
        expect(sel.end - sel.start).toBeGreaterThan(0)
        expect(sel.end - sel.start).toBeLessThan("Layer b".length)   // the dragged span, not select-all
        expect(actions).toEqual([])
        expect(thumbDrags).toEqual([])
    })
})

describe("layer rename inline edit: what ends it", () => {
    test("Enter commits the typed name", () => {
        const { actions } = openRename()
        getTextInputElement(INPUT).setText("Sky")
        flushAll()
        pressKey("Enter", "Enter")
        settle()
        expect(elementExists(INPUT)).toBe(false)
        expect(actions).toEqual([{ type: "rename", layerId: "b", name: "Sky" }])
    })

    test("Escape cancels: the edit closes and nothing is renamed", () => {
        const { actions } = openRename()
        getTextInputElement(INPUT).setText("Sky")
        flushAll()
        pressKey("Escape", "Escape")
        settle()
        expect(elementExists(INPUT)).toBe(false)
        expect(actions.filter(a => a.type === "rename")).toEqual([])
    })

    test("a click outside commits the typed name", () => {
        const { actions } = openRename()
        getTextInputElement(INPUT).setText("Sky")
        flushAll()
        const pop = getRect("layer-row-b")
        clickAt(pop.x + pop.width + 200, pop.y + 300)
        settle()
        expect(elementExists(INPUT)).toBe(false)
        expect(actions.filter(a => a.type === "rename")).toEqual([{ type: "rename", layerId: "b", name: "Sky" }])
    })
})

describe("layer rename inline edit: the selection highlight", () => {
    test("fits the field's height, measured on screen", () => {
        openRename()
        const el = getTextInputElement(INPUT)
        const r = getRect(INPUT)
        // A column through the selected text; rows that change when the
        // selection goes from all to none are where the highlight drew.
        const x = Math.round(r.x + Math.min(30, r.width / 3))
        const y0 = Math.floor(r.y - 10), y1 = Math.ceil(r.y + r.height + 10)
        const column = () => {
            magerie.forceRender()
            const out: number[] = []
            for (let y = y0; y <= y1; y++) {
                const p = magerie.readPixel(x, y)
                out.push(p ? p.r * 65536 + p.g * 256 + p.b : -1)
            }
            return out
        }
        el.setSelection(0, "Layer b".length)
        const selected = column()
        el.setSelection(0, 0)
        const unselected = column()
        const lit = selected.map((v, i) => v !== unselected[i] ? y0 + i : -1).filter(y => y >= 0)
        // Liveness: the highlight drew in this column.
        expect(lit.length).toBeGreaterThan(4)
        expect(Math.min(...lit)).toBeGreaterThanOrEqual(Math.floor(r.y))
        expect(Math.max(...lit)).toBeLessThanOrEqual(Math.ceil(r.y + r.height) - 1)
    })
})
