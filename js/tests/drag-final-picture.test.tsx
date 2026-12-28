// After a drag the board's ends hold the final parameters' picture (#1315).
// A drag left an end on a picture that differed, byte for byte, from a fresh
// engine's at the same parameters, for good: an async node re-dirtied while
// it ran settled Clean on its old input (js/tests/pipeline-async-redirty.test.tsx
// pins that seam). Before the fix 5 to 15 ends of 16 differed here. The pin
// drags in a loop in one process, on both boards, waits until the board is
// idle and the ends are quiet (5 s after release at most), and compares each
// end every time.
// An end that differs is compared again 2 s later, which tells a picture
// that never comes from one that comes late. It logs both, and how long
// after release the end last changed.
// Each drag is as long in frames as its span is on a quiet box (quietSpan):
// the hand moves once a frame, so a fixed span sent a loaded box a tenth of
// the values (#1469).

import { describeIf, test, expect, mountTestHarness, flushAll, wallSleep, settle } from "./framework"
import React from "react"
import type { Graph } from "../src/node-graph"
import { isGPUAvailable } from "../src/pipeline"
import { FixtureBuilder } from "../src/fixtures/helpers"
import {
    DragBoard, buildPaintChain, dragBoardState, recordChanges, dragParam, shownBytes, freshBytes, settleAfterRelease,
    quietSpan, dragPace,
} from "./test-helpers/dragBoard"

const ROUNDS = 8
const QUIET_MS = 600

function buildTwoBranches(): Graph {
    const g = new FixtureBuilder()
    const src = g.addNode({ type: "noise", x: 100, y: 300, label: "Source", params: { type: "perlin", scale: 4, seed: 7, octaves: 4, width: 512, height: 512 } as never })
    const a1 = g.addNode({ type: "colorAdjust", x: 400, y: 100, label: "A1" })
    const a2 = g.addNode({ type: "hslAdjust", x: 700, y: 100, label: "A2" })
    const a3 = g.addNode({ type: "dropShadow", x: 1000, y: 100, label: "A end" })
    const b1 = g.addNode({ type: "blur", x: 400, y: 500, label: "B1" })
    const b2 = g.addNode({ type: "colorAdjust", x: 700, y: 500, label: "B2" })
    const b3 = g.addNode({ type: "innerShadow", x: 1000, y: 500, label: "B end" })
    g.connect(src, "out-image", a1, "in-image")
    g.connect(a1, "out-image", a2, "in-image")
    g.connect(a2, "out-image", a3, "in-image")
    g.connect(src, "out-image", b1, "in-image")
    g.connect(b1, "out-image", b2, "in-image")
    g.connect(b2, "out-image", b3, "in-image")
    return g.build() as unknown as Graph
}

// Ends: the nodes nothing reads from.
function endsOf(graph: Graph): string[] {
    return graph.nodes.map(n => n.id).filter(id => !graph.connections.some(c => c.fromNodeId === id))
}

async function dragRounds(board: string, build: () => Graph): Promise<string[]> {
    const misses: string[] = []
    for (let round = 1; round <= ROUNDS; round++) {
        const graph = build()
        const source = graph.nodes.find(n => n.type === "noise")!
        const ends = endsOf(graph)
        dragBoardState.lastParams.clear()
        mountTestHarness(<DragBoard graph={graph} />)
        flushAll()
        const log = recordChanges()
        await settle(`${board} round ${round}: the first pass reaches the ends`, () => ends.every(id => log.seen(id)), { budgetMs: 15000 })
        const drag = await dragParam(source.id, "scale", quietSpan(1000 + 250 * (round % 3)))
        console.log(`[drag-final-picture] ${board} round ${round}: ${dragPace(drag)}`)
        // The board idle and no end changed for QUIET_MS (5 s at most after release).
        await settleAfterRelease(drag.t1, log, ends, { quietMs: QUIET_MS })
        const want = await freshBytes(graph.nodes, graph.connections, ends)
        const differ = ends.filter((id, i) => shownBytes(id) !== want[i])
        if (differ.length) {
            // A miss explains itself (#1315 fault 2, seen 3 times in ~1,800 Windows drags,
            // never on the Mac): is the scheduler idle (a lost wake-up) or busy, which
            // node is not Clean, and does anything move in the next 500 ms and 2 s.
            const engine = dragBoardState.pipe!.engine
            const counters = () => magerie.getActivityCounters?.()?.pipeline
            const states = () => graph.nodes.map(n => `${n.label}=${engine.getState().nodeStates.get(n.id)}`).join(" ")
            const c0 = counters(), a0 = engine.getActivity(), st0 = states()
            await wallSleep(500)
            const c1 = counters(), a1 = engine.getActivity()
            const delta = c0 && c1 ? `epochs +${c1.epochsStarted - c0.epochsStarted}, slices +${c1.slicesRun - c0.slicesRun}, settled +${c1.asyncSettled - c0.asyncSettled}` : "no counters"
            console.log(`[drag-final-picture] ${board} round ${round} at the miss: scheduler ${JSON.stringify(a0)} then ${JSON.stringify(a1)} (${delta} in 500 ms), gesture ${engine.isGestureActive()}; states ${st0}; counters ${JSON.stringify(c1)}`)
            console.log(`[drag-final-picture] ${board} round ${round} last change per node, ms after release: ${graph.nodes.map(n => `${n.label} +${log.last(n.id) - drag.t1}`).join(" ")}`)
            await wallSleep(1500)
            console.log(`[drag-final-picture] ${board} round ${round} states 2 s on: ${states()}`)
        }
        for (const id of differ) {
            const label = graph.nodes.find(n => n.id === id)?.label ?? id
            const later = shownBytes(id) === want[ends.indexOf(id)] ? "matches 2 s later" : "still differs 2 s later"
            misses.push(`${board} round ${round}: ${label} differs, ${later}, last change +${log.last(id) - drag.t1} ms after release`)
        }
        expect(drag.paramChanges).toBeGreaterThan(50)
    }
    return misses
}

describeIf(isGPUAvailable() && typeof magerie.injectPointerEvent === "function", "after a drag the board's ends hold the final parameters' picture (#1315)", () => {
    test(`${ROUNDS} drags on each board, every end byte for byte a fresh engine's`, { timeout: 480000 }, async () => {
        const misses = [
            ...await dragRounds("two branches", buildTwoBranches),
            ...await dragRounds("paint chain", buildPaintChain),
        ]
        for (const m of misses) console.log(`[drag-final-picture] ${m}`)
        console.log(`[drag-final-picture] ${misses.length} end(s) differed over ${ROUNDS * 2} drags`)
        expect(misses).toEqual([])
    })
})
