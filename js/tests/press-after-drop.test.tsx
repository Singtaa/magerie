// A press right after a drop, with no layout between them, hits the dropped
// node where it now stands. The drop resets the drag offset at once while the
// node's new spot waits for layout; a press hit-tested in that window found
// the node where it stood before the drag and went to the board behind it (a
// box select). Windows runs Update twice a frame, so a person's quick second
// drag could land there, and so did a Record Mode replay's (record-format).

import React from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, advanceFrames, pointerSequence } from "./framework"
import { View } from "magerie-react"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import { getNodeGraphDebugState } from "./node-graph-utils"

/** A drag by (dx, dy) from (x, y), in 8 moves, as pointer samples. */
function drag(x: number, y: number, dx: number, dy: number) {
    return [
        { type: "down" as const, x, y, button: 0, buttons: 1 },
        ...Array.from({ length: 8 }, (_, i) => ({ type: "move" as const, x: x + (dx * (i + 1)) / 8, y: y + (dy * (i + 1)) / 8, button: 0, buttons: 1 })),
        { type: "up" as const, x: x + dx, y: y + dy, button: 0, buttons: 0 },
    ]
}

describe("A press right after a drop", () => {
    afterEach(() => releaseBoard())

    test("hits the dropped node at its new spot, with no layout between the release and the press", () => {
        const start = { nodes: [createGraphNode({ type: "noise", x: 200, y: 200, id: "n1" })], connections: [] } as unknown as Graph
        const applied = { current: null } as React.MutableRefObject<Graph | null>
        mountTestHarness(
            <View style={{ width: 1280, height: 800 }}>
                <GraphContentAreaBoard graph={start} activeTool="pointer" appliedRef={applied} />
            </View>,
        )
        flushAll()
        advanceFrames(3)
        const r0 = magerie.findElementByTestId("node-n1")!.getScreenRect()
        const scale = getNodeGraphDebugState().viewport.scale
        // Near the title, as the record-format fixture grabs it.
        const x = r0.x + 108, y = r0.y + 12
        // Far enough that the second press, at the first drop's spot, is off
        // the node's old rect (216 wide).
        const d1 = { x: 160, y: 40 }, d2 = { x: 80, y: 120 }
        // The second drag starts where the first dropped: one burst, with no
        // flush, layout or frame between the release and the press.
        pointerSequence([...drag(x, y, d1.x, d1.y), ...drag(x + d1.x, y + d1.y, d2.x, d2.y)], { flush: "none" })
        flushAll()
        advanceFrames(2)
        const n1 = (applied.current ?? start).nodes.find((n) => n.id === "n1")!
        // Both moves landed: the second press took the node, not the board.
        expect([Math.round(n1.x - 200), Math.round(n1.y - 200)]).toEqual([Math.round((d1.x + d2.x) / scale), Math.round((d1.y + d2.y) / scale)])
    })
})
