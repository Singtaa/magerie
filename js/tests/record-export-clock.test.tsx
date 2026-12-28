// Record Mode export on the take's clock (docs/design/record-mode.md
// section 5): a replay's video is as long as the take, whatever the gates
// held, so a narration written over the take plays in step with it. Output
// frame n shows at n / fps of take time, the newest captured frame at or
// before it; wall time in a hold (the take's clock stopped while the board
// catches up) makes no frames, and its sound is left out.
//
// The step tests script one capture through TakeFrameClock, the placing
// every platform's capture uses. A capture stamping frames by the wall
// clock writes the hold's frames too, and these go red. The last test
// exports a real replay, held by a gate, through the test capture.
import React from "react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, wallSleep, repoPath } from "./framework"
import { View } from "magerie-react"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { NativeExportEvent, NativeFrameClockScript, NativeFrameClockResult } from "../src/magerie"
import { openReplayWindow, playReplay } from "../src/record"
import { _resetReplayForTests } from "../src/record/testing"
import { setBoardClock, endTake } from "../src/determinism"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"

const fs = () => magerie.fs
const rec = () => magerie.record!

const FRAME = 1000 / 60

function run(script: NativeFrameClockScript): NativeFrameClockResult {
    const out = rec()._frameClockStepsForTests!(script)
    if (!out) throw new Error("no frame clock result")
    return out
}

/** Every output frame's captured frame id, in order. */
function frames(result: NativeFrameClockResult): number[] {
    return result.shown.flatMap(([id, n]) => Array<number>(n).fill(id))
}

type Step = NativeFrameClockScript["steps"][number]

/** A window that draws every 60th of a second of wall time from `fromMs`
 *  for `ms`, the take's clock at `takeAt(wallMs)` noted each frame before
 *  the frame. Frame ids count up from `firstId`. */
function wall(fromMs: number, ms: number, takeAt: (wallMs: number) => number, firstId: number): Step[] {
    const steps: Step[] = []
    for (let i = 0; fromMs + i * FRAME < fromMs + ms - 1e-6; i++) {
        const at = fromMs + i * FRAME
        steps.push({ note: [at, takeAt(at)] })
        steps.push({ frame: [at + 2, firstId + i] })
    }
    return steps
}

