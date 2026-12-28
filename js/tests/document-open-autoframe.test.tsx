// A board opens fitted (hero plan verification, 6 Oct).
//
// A document open mounts the board with autoFrameKey set, and the first
// layout frames every node. It went through F's toggle with the mode primed
// to "fit", and the toggle's next step from "fit" is centre at 100%: since
// March a reopened board opened at full size around its middle, with most
// nodes off screen. It now opens fitted, and F still alternates from there.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, pressKey, getRect } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { getNodeGraphDebugState } from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"

const WINDOW = { width: 1280, height: 800 }

/** Three nodes spread wider than the window, so a fit has to zoom out. */
function wideGraph(): Graph {
    const node = (id: string, x: number, y: number) => ({
        id, type: "noise", x, y, width: 200, height: 100, label: id,
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" as const }],
    })
    return { nodes: [node("left", 0, 0), node("middle", 1500, 600), node("right", 3000, 0)], connections: [] }
}

function onScreen(id: string): boolean {
    const r = getRect(`node-${id}`)
    return r.x >= 0 && r.y >= 0 && r.x + r.width <= WINDOW.width && r.y + r.height <= WINDOW.height
}

describe("document open frames the whole board", () => {
    test("every node is on screen at a zoom below 100%, and F then alternates centre and fit", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={wideGraph()} autoFrameKey={0} />)
        flushAll()
        const opened = getNodeGraphDebugState().viewport
        expect(opened.scale < 1).toBe(true)
        expect(["left", "middle", "right"].filter(id => !onScreen(id))).toEqual([])

        pressKey("f", "KeyF")
        flushAll()
        expect(getNodeGraphDebugState().viewport.scale).toBe(1)   // F from fit: centre at 100%
        expect(onScreen("left")).toBe(false)

        pressKey("f", "KeyF")
        flushAll()
        expect(getNodeGraphDebugState().viewport.scale).toBeCloseTo(opened.scale, 3)
    })
})
