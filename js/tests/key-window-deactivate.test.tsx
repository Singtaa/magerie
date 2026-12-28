// The window losing the keyboard (Cmd+Tab, Alt+Tab) lets go of every key
// still down, on both platforms: a release that happens in another app
// never reaches us, so a Space held through the switch would leave the
// board panning on the next press.

import React from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, pointerSequence } from "./framework"
import { getNodeGraphDebugState, NodeGraphWithProviders } from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"

const graph = (): Graph => ({
    nodes: [{ id: "node-a", type: "noise", x: 100, y: 100, width: 160, height: 80, label: "Node A", inputs: [], outputs: [{ id: "out", name: "Output", type: "image" }] }],
    connections: [],
})

/** A left drag in empty board, right of node-a; how far the view moved. */
function dragMoves() {
    const before = getNodeGraphDebugState().viewport
    pointerSequence([{ type: "down", x: 350, y: 200 }, { type: "move", x: 420, y: 250 }, { type: "move", x: 500, y: 300 }, { type: "up", x: 500, y: 300 }])
    const after = getNodeGraphDebugState().viewport
    return { x: after.x - before.x, y: after.y - before.y }
}

describe("key window deactivate", () => {
    beforeEach(() => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph()} />)
        magerie.setFocusByTestId("node-graph")
        flushAll()
    })

    test("with Space held, a drag pans", () => {
        magerie.injectKeyboardEvent("down", " ", "Space")
        flushAll()
        expect(dragMoves()).toEqual({ x: 150, y: 100 })
        magerie.injectKeyboardEvent("up", " ", "Space")
        flushAll()
    })

    test("a Space held when the window loses the keyboard is let go: the next drag does not pan", () => {
        magerie.injectKeyboardEvent("down", " ", "Space")
        flushAll()
        magerie.injectWindowDeactivate()
        flushAll()
        expect(dragMoves()).toEqual({ x: 0, y: 0 })
    })
})
