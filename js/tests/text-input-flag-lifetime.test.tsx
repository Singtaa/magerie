// The "a field has the keys" flag (keybindings/textInputFocus.ts) is one
// truth and never outlives its writer: a field editor that opens on a press
// sets it before its TextInput focuses, so it clears its own early flag when
// it unmounts still open, and a KeybindingsProvider starts with no field
// focused. A stale flag drops every board shortcut and the board's raw Tab
// and Space (Space+drag stops panning).

import React, { useState } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, click, pointerSequence } from "./framework"
import { getNodeGraphDebugState, NodeGraphWithProviders } from "./node-graph-utils"
import { NodeParameters } from "../src/node-graph"
import { KeybindingsProvider, isTextInputFocused, setTextInputFocused, useTextInputFocus } from "../src/keybindings"
import { CommandProvider, CommandRegistry } from "../src/commands"
import type { Graph } from "../src/node-graph/types"

const board = (): Graph => ({
    nodes: [{
        id: "node-a", type: "noise", x: 100, y: 100, width: 160, height: 80, label: "Node A",
        inputs: [], outputs: [{ id: "out", name: "Output", type: "image" }],
    }],
    connections: [],
})

const emptyRegistry = new CommandRegistry<{}>()

/** A keybindings provider with no commands registered. */
function Keys({ children }: { children?: React.ReactNode }) {
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>{children}</KeybindingsProvider>
        </CommandProvider>
    )
}

function blurParams() {
    return <NodeParameters nodeId="b1" nodeType="blur" params={{ radius: 5, quality: "medium" }} onChange={() => {}} />
}

/** Opens the Blur radius slider's typed-value editor. */
function openSliderEditor() {
    click("driven-value-b1-radius")
    expect(magerie.findElementByTestId("node-slider-edit")).toBeTruthy()
}

/** Space+drag on empty board; returns how far the view moved. */
function spaceDragPan(): { dx: number; dy: number } {
    magerie.setFocusByTestId("node-graph")
    flushAll()
    const before = getNodeGraphDebugState().viewport
    magerie.injectKeyboardEvent("down", " ", "Space")
    flushAll()
    pointerSequence([
        { type: "down", x: 350, y: 200 },
        { type: "move", x: 500, y: 300 },
        { type: "up", x: 500, y: 300 },
    ])
    magerie.injectKeyboardEvent("up", " ", "Space")
    flushAll()
    const after = getNodeGraphDebugState().viewport
    return { dx: after.x - before.x, dy: after.y - before.y }
}

let hideParams: (() => void) | null = null

function Unmountable() {
    const [shown, setShown] = useState(true)
    hideParams = () => setShown(false)
    return <Keys>{shown ? blurParams() : null}</Keys>
}

describe("the text-input flag never outlives its writer", () => {
    // Each case starts clean, so its red is its own, not a neighbour's stale flag.
    beforeEach(() => setTextInputFocused(false))

    test("a slider editor left open, then a new board: Space+drag pans", () => {
        mountTestHarness(blurParams())
        openSliderEditor()
        expect(isTextInputFocused()).toBe(true)
        mountTestHarness(<NodeGraphWithProviders initialGraph={board()} />)
        expect(isTextInputFocused()).toBe(false)
        expect(spaceDragPan()).toEqual({ dx: 150, dy: 100 })
    })

    test("a slider row that unmounts with its editor open clears the flag", () => {
        mountTestHarness(<Unmountable />)
        openSliderEditor()
        expect(isTextInputFocused()).toBe(true)
        hideParams!()
        flushAll()
        expect(magerie.findElementByTestId("node-slider-edit")).toBeFalsy()
        expect(isTextInputFocused()).toBe(false)
    })

    test("a KeybindingsProvider mounts with no field focused", () => {
        mountTestHarness(<Keys />)
        setTextInputFocused(true)
        expect(isTextInputFocused()).toBe(true)
        mountTestHarness(<NodeGraphWithProviders initialGraph={board()} />)
        expect(isTextInputFocused()).toBe(false)
        expect(spaceDragPan()).toEqual({ dx: 150, dy: 100 })
    })

    test("useTextInputFocus writes the flag the board's raw keys read", () => {
        let focus: ReturnType<typeof useTextInputFocus> | null = null
        function Field() {
            focus = useTextInputFocus()
            return null
        }
        mountTestHarness(<Keys><Field /></Keys>)
        focus!.onFocus()
        flushAll()
        expect(isTextInputFocused()).toBe(true)
        focus!.onBlur()
        flushAll()
        expect(isTextInputFocused()).toBe(false)
    })
})