describe("Record Mode export: output frames follow the take's clock", () => {
    test("with no hold, one second of take is 60 frames, each the newest drawn", () => {
        const r = run({ fps: 60, steps: [...wall(0, 1000, (t) => t, 0), { note: [1000, 1000] }, { finish: 1000 }] })
        expect(r.written).toBe(60)
        // A frame drawn 2 ms after its note shows from the next slot on: frame
        // 0 at slots 0 and 1, then each one once.
        expect(frames(r).slice(0, 4)).toEqual([0, 0, 1, 2])
        expect(new Set(r.released).size).toBe(r.released.length)
    })

    test("a hold's wall time makes no frames: 1 s of take held 500 ms in the middle is 60 frames, not 90", () => {
        // Take 0..500 ms over wall 0..500, held at 500 for wall 500..1000, then
        // 500..1000 over wall 1000..1500. The window draws throughout.
        const takeAt = (w: number) => (w < 500 ? w : w < 1000 ? 500 : w - 500)
        const r = run({ fps: 60, steps: [...wall(0, 1500, takeAt, 0), { note: [1500, 1000] }, { finish: 1000 }] })
        expect(r.written).toBe(60)
        const f = frames(r)
        // Slot 30 (500 ms of take) shows the board as the hold left it: the
        // newest frame at take 500, the hold's last (wall 985 ms, id 59), not
        // its first (each slot shows the frame drawn just before it).
        expect(f[29]).toBe(28)
        expect(f[30]).toBe(59)
        // After the hold the frames go on from there: none of the hold's are
        // shown again.
        expect(f[31]).toBe(60)
        expect(f.filter((id) => id > 30 && id < 59)).toEqual([])
    })

    test("a frame drawn after the last note waits for the next: its take time is not known before", () => {
        const r = run({ fps: 60, steps: [
            { note: [0, 0] }, { frame: [0, 0] },
            { note: [100, 100] }, { frame: [150, 1] },
        ] })
        // Frame 1 at wall 150 is past the notes: no frame closes the slots
        // after frame 0 yet.
        expect(r.written).toBe(0)
        const later = run({ fps: 60, steps: [
            { note: [0, 0] }, { frame: [0, 0] },
            { note: [100, 100] }, { frame: [150, 1] },
            // The take held from 100: frame 1 is at take 100.
            { note: [200, 100] }, { note: [300, 200] }, { finish: 200 },
        ] })
        expect(later.written).toBe(12)
        expect(frames(later).slice(5, 8)).toEqual([0, 1, 1])
    })

    test("the end closes the frames to the take's end and releases every frame", () => {
        const r = run({ fps: 30, steps: [{ note: [0, 0] }, { frame: [0, 7] }, { note: [500, 500] }, { frame: [600, 8] }, { finish: 500 }] })
        expect(r.written).toBe(15)
        expect(frames(r).every((id) => id === 7)).toBe(true)
        expect([...r.released].sort()).toEqual([7, 8])
    })

    test("the sound heard in a hold is left out, the rest at its take time", () => {
        // A 40 ms block from wall 480: the take runs to 500 (wall 500), holds
        // to wall 511, and runs on.
        const r = run({ fps: 60, steps: [
            { note: [0, 0] }, { note: [500, 500] }, { note: [511, 500] }, { note: [601, 590] },
            { audio: [480, 40] },
            // A block past the notes waits.
            { audio: [590, 40] },
        ] })
        // Its first 20 ms (wall 480..500) at take 480, the next 11 held, the
        // last 9 (wall 511..520) at take 500: 29 ms kept for 29 ms of take.
        expect(r.audio).toEqual([[[0, 20, 480], [31, 9, 500]], null])
    })
})

// A real take as exported: each gate hold, [take ms, wall ms held].
const HOLDS: Array<[number, number]> = [
    [0.0, 8.36], [1017.2, 8.76], [2017.8, 8.32], [3017.9, 8.35], [4146.7, 8.70], [5392.2, 8.06], [6542.6, 8.41], [7546.9, 11.79],
    [8980.3, 11.89], [9984.4, 8.01], [11017.6, 8.74], [12017.7, 8.33], [13017.8, 9.31], [14021.1, 8.54], [15272.0, 8.35], [16338.4, 8.35],
    [17347.0, 10.04], [18488.5, 8.81], [19488.6, 13.37], [21013.2, 9.32], [22016.9, 8.29], [23017.9, 8.18], [24026.2, 7.72], [25259.5, 9.14],
    [26325.6, 8.58], [27326.1, 7.40], [28326.1, 8.47], [29347.0, 8.99], [30476.2, 8.01], [30785.1, 11.48], [30892.6, 9.72], [30983.8, 9.02],
    [31024.1, 10.17], [31059.1, 10.36], [31093.6, 9.14], [31299.0, 18.15], [31451.6, 8.16], [31484.4, 9.11], [31568.6, 11.31], [32026.7, 8.64],
    [32076.8, 8.42], [32484.4, 8.94], [33576.2, 8.23], [35017.9, 8.24], [36667.6, 8.48],
]
const TAKE_MS = 37596

/** The clock's notes for that take: one a frame of wall time, and one at
 *  each hold's edges. */
function saiNotes(): Array<[number, number]> {
    const edges: Array<[number, number]> = []
    let before = 0
    for (const [t, held] of HOLDS) {
        edges.push([t + before, t], [t + before + held, t])
        before += held
    }
    const takeAt = (w: number) => {
        let held = 0
        for (const [t, d] of HOLDS) {
            const start = t + held
            if (w < start) break
            if (w < start + d) return t
            held += d
        }
        return Math.min(TAKE_MS, w - held)
    }
    const wallEnd = TAKE_MS + before
    const ticks: Array<[number, number]> = []
    for (let w = 0; w < wallEnd; w += FRAME) ticks.push([w, takeAt(w)])
    ticks.push([wallEnd, TAKE_MS])
    return [...edges, ...ticks].sort((a, b) => a[0] - b[0])
}

