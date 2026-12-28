// The text raster scale is process-global test state, and the runner resets
// it before every top-level suite (the runner's suite globals, framework/suite-globals.ts).
//
// A zoomed board sets it: 500 ms after a zoom stops, NodeGraph calls
// `magerie.setTextRasterScale(viewportScale)` so its text is crisp. Every Text
// made after that, screen-space UI included, is measured at it, and the scale
// stays when the board unmounts. So a suite that pinched a board and ran long
// enough for the timer left it set for the next suite in its shard. Measured:
// after the paced-paint pinch suite (mcp-paint-paced.test.tsx, scale 1.05),
// the Shader node's context menu in sl-source-file measured its 15 px labels
// at 12 to 13 px instead of 11, ran 5 px taller and failed its containment
// check, but only in the shard composition that put the two together.
//
// Since #737 layout no longer follows the raster scale (it only changes how
// glyphs rasterize), so these read the scale itself (getTextRasterScale) and
// pin that a fresh Text measures the same either way.

import React from "react"
import { View, Text } from "magerie-react"
import { describe, test, expect, flushAll, mountTestHarness, skip, wallSleep, notInRun } from "./framework"
import { getRect } from "./framework/utils"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"

/** Past the board's 500 ms re-raster debounce. */
const PAST_DEBOUNCE_MS = 700
/** The paced-paint suite's pinch: leaves the scale at 1.05, which measured a
 *  15 px Text 12 px tall instead of 11 before #737. */
const PINCH = 0.05
const LEAKED_SCALE = 1.05

function Probe() {
    return <Text testID="raster-probe" style={{ fontSize: 15 }}>Copy</Text>
}

/** A fresh probe's height: a Text already laid out keeps its size, so the
 *  probe is mounted anew for every reading. */
function freshProbeHeight(): number {
    mountTestHarness(<View style={{ width: 900, height: 600 }}><Probe /></View>)
    flushAll()
    magerie.flushLayout()
    return getRect("raster-probe").height
}

/** Set by the suite that leaves the scale behind, when it ran in this
 *  process (a sharded run may put the two suites in different shards). */
let leftBehind: { baseline: number } | null = null

describe("text raster scale: a zoomed board sets it for every Text after", () => {
    test("a pinch re-rasters text after the debounce, and the scale outlives the board", async () => {
        magerie.setTextRasterScale(1)
        const baseline = freshProbeHeight()
        const graph = { nodes: [createGraphNode({ type: "number", x: 80, y: 80, id: "n1" })], connections: [] } as unknown as Graph
        mountTestHarness(<View style={{ width: 900, height: 600 }}><NodeGraph initialGraph={graph} /></View>)
        flushAll()
        try {
            magerie.injectMagnifyOnElement("node-graph", PINCH)
            flushAll()
            await wallSleep(PAST_DEBOUNCE_MS)
            flushAll()
            // The board is gone, and the scale it set is still in effect.
            expect(`scale after the board ${magerie.getTextRasterScale() > 1 ? "raised" : "UNCHANGED"}`).toBe("scale after the board raised")
            // A Text made now still measures as at scale 1 (#737).
            expect(`probe height ${freshProbeHeight()}`).toBe(`probe height ${baseline}`)
        } finally {
            magerie.setTextRasterScale(1)
        }
    })
})

describe("text raster scale: a suite that leaves it set", () => {
    test("sets the scale a pinched board would and does not put it back", () => {
        magerie.setTextRasterScale(1)
        const baseline = freshProbeHeight()
        magerie.setTextRasterScale(LEAKED_SCALE)
        // Liveness: the scale is left set; a fresh Text measures as at 1 (#737).
        expect(Math.abs(magerie.getTextRasterScale() - LEAKED_SCALE) < 1e-4).toBe(true)
        expect(`probe height ${freshProbeHeight()}`).toBe(`probe height ${baseline}`)
        leftBehind = { baseline }
    })
})

describe("text raster scale: the next suite starts at 1", () => {
    test("a fresh Text measures as it does at scale 1", () => {
        if (!leftBehind) return skip(notInRun("the suite that leaves the scale set"))
        // The runner put the scale back before this suite (its suite global).
        expect(magerie.getTextRasterScale()).toBe(1)
        expect(`probe height ${freshProbeHeight()}`).toBe(`probe height ${leftBehind.baseline}`)
        magerie.setTextRasterScale(1)
    })
})
