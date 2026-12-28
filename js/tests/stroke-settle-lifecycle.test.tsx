// Post-lift taper settle (#552) — usePainting lifecycle pins.
//
// While a stroke settles after pen-up, its COMMIT (session.commit + the undo
// action) is held; it must land exactly once at settle end, and any
// interrupting stroke must fast-forward it first. strokeSettle is opt-in on
// NodeGraph (default off), so only this file exercises the deferred path.
//
// Timing note: the settle ages on wall-clock (Date.now) and converges within
// WIDTH_CATCHUP_MAX_MS (150ms) x taperEndLength; the polls below pump frames
// while real time passes, with a hard deadline so a hang fails loudly.

import React from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, flushAll } from "./framework"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode, type Graph } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import type { BrushSettings } from "../src/brush"
import { paintStrokeOnNode } from "./node-graph-utils"

const TAPER_BRUSH: BrushSettings = {
    size: 20,
    color: { r: 1, g: 0, b: 0 },
    opacity: 1.0,
    spacing: 0.1,
    blendMode: "normal",
    smoothing: 0,
    taperStartLength: 0.25,
    taperEndLength: 0.4,
    taperSize: 0.9,
    taperOpacity: 0,
    taperPressure: 0,
    taperTip: 0,
}

function Harness({ actionLog }: { actionLog: ActionLog }) {
    const graph: Graph = {
        nodes: [createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 200, height: 200 })],
        connections: [],
    }
    return (
        <View style={{ flex: 1 }}>
            <NodeGraph
                initialGraph={graph}
                toolMode="brush"
                brushSettings={TAPER_BRUSH}
                actionLog={actionLog}
                strokeSettle
            />
        </View>
    )
}

/** Pump frames until `done()` or the real-time deadline. rAF callbacks (the
 *  settle frame loop) fire inside App::Update, which tests reach through
 *  forceRender — advanceFrames alone never runs them. */
function pumpUntil(done: () => boolean, deadlineMs: number, label: string): void {
    const t0 = Date.now()
    while (!done()) {
        if (Date.now() - t0 > deadlineMs) throw new Error(`timed out waiting for ${label}`)
        magerie.forceRender()
        advanceFrames(1)
        flushAll()
    }
}

describe("stroke settle lifecycle (#552)", () => {
    test("commit defers through the settle and lands exactly once", () => {
        const actionLog = new ActionLog()
        mountTestHarness(<Harness actionLog={actionLog} />)
        advanceFrames(2)
        const before = actionLog.getState().undoCount

        paintStrokeOnNode("img1", 120, 0, { pressure: 1, steps: 12, tiltX: 0.0001 })

        // Deferred: right after pointer-up the paint action must NOT be
        // appended yet (the settle holds the tail).
        expect(actionLog.getState().undoCount).toBe(before)

        // ...and it lands exactly once when the settle completes.
        pumpUntil(() => actionLog.getState().undoCount > before, 2000, "settle commit")
        expect(actionLog.getState().undoCount).toBe(before + 1)

        // Stability: keep pumping; no double-commit.
        const t0 = Date.now()
        while (Date.now() - t0 < 250) { magerie.forceRender(); advanceFrames(1) }
        expect(actionLog.getState().undoCount).toBe(before + 1)
    })

    test("a new stroke fast-forwards the previous settle before painting", () => {
        const actionLog = new ActionLog()
        mountTestHarness(<Harness actionLog={actionLog} />)
        advanceFrames(2)
        const before = actionLog.getState().undoCount

        paintStrokeOnNode("img1", 120, 0, { pressure: 1, steps: 12, tiltX: 0.0001 })
        expect(actionLog.getState().undoCount).toBe(before)

        // Second stroke immediately — its pointer-down must resolve stroke 1.
        paintStrokeOnNode("img1", 0, 120, { pressure: 1, steps: 12, tiltX: 0.0001 })

        // Stroke 1 committed (fast-forward), stroke 2 settles then commits.
        expect(actionLog.getState().undoCount).toBeGreaterThan(before)
        pumpUntil(() => actionLog.getState().undoCount >= before + 2, 2000, "second settle commit")
        expect(actionLog.getState().undoCount).toBe(before + 2)
    })

    test("taper-less brushes commit instantly (no settle engaged)", () => {
        const plain: BrushSettings = {
            size: 20,
            color: { r: 1, g: 0, b: 0 },
            opacity: 1.0,
            spacing: 0.1,
            blendMode: "normal",
        }
        const actionLog = new ActionLog()
        mountTestHarness(
            <View style={{ flex: 1 }}>
                <NodeGraph
                    initialGraph={{ nodes: [createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 200, height: 200 })], connections: [] }}
                    toolMode="brush"
                    brushSettings={plain}
                    actionLog={actionLog}
                    strokeSettle
                />
            </View>
        )
        advanceFrames(2)
        const before = actionLog.getState().undoCount
        // Pen classification: no synthetic mouse taper -> catch-up inactive.
        paintStrokeOnNode("img1", 120, 0, { pressure: 1, steps: 12, tiltX: 0.0001 })
        expect(actionLog.getState().undoCount).toBe(before + 1)
    })
})