/** The click at a join: the 4-16 kHz energy at it (Hann windows of 128
 *  samples about it, the most), against a sine of amplitude `amp`, in dBc. */
function burstDbc(window: number[], amp: number): number {
    const N = 128
    const hann = Array.from({ length: N }, (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (N - 1)))
    let most = 0
    for (let k = -96; k <= 96; k += 16) {
        const from = 256 + k - N / 2
        let energy = 0
        // Bins 11-42: 4125-15750 Hz at 48 kHz.
        for (let bin = 11; bin <= 42; bin++) {
            let re = 0
            let im = 0
            for (let n = 0; n < N; n++) {
                const v = window[from + n] * hann[n]
                re += v * Math.cos((2 * Math.PI * bin * n) / N)
                im -= v * Math.sin((2 * Math.PI * bin * n) / N)
            }
            energy += re * re + im * im
        }
        most = Math.max(most, energy)
    }
    const level = (amp * amp) / 2 * (N * 0.375) ** 2
    return 10 * Math.log10(most / level + 1e-30)
}

describe("Record Mode export: the sound is joined across each hold with no click", () => {
    test("a first frame after the play: the sound runs from the play, the take's length (#1472)", () => {
        // The play starts, and the capture hears of it on the next frame,
        // `lead` ms on: its first note (take 0) comes then, the second right
        // after says the take is `lead` in (#1252). The take ran from the
        // play at the wall's pace, so the sound heard since goes in from
        // take 0. Before the fix the sound began at the first note at take 0:
        // `lead` early and `lead` short (5.4 ms on a loaded gate, #1472).
        for (const lead of [5, 30]) {
            const notes: Array<[number, number]> = [[lead, 0], [lead + 0.01, lead], [1000, 1000]]
            const r = rec()._soundJoinForTests!({ rate: 48000, freq: 440, amp: 0.5, block: 480, wallMs: 1000, notes })
            if (!r) throw new Error("no join result")
            console.log(`[record-export-clock] first frame ${lead} ms after the play: ${r.written} samples written, the take ${1000 * 48}`)
            expect(Math.abs(r.written - 1000 * 48)).toBeLessThan(48)
            // One stretch of sound, from the play: no join.
            expect(r.joins).toEqual([])
        }
    })
    test("a 440 Hz sine through a real take's holds: every join under -50 dBc, the sound as long as the take, each join at its take time", () => {
        const notes = saiNotes()
        // `hardCut`: a hard cut instead of the capture's join.
        const run = (hardCut: boolean) => {
            const r = rec()._soundJoinForTests!({ rate: 48000, ...(hardCut ? { crossfade: false } : {}), freq: 440, amp: 0.5, block: 480, wallMs: notes[notes.length - 1][0], notes })
            if (!r) throw new Error("no join result")
            return r
        }
        const joined = run(false)
        // Liveness: the holds after the first sound made joins (the first,
        // at take 0, is before any sound).
        expect(joined.joins.length).toBe(HOLDS.length - 1)
        // As long as the take, to a ms.
        expect(Math.abs(joined.written - TAKE_MS * 48)).toBeLessThan(48)
        // The sound goes out as it comes, not at the next hold: an
        // interleaving writer (Windows' MP4 sink) holds the frames back for
        // sound that is seconds late, and they drop.
        expect(joined.lagMax).toBeLessThan(joined.fade + 480)
        // Each join where its hold is on the take's clock, to a ms.
        const off = joined.joins.map((at, i) => Math.round(Math.abs(at - HOLDS[i + 1][0] * 48)))
        expect(off.filter((d) => d > 48)).toEqual([])
        // The crossfade: measured -58 dBc on this pattern (6 Nov).
        const clicks = joined.windows.map((w) => burstDbc(w, 0.5))
        expect(clicks.filter((db) => db > -50).map((db) => Math.round(db))).toEqual([])
        // The measure hears a hard cut: -19 dBc at the median.
        const hard = run(true).windows.map((w) => burstDbc(w, 0.5)).sort((a, b) => a - b)
        expect(hard[Math.floor(hard.length / 2)]).toBeGreaterThan(-30)
    })
})

