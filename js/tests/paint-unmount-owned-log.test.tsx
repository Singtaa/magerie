// A board unmounted mid-stroke with its OWN ActionLog (#767, found on Windows).
//
// A NodeGraph given no actionLog makes its own and releases it at unmount.
// Since 3af47f99 the unmount also ends a live stroke, and that stroke's commit
// reads the log. The release ran first (its cleanup was declared earlier), so
// the commit read a released handle and threw "cannot read property canUndo
// of null". Production passes the document's log; tests and examples do not.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, pointerSequence } from "./framework"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode, type Graph } from "../src/node-graph"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"

const emptyRegistry = new CommandRegistry<{}>()
const graph: Graph = { nodes: [createGraphNode({ type: "image", x: 200, y: 160, id: "img-owned" })], connections: [] }

function Board() {
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View style={{ width: 900, height: 700 }}>
                    <NodeGraph initialGraph={graph} onAction={() => {}} toolMode="brush" />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describe("a board with its own ActionLog, unmounted mid-stroke (#767)", () => {
    test("the live stroke ends without touching the released log", () => {
        mountTestHarness(<Board />)
        flushAll()
        advanceFrames(3)
        flushAll()
        const r = magerie.findElementByTestId("node-img-owned")!.getScreenRect()
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        magerie.forceRender()
        const before = magerie.readPixel(cx, cy)
        pointerSequence([{ type: "down", x: cx - 30, y: cy, pressure: 1 }])
        for (let i = 1; i <= 6; i++) {
            pointerSequence([{ type: "move", x: cx - 30 + i * 10, y: cy, pressure: 1 }])
        }
        // Liveness: the stroke is on screen and the pen is still down.
        advanceFrames(2)
        magerie.forceRender()
        const during = magerie.readPixel(cx, cy)
        expect(!!before && !!during && (before.r !== during.r || before.g !== during.g || before.b !== during.b)).toBe(true)
        let thrown: unknown = null
        try {
            mountTestHarness(<View />)
            flushAll()
        } catch (e) {
            thrown = e
        }
        expect(thrown === null ? "" : String(thrown)).toBe("")
        pointerSequence([{ type: "up", x: cx + 30, y: cy, pressure: 1 }])
    })
})
