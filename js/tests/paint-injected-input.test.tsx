// Injected pointer input is never judged against the physical cursor (#488).
//
// #488's replay classifier compares each stroke sample with the live pointer
// and drops one lagging far behind it. Injected input (tests, benches, the
// dev-ui / agent CLI) does not move that pointer, so once an injected stroke
// passed within STALE_CLASSIFY_PX of wherever the person at the machine left
// the mouse, the classifier trusted the cursor and dropped every later sample
// farther than that from it: the stroke stopped short, by an amount that
// depended on where the mouse happened to be. The native injection bindings
// now mark each event `injected`, and the classifier skips those samples.
// Real input keeps the protection (pinned in paint-live-pointer.test.tsx).

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, pointerSequence } from "./framework"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode, type Graph } from "../src/node-graph"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { livePointerCatchup, STALE_CLASSIFY_PX } from "../src/node-graph/hooks/paintLivePointer"

const emptyRegistry = new CommandRegistry<{}>()
// Wide enough that the stroke runs well past STALE_CLASSIFY_PX on both sides
// of the parked cursor.
const node = createGraphNode({ type: "image", x: 60, y: 60, id: "img-inj" })
const graph: Graph = { nodes: [{ ...node, width: 800, height: 520 }], connections: [] }

function Board() {
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View style={{ width: 1100, height: 760 }}>
                    <NodeGraph initialGraph={graph} onAction={() => {}} toolMode="brush" />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

const differs = (a: { r: number, g: number, b: number } | null, b: { r: number, g: number, b: number } | null) =>
    !!a && !!b && (a.r !== b.r || a.g !== b.g || a.b !== b.b)

describe("injected pointer input is never judged against the physical cursor (#488)", () => {
    test("an injected stroke past a parked cursor paints its whole length", () => {
        mountTestHarness(<Board />)
        flushAll()
        advanceFrames(3)
        flushAll()
        const r = magerie.findElementByTestId("node-img-inj")!.getScreenRect()
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        const half = Math.min(150, r.width * 0.4)
        // Far enough past the cursor that a classified sample would be dropped.
        expect(half > STALE_CLASSIFY_PX * 1.5).toBe(true)
        magerie.forceRender()
        const beforeStart = magerie.readPixel(cx - half + 20, cy)
        const beforeEnd = magerie.readPixel(cx + half - 20, cy)
        // The person's mouse, parked in the middle of the stroke's path.
        livePointerCatchup.setPointerSource(() => ({ x: cx, y: cy, buttons: 0 }))
        let dropped = -1
        try {
            pointerSequence([{ type: "down", x: cx - half, y: cy, pressure: 1 }])
            const steps = 30
            for (let i = 1; i <= steps; i++) {
                pointerSequence([{ type: "move", x: cx - half + (2 * half * i) / steps, y: cy, pressure: 1 }])
                advanceFrames(1)
            }
            dropped = livePointerCatchup.droppedStaleCount()
            pointerSequence([{ type: "up", x: cx + half, y: cy, pressure: 1 }])
            advanceFrames(3)
            flushAll()
        } finally {
            livePointerCatchup.setPointerSource(null)
        }
        magerie.forceRender()
        const afterStart = magerie.readPixel(cx - half + 20, cy)
        const afterEnd = magerie.readPixel(cx + half - 20, cy)
        // Liveness: the stroke painted where it began, before the cursor.
        expect(differs(beforeStart, afterStart)).toBe(true)
        expect(dropped).toBe(0)
        // The claim: it also painted past the parked cursor, to its end.
        expect(differs(beforeEnd, afterEnd)).toBe(true)
    })
})
