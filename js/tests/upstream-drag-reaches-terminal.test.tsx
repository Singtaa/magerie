// An upstream drag reaches the board's last node (#1314), and the dragged
// node still follows the hand (#428). Before the fix every drag value
// re-dirtied the whole cone and restarted the epoch, and each JS executor
// costs a frame, so the terminal changed 0 times in a 10 s drag. Now waves
// are pipelined: a newer value re-dirties only the part of the cone the wave
// in flight has passed, and each node runs again once its input is newer.
//
// The board is the paint chain (js/tests/test-helpers/dragBoard.tsx), wired as the app
// wires it. During a drag each JS hop costs one frame, so one wave down the D
// nodes below the source costs about D + 1 frames. The pins:
// - the terminal changes at least half as often as one wave at a time lets it,
//   counted in the dragged node's own changes in the same drag (0 before);
//   under Metal shader validation it changes at least 3 times in the drag
//   (#1373: there the GPU sets the pace);
// - the dragged node's output never goes more than 10 frames without a
//   change (3-5 plain, shader validation, CPU or GPU load; a 100 ms stall
//   of its updates makes 15, #1474);
// - the node right below it changes at least 40% as often as the dragged
//   node (finishing each wave before the next drops it to 14%);
// What the release leaves (the hops, the final picture byte for byte) is held
// by drag-release-hops and drag-final-picture.

import React from "react"
import { describeIf, test, expect, mountTestHarness, flushAll, settle } from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import {
    DragBoard, buildPaintChain, dragBoardState, recordChanges, dragParam, depth, settleAfterRelease, quietSpan, dragPace,
} from "./test-helpers/dragBoard"
import type { Drag } from "./test-helpers/dragBoard"

// Each drag lasts as many frames as DRAG_MS takes on a quiet box (quietSpan):
// the hand moves once a frame and each JS hop costs one, so the counts (drag
// values, settles, source changes) come a frame at a time; a fixed span would
// read a loaded box's frame rate (#1438).
const DRAG_MS = 2000
// The two pace pins (the terminal's, the node below's) are shares of the
// dragged node's own changes in the same drag, never a count or a share of the
// frames: those read how busy the Mac is (#1438). Healthy drags, 65 to 74 runs
// of 21 Dec 2026, quiet and beside other GPU work: the terminal 0.75-1.50 of
// one wave at a time, the node below 0.60-0.98 of the dragged node. Broken:
// 0 (every value restarts the cone) and 0.14-0.18 (each wave finishes before
// the next). The floors sit between, so they catch a pacing that broke, not one
// that lost a third.
const TERMINAL_FLOOR = 0.5
const BELOW_FLOOR = 0.4
/** What a JS node can follow: the dragged node's changes, one a frame at most.
 *  A native source changes more often than that when frames starve (Windows,
 *  screen locked: 194 changes over 113 frames, the node below 106). */
const paced = (sourceChanges: number, frames: number) => Math.min(sourceChanges, frames)
/** What the drag's three pins read. */
interface DragRead { depth: number, source: number, terminal: number, below: number, sourceGap: number, drag: Drag }

async function dragPaintChain(): Promise<DragRead> {
    const graph = buildPaintChain()
    const source = graph.nodes.find(n => n.type === "noise")!
    const terminal = graph.nodes.find(n => n.type === "materialPreview")!
    const below = graph.connections.find(c => c.fromNodeId === source.id)!.toNodeId
    dragBoardState.lastParams.clear()
    mountTestHarness(<DragBoard graph={graph} />)
    flushAll()
    const log = recordChanges()
    await settle("the board's first pass reaches the terminal", () => log.seen(terminal.id), { budgetMs: 15000 })
    const drag = await dragParam(source.id, "scale", quietSpan(DRAG_MS))
    const count = (id: string) => log.count(id, drag.t0, drag.t1)
    const read = {
        depth: depth(graph.connections, source.id, terminal.id),
        source: count(source.id), terminal: count(terminal.id), below: count(below),
        sourceGap: log.frameGap(source.id, drag.f0, drag.f1), drag,
    }
    // The board finishes before the harness takes it down (2 s at most).
    await settleAfterRelease(drag.t1, log, [terminal.id], { capMs: 2000 })
    return read
}

// One drag for the file: each test reads another count of it, and none
// changes it. A drag that throws fails every test that asks for it.
let dragged: Promise<DragRead> | undefined
const theDrag = () => dragged ??= dragPaintChain()

describeIf(isGPUAvailable() && typeof magerie.injectPointerEvent === "function", "an upstream drag reaches the board's last node (#1314)", () => {
    test("the terminal's output changes during the drag, at a pace one wave allows", { timeout: 90000 }, async () => {
        const { depth: D, source: sourceChanges, terminal: terminalChanges, drag } = await theDrag()
        expect(D).toBe(8)
        // Under Metal shader validation the GPU's load sets a wave's pace (0.20
        // of one wave late in a full, #1373), so there the pin is that waves
        // reach the terminal in the drag at all; before the fix none did.
        const validated = magerie.getenv?.("MTL_SHADER_VALIDATION") === "1"
        const pin = validated ? "liveness (shader validation): waves reach the terminal in the drag" : "pace: half of one wave at a time"
        const need = validated ? 3 : Math.floor(paced(sourceChanges, drag.frames) / (D + 1) * TERMINAL_FLOOR)
        console.log(`[upstream-drag] drag ${dragPace(drag)}: source ${sourceChanges} changes, terminal ${terminalChanges} (need ${need})`)
        // Liveness: the drag drove the source, change after change.
        expect(drag.paramChanges).toBeGreaterThan(100)
        expect(sourceChanges).toBeGreaterThan(50)
        expect(`${pin}: ${terminalChanges >= need ? "met" : `${terminalChanges} changes, need ${need}`}`).toBe(`${pin}: met`)
    })

    test("the dragged node's own output never stalls in the drag (#428)", { timeout: 90000 }, async () => {
        const { source: sourceChanges, sourceGap: gap, drag } = await theDrag()
        // A stall is what a hand sees, so the pin is the longest run of
        // frames with no change at the dragged node, not its share of
        // frames (the share moved with no fault: 70-87% on main, 84-86%
        // with #428's fix undone, #1474). Measured (Mac, 18 Dec 2026): 4-5
        // plain x6, 4 shader validation x3, 4 under 14 CPU burners, 3
        // under two GPU burners (8 fps). Dropping the node's updates 100 ms
        // a second makes 15, 250 ms 31-33.
        console.log(`[upstream-drag] dragged node ${sourceChanges} changes (${(100 * sourceChanges / Math.max(1, drag.frames)).toFixed(1)}% of frames), longest gap ${gap} frames (${dragPace(drag)})`)
        expect(drag.frames).toBeGreaterThan(60)
        expect(sourceChanges).toBeGreaterThan(50)
        expect(gap).toBeLessThanOrEqual(10)
    })

    test("the node right below the dragged one keeps the dragged node's pace", { timeout: 90000 }, async () => {
        const { source: sourceChanges, below: belowChanges, drag } = await theDrag()
        console.log(`[upstream-drag] node below ${belowChanges} changes, dragged ${sourceChanges} (${dragPace(drag)})`)
        expect(sourceChanges).toBeGreaterThan(50)
        expect(belowChanges).toBeGreaterThanOrEqual(Math.floor(paced(sourceChanges, drag.frames) * BELOW_FLOOR))
    })
})
