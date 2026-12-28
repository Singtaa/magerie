// Record Mode format 3 (docs/design/record-mode.md section 9, "Punch-in"):
// a take holds recordings, one per press of Record, and plays them on its
// played path. A take from before recordings (format 2) reads as one, and
// takes from then keep opening: fixtures/record/format2-move-undo.mgr
// is a format 2 take the recorder wrote (the determinism sweep's "undo and
// redo moves", 5 Nov), replayed here on the app's board.
import React from "react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, wallSleep, repoPath } from "./framework"
import { View } from "magerie-react"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import { openReplayWindow, playReplay } from "../src/record"
import { _resetReplayForTests } from "../src/record/testing"
import { setBoardClock, endTake } from "../src/determinism"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import { getNodeGraphDebugState } from "./node-graph-utils"

const fs = () => magerie.fs
const rec = () => magerie.record!

type Span = { recording: number; fromMs: number; toMs: number | null; shiftMs: number }
type Rec = { id: number; parent?: number; atMs?: number; endMs: number }

function path(recordings: Rec[], edits: object[] = []): Span[] {
    const out = rec()._playedPathForTests!(JSON.stringify(recordings), JSON.stringify(edits.map((e) => JSON.stringify(e))))
    if (!out) throw new Error("no played path")
    return out
}

describe("Record Mode: a take's recordings play on its played path", () => {
    test("one recording plays to its end", () => {
        expect(path([{ id: 1, endMs: 1000 }])).toEqual([{ recording: 1, fromMs: 0, toMs: null, shiftMs: 0 }])
    })

    test("a punch-in takes over where it starts, its own time moved onto the path", () => {
        expect(path([{ id: 1, endMs: 1000 }, { id: 2, parent: 1, atMs: 400, endMs: 700 }])).toEqual([
            { recording: 1, fromMs: 0, toMs: 400, shiftMs: 0 },
            { recording: 2, fromMs: 0, toMs: null, shiftMs: 400 },
        ])
    })

    test("a punch-in into a punch-in nests, and the earliest child takes over", () => {
        expect(path([
            { id: 1, endMs: 1000 },
            { id: 2, parent: 1, atMs: 400, endMs: 700 },
            { id: 3, parent: 2, atMs: 300, endMs: 500 },
            { id: 4, parent: 1, atMs: 600, endMs: 100 },
        ])).toEqual([
            { recording: 1, fromMs: 0, toMs: 400, shiftMs: 0 },
            { recording: 2, fromMs: 0, toMs: 300, shiftMs: 400 },
            { recording: 3, fromMs: 0, toMs: null, shiftMs: 700 },
        ])
    })

    test("two punch-ins at one point: the newer wins", () => {
        expect(path([
            { id: 1, endMs: 1000 },
            { id: 2, parent: 1, atMs: 400, endMs: 700 },
            { id: 3, parent: 1, atMs: 400, endMs: 200 },
        ]).map((s) => s.recording)).toEqual([1, 3])
    })

    test("Record more at the end appends", () => {
        expect(path([{ id: 1, endMs: 1000 }, { id: 2, parent: 1, atMs: 1000, endMs: 300 }])).toEqual([
            { recording: 1, fromMs: 0, toMs: 1000, shiftMs: 0 },
            { recording: 2, fromMs: 0, toMs: null, shiftMs: 1000 },
        ])
    })

    test("a recording taken out of use is skipped, the last edit for it winning", () => {
        const recs: Rec[] = [{ id: 1, endMs: 1000 }, { id: 2, parent: 1, atMs: 400, endMs: 700 }]
        expect(path(recs, [{ recording: 2, use: false }])).toEqual([{ recording: 1, fromMs: 0, toMs: null, shiftMs: 0 }])
        expect(path(recs, [{ recording: 2, use: false }, { recording: 2, use: true }]).map((s) => s.recording)).toEqual([1, 2])
        // An edit of another kind (a trim) leaves the path as it was.
        expect(path(recs, [{ trim: [0, 100] }]).map((s) => s.recording)).toEqual([1, 2])
    })

    test("a punch-in past its parent's end is not on the path", () => {
        expect(path([{ id: 1, endMs: 1000 }, { id: 2, parent: 1, atMs: 1500, endMs: 300 }]).map((s) => s.recording)).toEqual([1])
    })
})