describe("Record Mode export: a replay held by a gate exports at the take's length", () => {
    let dir = ""
    let seq = 0

    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-export-clock"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
        releaseBoard()
        rec()._fakeExportCaptureForTests!(true)
    })
    afterEach(() => {
        rec().exportStop()
        rec()._fakeExportCaptureForTests!(false)
        setBoardClock(null)
        endTake()
        _resetReplayForTests()
        releaseBoard()
    })

    function fixtureTake(): string {
        const take = fs().join(dir, "Board take 1.mgr")
        const r = fs().readFileBuffer(repoPath("js/tests/fixtures/record/format2-move-undo.mgr"))
        if (!r.ok) throw new Error("cannot read the fixture")
        const w = fs().writeFileBuffer(take, r.value)
        if (!w.ok) throw new Error(w.error.message)
        return take
    }

    test("a 400 ms gate hold mid-take adds nothing: the video's frames are 60 x the take's length", async () => {
        const start = { nodes: [createGraphNode({ type: "noise", x: 200, y: 200, id: "n1" })], connections: [] } as unknown as Graph
        // The take's Cmd+Z reaches the board's history through these.
        const undo = { current: null } as React.MutableRefObject<(() => void) | null>
        const redo = { current: null } as React.MutableRefObject<(() => void) | null>
        mountTestHarness(
            <View style={{ width: 1280, height: 800 }}>
                <GraphContentAreaBoard graph={start} activeTool="pointer" undoRef={undo} redoRef={redo} />
            </View>,
        )
        flushAll()
        advanceFrames(3)
        const opened = openReplayWindow(fixtureTake(), fs().join(dir, "replays"))
        expect(opened.ok ? "opened" : opened.error).toBe("opened")

        const events: NativeExportEvent[] = []
        const started = rec().exportStart({ path: fs().join(dir, "out.mp4"), fps: 60 }, (e) => events.push(e))
        expect(started.ok ? "started" : started.error).toBe("started")
        for (let i = 0; i < 50 && events.length === 0; i++) {
            advanceFrames(1)
            await wallSleep(4)
        }
        expect(events.map((e) => e.type)).toEqual(["started"])
        expect(playReplay()).toBe(true)

        const t0 = rec().clockUs()
        const held = { at: -1, after: -1, lifted: -1 }
        for (let i = 0; i < 3000 && rec().playStatus()?.playing; i++) {
            const now = rec().playStatus()!.nowMs
            if (held.at < 0 && now >= 300) {
                // Hold the take where it is for 400 ms of wall time.
                rec().setGate(now)
                held.at = rec().playStatus()!.nowMs
                const until = rec().clockUs() + 400_000
                while (rec().clockUs() < until) {
                    advanceFrames(1)
                    await wallSleep(4)
                }
                // The gate lifts 60 ms after the last frame, as a slow frame
                // in the app has it (the main thread busy, no tick between):
                // the take goes on from the lift.
                const busy = rec().clockUs() + 60_000
                while (rec().clockUs() < busy) { /* no frame runs */ }
                held.after = rec().playStatus()!.nowMs
                rec().setGate(-1)
                held.lifted = rec().playStatus()!.nowMs
            }
            advanceFrames(1)
            await wallSleep(4)
        }
        const wallMs = (rec().clockUs() - t0) / 1000
        for (let i = 0; i < 50 && events.length < 2; i++) {
            advanceFrames(1)
            await wallSleep(4)
        }
        // Liveness: the take played to its end, and the gate held its clock.
        expect(rec().playStatus()!.playing).toBe(false)
        expect(held.at).toBeGreaterThan(0)
        expect(Math.abs(held.after - held.at)).toBeLessThan(1)
        // Lifted, the take goes on from the gate: it does not jump the 60 ms
        // since the last tick that found it held.
        expect(held.lifted - held.at).toBeLessThan(5)
        const done = events[1]
        if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
        expect(done.ok).toBe(true)
        expect(done.endedBy).toBe("end")
        // The take is 1176.719 ms: 71 frames at 60 fps (70.6 rounded up). On
        // the wall's clock it ran 400 ms longer, about 24 frames more.
        // (The play starts at the first frame the player plays, a ms or so in.)
        expect(Math.abs(done.takeMs - 1176.719)).toBeLessThan(5)
        expect(wallMs).toBeGreaterThan(done.takeMs + 350)
        expect(done.frames).toBe(Math.ceil(done.takeMs * 60 / 1000 - 1e-6))
        expect(done.seconds).toBeCloseTo(done.frames / 60, 3)
        // The sound kept is the take's length too (48 kHz in the test
        // capture): the clock goes on from the gate when it lifts, not from
        // the last tick that found it held, which skipped the 60 ms since in
        // take time and left the sound that much short of the pictures.
        expect(Math.abs(done.audioFrames - done.takeMs * 48)).toBeLessThan(48 * 2)
    })

    test("a slow first frame after the play starts is in the video: it is the take's length (#1252)", async () => {
        const start = { nodes: [createGraphNode({ type: "noise", x: 200, y: 200, id: "n1" })], connections: [] } as unknown as Graph
        const undo = { current: null } as React.MutableRefObject<(() => void) | null>
        const redo = { current: null } as React.MutableRefObject<(() => void) | null>
        mountTestHarness(
            <View style={{ width: 1280, height: 800 }}>
                <GraphContentAreaBoard graph={start} activeTool="pointer" undoRef={undo} redoRef={redo} />
            </View>,
        )
        flushAll()
        advanceFrames(3)
        const opened = openReplayWindow(fixtureTake(), fs().join(dir, "replays"))
        expect(opened.ok ? "opened" : opened.error).toBe("opened")
        const events: NativeExportEvent[] = []
        const started = rec().exportStart({ path: fs().join(dir, "out.mp4"), fps: 60 }, (e) => events.push(e))
        expect(started.ok ? "started" : started.error).toBe("started")
        for (let i = 0; i < 50 && events.length === 0; i++) {
            advanceFrames(1)
            await wallSleep(4)
        }
        expect(events.map((e) => e.type)).toEqual(["started"])
        expect(playReplay()).toBe(true)
        // The play's first frame is 30 ms late (the main thread busy, as a
        // loaded box had it for 5.7 ms in a Windows full): the take's clock
        // runs from the play, so the video starts there too, not at the
        // frame that first finds it playing.
        const busy = rec().clockUs() + 30_000
        while (rec().clockUs() < busy) { /* no frame runs */ }
        expect(rec().playStatus()!.nowMs).toBeGreaterThan(25)
        for (let i = 0; i < 3000 && rec().playStatus()?.playing; i++) {
            advanceFrames(1)
            await wallSleep(4)
        }
        for (let i = 0; i < 50 && events.length < 2; i++) {
            advanceFrames(1)
            await wallSleep(4)
        }
        expect(rec().playStatus()!.playing).toBe(false)
        const done = events[1]
        if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
        expect(done.ok).toBe(true)
        expect(done.endedBy).toBe("end")
        // 1176.719 ms, 71 frames at 60 fps, as the take is.
        expect(Math.abs(done.takeMs - 1176.719)).toBeLessThan(1)
        expect(done.frames).toBe(71)
    })
})