describe("Record Mode: a format 2 take (from before recordings) still opens and plays", () => {
    let dir = ""
    let seq = 0

    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-format"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
        releaseBoard()
    })
    afterEach(() => {
        setBoardClock(null)
        endTake()
        _resetReplayForTests()
        releaseBoard()
    })

    function bytes(p: string): Uint8Array {
        const r = fs().readFileBuffer(p)
        if (!r.ok) throw new Error(`cannot read ${p}`)
        return new Uint8Array(r.value)
    }

    /** The fixture copied into this case's folder: the take a replay opens. */
    function fixtureTake(): string {
        const take = fs().join(dir, "Board take 1.mgr")
        const src = bytes(repoPath("js/tests/fixtures/record/format2-move-undo.mgr"))
        const copy = new Uint8Array(src.length)
        copy.set(src)
        const w = fs().writeFileBuffer(take, copy.buffer)
        if (!w.ok) throw new Error(w.error.message)
        return take
    }

    test("its rows read as recording 1, at their own times", () => {
        const take = fixtureTake()
        expect(rec().readTable(take, "take_meta")?.find((r) => r.key === "format")?.value).toBe("2")
        const deltas = rec().rows(take, "deltas")
        expect(deltas.ok).toBe(true)
        if (!deltas.ok) return
        expect(deltas.rows.map((r) => r.t)).toEqual([192.276, 192.316, 430.287, 430.381, 477.847, 477.925, 508.811, 508.868, 537.984, 538.034])
        const timeline = rec()._timelineForTests!(take)
        expect(timeline?.lines.map((l) => l.text)).toContain("redo Move node")
    })

    /** Replay `take` on the app's board to its end: where n1 ends, as its
     *  offset from its start in board units, and the board's last move.
     *  `ticks`: before each frame, up to this many player ticks back to
     *  back while each sends a row, with nothing laid out or drawn between,
     *  at rate 0 (every row due) and no wall time between frames (the app's
     *  own frames cannot run between). */
    async function replayToEnd(take: string, ticks = 0): Promise<{ off: [number, number]; moved: [number, number] | null; extraRows: number }> {
        // The take's start: Noise n1 at 200, 200, 220 x 658 (its first
        // checkpoint). The size is the take's, not today's factory's: Noise
        // has stored 666 since #1470, and the replay lands by the take's.
        const start = { nodes: [{ ...createGraphNode({ type: "noise", x: 200, y: 200, id: "n1" }), width: 220, height: 658 }], connections: [] } as unknown as Graph
        const applied = { current: null } as React.MutableRefObject<Graph | null>
        // Cmd+Z and Shift+Cmd+Z reach the board's history through these, as
        // App maps them.
        const undo = { current: null } as React.MutableRefObject<(() => void) | null>
        const redo = { current: null } as React.MutableRefObject<(() => void) | null>
        mountTestHarness(
            <View style={{ width: 1280, height: 800 }}>
                <GraphContentAreaBoard graph={start} activeTool="pointer" appliedRef={applied} undoRef={undo} redoRef={redo} />
            </View>,
        )
        flushAll()
        advanceFrames(3)
        const nodeRect = () => {
            const el = magerie.findElementByTestId("node-n1")
            if (!el) throw new Error("no node-n1")
            return el.getScreenRect()
        }
        const r0 = nodeRect()
        const scale = getNodeGraphDebugState().viewport.scale

        const opened = openReplayWindow(take, fs().join(dir, "replays"))
        expect(opened.ok ? "opened" : opened.error).toBe("opened")
        expect(playReplay({ rate: ticks > 0 ? 0 : 1 })).toBe(true)
        // The played path's end is recording 1's, the take's own endMs.
        expect(rec().playStatus()!.endMs).toBe(1176.719)
        let extraRows = 0
        for (let i = 0; i < 2000 && rec().playStatus()?.playing; i++) {
            for (let k = 0; k < ticks && rec()._tickPlayerForTests!(); k++) extraRows++
            advanceFrames(1)
            if (ticks === 0) await wallSleep(4)
        }
        const s = rec().playStatus()!
        expect(s.playing).toBe(false)
        expect(s.rows).toBeGreaterThan(0)
        expect(s.next).toBe(s.rows)
        advanceFrames(2)
        const moved = (applied.current ?? start).nodes.find((n) => n.id === "n1")
        const r1 = nodeRect()
        _resetReplayForTests()
        return { off: [(r1.x - r0.x) / scale, (r1.y - r0.y) / scale], moved: moved ? [Math.round(moved.x * 100) / 100, Math.round(moved.y * 100) / 100] : null, extraRows }
    }

    /** "<label>", or how far from it n1 is. */
    function spot(off: [number, number], at: [number, number], label: string): string {
        const d = [off[0] - at[0], off[1] - at[1]]
        return d.every((v) => Math.abs(v) <= 1) ? label : `off by ${d.map((v) => v.toFixed(2)).join(", ")}`
    }

    // n1's offsets from its start: the first move's spot, and the second's.
    const FIRST: [number, number] = [122.26, 30.56]
    const SECOND: [number, number] = [203.76, 152.82]

    test("its replay on the app's board ends where the take did, and leaves the file as it was", async () => {
        const take = fixtureTake()
        const before = bytes(take)
        const end = await replayToEnd(take)
        // Liveness: both moves landed (the board's last applied action; an
        // undo is not one).
        expect(end.moved).toEqual([403.76, 352.82])
        // Two moves, two undos, a redo: n1 on screen where the first move
        // left it (an undo is not an applied action, so the board's node is
        // read where it draws, to the pixel). A Mac take: on Windows its
        // Cmd+Z plays as Ctrl+Z.
        expect(spot(end.off, FIRST, "first move's spot")).toBe("first move's spot")
        // Nothing of a replay writes the take.
        const after = bytes(take)
        expect(after.length).toBe(before.length)
        expect(after.every((b, i) => b === before[i])).toBe(true)
    })

    test("a press waits for a drawn frame after the release before it, however often the player ticks in one", async () => {
        // Windows ticks the player a second time in a frame (its frame-latency
        // wait runs Update again): the first move's release and the second
        // move's press went out with nothing laid out between: the drop had
        // reset the drag offset but n1's new spot was not laid out yet, so the
        // press hit-tested n1 where it stood before the first move and missed
        // it for the board behind (a box select). Here ticks run back to back
        // before each frame while rows go out; the press waits for a frame
        // drawn after the release.
        const end = await replayToEnd(fixtureTake(), 8)
        // Liveness: the extra ticks sent rows.
        expect(end.extraRows).toBeGreaterThan(0)
        expect(end.moved).toEqual([403.76, 352.82])
        expect(spot(end.off, FIRST, "first move's spot")).toBe("first move's spot")
    })

    test("a take says which key was its command key: the same rows marked as a Windows take hold Cmd as the Windows key, which undoes nothing", async () => {
        const take = fixtureTake()
        // The rows hold Meta (8) on each z. Recorded on Windows, Meta was the
        // Windows key: no undo there, and none on a Mac either (it plays as
        // Ctrl there).
        expect(rec()._setTakeMetaForTests!(take, "platform", "windows")).toBe(true)
        const end = await replayToEnd(take)
        expect(end.moved).toEqual([403.76, 352.82])
        expect(spot(end.off, SECOND, "second move's spot")).toBe("second move's spot")
        // The recorder's own commandKey wins over the app's platform: "meta"
        // says the rows' Meta was the command key, so the undos play.
        releaseBoard()
        expect(rec()._setTakeMetaForTests!(take, "commandKey", "meta")).toBe(true)
        expect(spot((await replayToEnd(take)).off, FIRST, "first move's spot")).toBe("first move's spot")
    })

    test("a take records which modifier was the command key", () => {
        const path = fs().join(dir, "writing.mgr")
        expect(rec().start({ path }).ok).toBe(true)
        rec().stop("call")
        const done = rec()._finishEndingForTests!()!
        expect(rec().readTable(done.path, "take_meta")?.find((r) => r.key === "commandKey")?.value).toBe(magerie.platform === "windows" ? "ctrl" : "meta")
    })
})
