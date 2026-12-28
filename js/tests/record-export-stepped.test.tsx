// Record Mode's headless export (docs/design/record-mode.md, "Headless
// export"): with no window to capture, the app steps the take one frame of
// the video at a time, draws it and writes it (App::StepFrame,
// OffscreenTakeVideo): on the Mac the GPU copies each frame straight into the
// encoder's buffer, never read back. The take's clock and the app's move by the steps,
// never by the wall, so a slow step or a pause between steps changes
// nothing; a gate's hold draws frames the video leaves out. Here the test
// runs the steps the headless host's pass runs, into a real .mp4.
import React from "react"
import { describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, wallSleep, repoPath, readTexture, readRegion, skip, missing } from "./framework"
import { BAND_CLIP, bandClip, bandDescriptor, bandFrameIn, writeTestWav, envelopeSamples } from "./test-helpers"
import { View } from "magerie-react"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { NativeExportEvent } from "../src/magerie"
import { openReplayWindow, playReplay } from "../src/record"
import { _resetReplayForTests } from "../src/record/testing"
import { setBoardClock, endTake } from "../src/determinism"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs } from "../src/mcp"
import { openTakeReplay } from "../src/app"
import type { ApplyOpenedDocumentActions } from "../src/app"
import type { DocumentHandle } from "../src/document"

const fs = () => magerie.fs
const rec = () => magerie.record!

const FPS = 30
const STEP = 1000 / FPS

type Probe = { duration: number; fps: number; width: number; height: number; hasAudio: boolean; codec: string }
const probe = (path: string) => new Promise<Probe | null>((resolve) => magerie.video.probe(path, resolve))
const thumbnail = (path: string, timeSec: number, maxDim: number) =>
    new Promise<{ textureId: string; width: number; height: number } | null>((resolve) => magerie.video.thumbnail(path, timeSec, maxDim, resolve))

/** Mean luminance difference of two same-size frames, every 4th pixel. */
function meanDifference(a: ReturnType<typeof readTexture>, b: ReturnType<typeof readTexture>): number {
    const lum = (p: { r: number; g: number; b: number }) => 0.2126 * p.r + 0.7152 * p.g + 0.0722 * p.b
    let sum = 0
    let n = 0
    for (let y = 0; y < a.height; y += 4) {
        for (let x = 0; x < a.width; x += 4) {
            sum += Math.abs(lum(a.at(x, y)) - lum(b.at(x, y)))
            n++
        }
    }
    return n ? sum / n : Infinity
}
const even = (v: number) => { const r = Math.round(v); return r - (r % 2) }

async function pumpUntil(done: () => boolean, tries = 200): Promise<void> {
    for (let i = 0; i < tries && !done(); i++) {
        advanceFrames(1)
        await wallSleep(5)
    }
}

let dir = ""
let seq = 0

function freshDir(): void {
    dir = fs().join(fs().processCacheDir("record-export-stepped"), `case-${Date.now()}-${++seq}`)
    fs().mkdir(dir, true)
}

function fixtureTake(): string {
    const take = fs().join(dir, "Board take 1.mgr")
    const r = fs().readFileBuffer(repoPath("js/tests/fixtures/record/format2-move-undo.mgr"))
    if (!r.ok) throw new Error("cannot read the fixture")
    const w = fs().writeFileBuffer(take, r.value)
    if (!w.ok) throw new Error(w.error.message)
    return take
}

function mountBoard(): void {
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
}

// The headless export writes its file through the platform's video file
// writer: the Mac's (AVAssetWriter) so far.
const HAS_WRITER = typeof magerie !== "undefined" && magerie.platform === "macos"

describeIf(HAS_WRITER, "Record Mode export: a stepped export, the headless host's", () => {
    beforeEach(() => {
        freshDir()
        releaseBoard()
        rec()._offscreenExportCaptureForTests!(true)
    })
    afterEach(async () => {
        rec().exportStop()
        // A stopped export writes its file before it is idle again.
        await pumpUntil(() => rec().exportStatus().phase === "idle", 400)
        rec()._offscreenExportCaptureForTests!(false)
        setBoardClock(null)
        endTake()
        _resetReplayForTests()
        releaseBoard()
    })

    test("the take plays a frame a step whatever the wall, a gate's hold adds no frames, and the .mp4 is the take's length and size", async () => {
        mountBoard()
        const take = fixtureTake()
        const opened = openReplayWindow(take, fs().join(dir, "replays"))
        expect(opened.ok ? "opened" : opened.error).toBe("opened")
        const window = rec().playStatus()!.window!

        const out = fs().join(dir, "out.mp4")
        const events: NativeExportEvent[] = []
        const started = rec().exportStart({ path: out, fps: FPS }, (e) => events.push(e))
        expect(started.ok ? "started" : started.error).toBe("started")
        // A long job: the machine stays awake while it runs.
        const jobs = magerie._longJobHoldForTests().jobs
        expect(jobs).toBeGreaterThan(0)
        await pumpUntil(() => events.length > 0)
        expect(events.map((e) => e.type)).toEqual(["started"])
        expect(playReplay()).toBe(true)

        let steps = 0
        let held = 0
        const deltas: number[] = []
        for (let i = 0; i < 2000 && rec().playStatus()?.playing; i++) {
            const before = rec().playStatus()!.nowMs
            // The wall between steps is not the take's.
            if (i % 5 === 0) await wallSleep(30)
            expect(rec()._stepExportForTests!(1)).toBe(1)
            steps++
            const now = rec().playStatus()!
            if (now.playing && before > 0) deltas.push(now.nowMs - before)
            if (held === 0 && now.nowMs >= 300) {
                // A gate holds the take where it is for 20 steps.
                rec().setGate(now.nowMs)
                for (; held < 20; held++) expect(rec()._stepExportForTests!(1)).toBe(1)
                expect(Math.abs(rec().playStatus()!.nowMs - now.nowMs)).toBeLessThan(0.01)
                rec().setGate(-1)
            }
        }
        // Liveness: it played to the end, and held once.
        expect(rec().playStatus()!.playing).toBe(false)
        expect(held).toBe(20)
        // Each step is a frame of take time, however long the wall took.
        expect(deltas.length).toBeGreaterThan(20)
        expect(deltas.map((d, i) => [i, Math.round(d * 1000) / 1000]).filter(([, d]) => Math.abs(d - STEP) >= 0.01)).toEqual([])

        await pumpUntil(() => events.length > 1, 400)
        const done = events[1]
        if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
        expect(done.error).toBe("")
        expect(done.ok).toBe(true)
        expect(done.endedBy).toBe("end")
        expect(Math.abs(done.takeMs - 1176.719)).toBeLessThan(STEP + 1)
        // Every step drew a frame but the last, which found the take ended;
        // the hold's 20 are among them, and the video kept none of them.
        expect(done.newFrames).toBe(steps + held - 1)
        // None read back: each went from the GPU into the encoder's buffer.
        expect(done.readBack).toBe(0)
        expect(done.frames).toBe(Math.ceil(done.takeMs * FPS / 1000 - 0.01 * FPS / 1000))
        expect(done.newFrames - done.frames).toBeGreaterThanOrEqual(19)
        expect(done.seconds).toBeCloseTo(done.frames / FPS, 3)
        // At the take's size: its window points x the display's scale.
        const scale = magerie.getDevicePixelRatio()
        expect([done.width, done.height]).toEqual([even(window.w * scale), even(window.h * scale)])
        // The machine may sleep again.
        expect(magerie._longJobHoldForTests().jobs).toBe(jobs - 1)

        const info = await probe(out)
        if (!info) throw new Error("the video does not open")
        expect([info.width, info.height]).toEqual([done.width, done.height])
        expect(Math.abs(info.duration - done.frames / FPS)).toBeLessThan(1.5 / FPS)
        // Its sound track (Headless H3), the video's length: silence here, nothing plays.
        expect(info.hasAudio).toBe(true)
        expect(Math.abs(done.audioFrames - done.frames * 48000 / FPS)).toBeLessThan(1)
    })

    /** The fixture open as a replay, a stepped export started on it and
     *  playing; its events land in the array returned. */
    async function startStepped(): Promise<NativeExportEvent[]> {
        mountBoard()
        const opened = openReplayWindow(fixtureTake(), fs().join(dir, "replays"))
        expect(opened.ok ? "opened" : opened.error).toBe("opened")
        const events: NativeExportEvent[] = []
        const started = rec().exportStart({ path: fs().join(dir, "out.mp4"), fps: FPS }, (e) => events.push(e))
        expect(started.ok ? "started" : started.error).toBe("started")
        await pumpUntil(() => events.length > 0)
        expect(playReplay()).toBe(true)
        return events
    }

    test("the app's animations move by the steps, not the wall; JS timers by the take; setRealTimeout by the wall", async () => {
        await startStepped()
        expect(rec()._stepExportForTests!(1)).toBe(1)
        // A 500 ms linear animation, a 500 ms timer and a 500 ms wall timer,
        // all set at this step.
        const sv = magerie.createSharedValue(0)
        magerie.animateSharedValueTiming(sv, 1, { duration: 500, easing: "linear" })
        let timerAt = -1
        let realAt = -1
        let step = 0
        setTimeout(() => { timerAt = step }, 500)
        magerie.setRealTimeout(() => { realAt = step }, 500)
        const at: number[] = []
        // Each step takes 100 ms of wall: three times its 33 ms of take.
        for (step = 1; step <= 20; step++) {
            await wallSleep(100)
            expect(rec()._stepExportForTests!(1)).toBe(1)
            at.push(Math.round(magerie.getSharedValue(sv) * 1000) / 1000)
        }
        magerie.destroySharedValue(sv)
        // 500 ms is 15 steps at 30 fps (the first animation step is 1/60 s).
        // On the wall the animation ended by step 6.
        expect(at[6]).toBeGreaterThan(0.3)
        expect(at[6]).toBeLessThan(0.55)
        expect(at[16]).toBe(1)
        expect(timerAt).toBeGreaterThanOrEqual(15)
        expect(timerAt).toBeLessThanOrEqual(16)
        expect(realAt).toBeGreaterThan(0)
        expect(realAt).toBeLessThan(10)
    })

    const FAULTS = {
        throw: ["throws", "An export step failed: a test's fault"],
        readback: ["cannot read its frame back", "The board's frame could not be read back"],
        capture: ["cannot copy its frame into the encoder", "The board's frame could not be drawn into the video"],
    } as const
    for (const fault of ["throw", "readback", "capture"] as const) {
        test(`a step that ${FAULTS[fault][0]} ends the export as failed, and the app stops stepping`, async () => {
            const jobs = magerie._longJobHoldForTests().jobs
            const events = await startStepped()
            expect(rec()._stepExportForTests!(3)).toBe(3)
            rec()._faultExportStepForTests!(fault)
            expect(rec()._stepExportForTests!(1)).toBe(1)
            // No more steps: the host goes back to its paced frames.
            expect(rec()._stepExportForTests!(5)).toBe(0)
            await pumpUntil(() => events.length > 1)
            const done = events[1]
            if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
            expect(done.ok).toBe(false)
            expect(done.endedBy).toBe("failed")
            expect(done.error).toBe(FAULTS[fault][1])
            expect(rec().exportStatus().running).toBe(false)
            expect(magerie._longJobHoldForTests().jobs).toBe(jobs)
            expect(fs().exists(fs().join(dir, "out.mp4"))).toBe(false)
        })
    }

    for (const path of ["gpu", "readBack"] as const) {
        test(`the video's last frame is the board as the take left it, its frames ${path === "gpu" ? "copied on the GPU into the encoder" : "read back"}`, async () => {
            rec()._offscreenExportCaptureForTests!(true, path === "readBack")
            const events = await startStepped()
            for (let i = 0; i < 2000 && rec().playStatus()?.playing; i++) expect(rec()._stepExportForTests!(1)).toBe(1)
            expect(rec().playStatus()!.playing).toBe(false)
            await pumpUntil(() => events.length > 1, 400)
            const done = events[1]
            if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
            expect(done.ok ? "ok" : done.error).toBe("ok")
            // Liveness: the path asked for is the one the frames took.
            expect(done.readBack).toBe(path === "gpu" ? 0 : done.newFrames)
            const info = await probe(fs().join(dir, "out.mp4"))
            if (!info) throw new Error("the video does not open")
            const thumb = await thumbnail(fs().join(dir, "out.mp4"), info.duration - 1.5 / FPS, info.width)
            if (!thumb) throw new Error("no frame decodes")
            const frame = readTexture(thumb.textureId)
            magerie.gpu!.releaseTexture(thumb.textureId)
            flushAll()
            const screen = readRegion({ x: 0, y: 0, width: done.width / magerie.getDevicePixelRatio(), height: done.height / magerie.getDevicePixelRatio() }, { device: true })
            expect(`${frame.width}x${frame.height}`).toBe(`${screen.width}x${screen.height}`)
            // The same picture, but for the encoder's loss and the replayed
            // cursor (a black or stale frame differs by tens).
            const diff = meanDifference(frame, screen)
            console.log(`[record-export-stepped] ${path}: the last frame's mean luminance difference from the board ${diff.toFixed(2)}`)
            expect(diff).toBeLessThan(4)
        })
    }

    // Headless H2: a Video node's session plays on the take's clock, so its
    // frame at each step is the take's, however fast or slow the steps go
    // (on its own clock it ran 800 ms behind with fast steps and 833 ms ahead
    // with slow ones, in this 1.2 s take).
    test("a video session plays on the take's clock: each step draws the frame for the take's time, fast steps or slow", async () => {
        const clip = await bandClip()
        const events = await startStepped()
        expect(rec()._stepExportForTests!(1)).toBe(1)
        const sid = magerie.video.createSession(bandDescriptor(clip))
        expect(sid ? "session" : "none").toBe("session")
        try {
            const t0 = rec().playStatus()!.nowMs
            magerie.video.play(sid!)
            const off: Array<[number, number, number]> = []
            let read = 0
            for (let i = 0; i < 2000 && rec().playStatus()?.playing; i++) {
                // The second half's steps are slow on the wall.
                if (i >= 15) await wallSleep(60)
                expect(rec()._stepExportForTests!(1)).toBe(1)
                const takeT = rec().playStatus()!.nowMs - t0
                if (!rec().playStatus()!.playing || takeT >= BAND_CLIP.frames * 1000 / BAND_CLIP.fps) break
                const tex = magerie.video.getStatus(sid!)?.textureId ?? ""
                const shown = tex ? bandFrameIn(tex) : null
                const due = Math.floor(takeT * BAND_CLIP.fps / 1000 + 1e-6)
                read++
                // Frame boundaries: the take's time is a step's, so one frame either way.
                if (shown === null || Math.abs(shown - due) > 1) off.push([Math.round(takeT), due, shown ?? -2])
            }
            // Liveness: most of the take was read, both halves.
            expect(read).toBeGreaterThan(25)
            expect(off).toEqual([])
            await pumpUntil(() => events.length > 1, 400)
            const done = events[1]
            if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
            expect(done.ok ? "ok" : done.error).toBe("ok")
            expect(done.videoLate).toBe(0)
        } finally {
            magerie.video.destroySession(sid!)
        }
    })

    test("a session whose frame never lands holds one step for 2 s, then the export draws on without it and counts it", async () => {
        if (!magerie.video._stallSessionOpenForTests(4000)) return skip(missing("open-stall"))
        const clip = await bandClip()
        const events = await startStepped()
        expect(rec()._stepExportForTests!(1)).toBe(1)
        const sid = magerie.video.createSession(bandDescriptor(clip, 0, "g-band-stalled"))
        expect(sid ? "session" : "none").toBe("session")
        try {
            magerie.video.play(sid!)
            // Each step's own wall time: the whole take's wall time grows with the
            // machine's load (#1233), one step's 2 s hold does not.
            const stepMs: number[] = []
            for (let i = 0; i < 2000 && rec().playStatus()?.playing; i++) {
                const t = Date.now()
                expect(rec()._stepExportForTests!(1)).toBe(1)
                stepMs.push(Date.now() - t)
            }
            const steps = stepMs.length
            const held = stepMs.map((ms, i) => [i, ms]).filter(([, ms]) => ms >= 1500)
            await pumpUntil(() => events.length > 1, 400)
            const done = events[1]
            if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
            expect(done.ok ? "ok" : done.error).toBe("ok")
            // Liveness: the take played on past the stall.
            expect(steps).toBeGreaterThan(25)
            // One step held for the 2 s wait, not one a step; and every step after it counted.
            // A red names the held steps [index, ms] and the longest step.
            const longest = Math.max(...stepMs)
            expect({ held: held.length === 1 ? 1 : JSON.stringify(held), longest: longest >= 1900 ? "2 s or more" : `${longest} ms` })
                .toEqual({ held: 1, longest: "2 s or more" })
            expect(done.videoLate).toBeGreaterThanOrEqual(steps - 1)
        } finally {
            magerie.video._stallSessionOpenForTests(0)
            magerie.video.destroySession(sid!)
        }
    })

    // Headless H3: the sound of what plays is the video's own track, mixed
    // each step at the take's time from each session's audio mix (its clips'
    // volumes, envelopes, fades) and its output volume. A volume change
    // mid-take shows on both sides of it. The clip ends inside the take
    // (1.18 s), so nothing plays on once the export lets the clock go.
    test("a session's sound is in the video at the take's time, at its clip's volume on each side of a change mid-take, and stops at its end", async () => {
        const CLIP = 0.8
        const wav = writeTestWav(fs().join(dir, "tone.wav"), CLIP, { rate: 48000 })
        const descAt = (volume: number) => JSON.stringify({
            schemaVersion: 2, width: 16, height: 16, fps: FPS, duration: CLIP,
            tracks: [{ kind: "audio", clips: [{ sourceRef: { path: wav, guid: "a-h3", hasAudio: true }, timelineStart: 0, duration: CLIP, sourceIn: 0, speed: 1, kind: "audio", audioEnabled: true, volume }] }],
        })
        const events = await startStepped()
        // A few silent steps, then the clip plays.
        for (let i = 0; i < 6; i++) expect(rec()._stepExportForTests!(1)).toBe(1)
        const sid = magerie.video.createSession(descAt(1))
        expect(sid ? "session" : "none").toBe("session")
        try {
            const playAt = rec().playStatus()!.nowMs
            magerie.video.play(sid!)
            let changeAt = -1
            for (let i = 0; i < 2000 && rec().playStatus()?.playing; i++) {
                expect(rec()._stepExportForTests!(1)).toBe(1)
                if (changeAt < 0 && rec().playStatus()!.nowMs >= playAt + 350) {
                    changeAt = rec().playStatus()!.nowMs
                    expect(magerie.video.setDescriptor(sid!, descAt(0.25))).toBe(true)
                }
            }
            // Liveness: the take played past the change, and the clip's end.
            expect(changeAt).toBeGreaterThan(0)
            const endAt = playAt + CLIP * 1000
            const lastMs = rec().playStatus()!.nowMs
            expect(lastMs).toBeGreaterThan(endAt + 150)
            await pumpUntil(() => events.length > 1, 400)
            const done = events[1]
            if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
            expect(done.ok ? "ok" : done.error).toBe("ok")
            // The track is the video's length, at 48 kHz.
            expect(Math.abs(done.audioFrames - done.seconds * 48000)).toBeLessThan(48000 / FPS + 1)
            const out = fs().join(dir, "out.mp4")
            const info = await probe(out)
            expect(info?.hasAudio).toBe(true)
            // The file's time is the take's from the export's mark.
            const markMs = lastMs - done.takeMs
            const HZ = 40
            const env = await envelopeSamples(out, 0, done.seconds, HZ, "rms", { budgetMs: 20000 })
            const mean = (fromMs: number, toMs: number) => {
                const a = Math.floor((fromMs - markMs) / 1000 * HZ), b = Math.floor((toMs - markMs) / 1000 * HZ)
                const xs = env.slice(a, b)
                return xs.reduce((s, v) => s + v, 0) / Math.max(1, xs.length)
            }
            const silent = mean(markMs, playAt - 50)
            const loud = mean(playAt + 75, changeAt - 75)
            const quiet = mean(changeAt + 125, endAt - 75)
            const after = mean(endAt + 75, lastMs - 25)
            console.log(`[record-export-stepped] H3 rms: before play ${silent.toFixed(4)}, at 1 ${loud.toFixed(4)}, at 0.25 ${quiet.toFixed(4)} (ratio ${(quiet / loud).toFixed(3)}), after its end ${after.toFixed(4)}`)
            expect({ silentBeforePlay: silent < 0.01, silentAfterEnd: after < 0.01 }).toEqual({ silentBeforePlay: true, silentAfterEnd: true })
            expect({ heardAtOne: loud > 0.1 }).toEqual({ heardAtOne: true })
            // A quarter of the gain is a quarter of the RMS (AAC keeps it within a few %).
            expect({ quarterAfter: Math.abs(quiet / loud - 0.25) < 0.03 }).toEqual({ quarterAfter: true })
        } finally {
            magerie.video.destroySession(sid!)
        }
    })

    // A loop's sound goes on across its wraps (the reader opens again at the
    // start); destroyed before the take ends, so nothing plays on after.
    test("a looping session's sound goes on across its wraps, and stops when it goes", async () => {
        const CLIP = 0.25
        const wav = writeTestWav(fs().join(dir, "loop.wav"), CLIP, { rate: 48000 })
        const desc = JSON.stringify({
            schemaVersion: 2, width: 16, height: 16, fps: FPS, duration: CLIP,
            tracks: [{ kind: "audio", clips: [{ sourceRef: { path: wav, guid: "a-h3-loop", hasAudio: true }, timelineStart: 0, duration: CLIP, sourceIn: 0, speed: 1, kind: "audio", audioEnabled: true }] }],
        })
        const events = await startStepped()
        for (let i = 0; i < 6; i++) expect(rec()._stepExportForTests!(1)).toBe(1)
        const sid = magerie.video.createSession(desc)
        expect(sid ? "session" : "none").toBe("session")
        let goneAt = -1
        try {
            magerie.video.setLooping(sid!, true)
            const playAt = rec().playStatus()!.nowMs
            magerie.video.play(sid!)
            for (let i = 0; i < 2000 && rec().playStatus()?.playing; i++) {
                expect(rec()._stepExportForTests!(1)).toBe(1)
                if (goneAt < 0 && rec().playStatus()!.nowMs >= playAt + 2.8 * CLIP * 1000) {
                    goneAt = rec().playStatus()!.nowMs
                    magerie.video.destroySession(sid!)
                }
            }
            // Liveness: three wraps, and the take went on past the destroy.
            expect(goneAt).toBeGreaterThan(0)
            const lastMs = rec().playStatus()!.nowMs
            expect(lastMs).toBeGreaterThan(goneAt + 150)
            await pumpUntil(() => events.length > 1, 400)
            const done = events[1]
            if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
            expect(done.ok ? "ok" : done.error).toBe("ok")
            const markMs = lastMs - done.takeMs
            const HZ = 40
            const env = await envelopeSamples(fs().join(dir, "out.mp4"), 0, done.seconds, HZ, "rms", { budgetMs: 20000 })
            const window = (fromMs: number, toMs: number) => env.slice(Math.floor((fromMs - markMs) / 1000 * HZ), Math.floor((toMs - markMs) / 1000 * HZ))
            const playing = window(playAt + 75, goneAt - 75)
            const after = window(goneAt + 75, lastMs - 25)
            const min = Math.min(...playing), mean = playing.reduce((s, v) => s + v, 0) / playing.length
            const afterMax = Math.max(...after)
            console.log(`[record-export-stepped] H3 loop rms: min ${min.toFixed(4)}, mean ${mean.toFixed(4)} over ${playing.length}, after ${afterMax.toFixed(4)}`)
            // Every window across the wraps as loud as the rest: no gap.
            expect({ heard: mean > 0.1, noGap: min > 0.9 * mean, silentAfter: afterMax < 0.01 }).toEqual({ heard: true, noGap: true, silentAfter: true })
        } finally {
            if (sid && goneAt < 0) magerie.video.destroySession(sid)
        }
    })

    // A headless Magerie opens no sound output, ever: a
    // session with sound, played mid-export and still playing when the export
    // ends and lets the clock go, plays on in silence, its sound in the track.
    test("a headless app's session opens no sound output, during the export or after it, and its sound is still in the track", async () => {
        const audio = () => magerie._testAudioForTests!()
        const wav = writeTestWav(fs().join(dir, "long.wav"), 3, { rate: 48000 })
        const desc = JSON.stringify({
            schemaVersion: 2, width: 16, height: 16, fps: FPS, duration: 3,
            tracks: [{ kind: "audio", clips: [{ sourceRef: { path: wav, guid: "a-silent", hasAudio: true }, timelineStart: 0, duration: 3, sourceIn: 0, speed: 1, kind: "audio", audioEnabled: true }] }],
        })
        magerie._testAudioForTests!("headless")
        let sid: string | null = null
        try {
            expect(audio().soundOutput).toBe(false)
            const opened = audio().outputsOpened
            const events = await startStepped()
            for (let i = 0; i < 6; i++) expect(rec()._stepExportForTests!(1)).toBe(1)
            sid = magerie.video.createSession(desc)
            expect(sid ? "session" : "none").toBe("session")
            const playAt = rec().playStatus()!.nowMs
            magerie.video.play(sid!)
            for (let i = 0; i < 2000 && rec().playStatus()?.playing; i++) expect(rec()._stepExportForTests!(1)).toBe(1)
            const lastMs = rec().playStatus()!.nowMs
            expect({ outputsDuringExport: audio().outputsOpened - opened }).toEqual({ outputsDuringExport: 0 })
            await pumpUntil(() => events.length > 1, 400)
            const done = events[1]
            if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
            expect(done.ok ? "ok" : done.error).toBe("ok")
            expect(done.soundOutput).toBe(false)
            // After: the clock is the session's own again, and it plays on
            // (liveness: its time moves on the wall), with no output.
            const t0 = magerie.video.getStatus(sid!)?.time ?? -1
            expect(t0).toBeGreaterThan(0)
            for (let i = 0; i < 15; i++) {
                advanceFrames(1)
                await wallSleep(20)
            }
            const after = magerie.video.getStatus(sid!)
            expect({ playing: after?.playing, moved: (after?.time ?? -1) > t0 + 0.1 }).toEqual({ playing: true, moved: true })
            expect({ outputsAfter: audio().outputsOpened - opened }).toEqual({ outputsAfter: 0 })
            // The track has its sound all the same.
            const markMs = lastMs - done.takeMs
            const HZ = 40
            const env = await envelopeSamples(fs().join(dir, "out.mp4"), 0, done.seconds, HZ, "rms", { budgetMs: 20000 })
            const played = env.slice(Math.floor((playAt + 75 - markMs) / 1000 * HZ), Math.floor((lastMs - 50 - markMs) / 1000 * HZ))
            expect({ heard: played.length > 0 && Math.min(...played) > 0.5 }).toEqual({ heard: true })
        } finally {
            if (sid) magerie.video.destroySession(sid)
            magerie._testAudioForTests!("windowed")
        }
    })

    test("a windowed app's export says it may sound", async () => {
        const events = await startStepped()
        for (let i = 0; i < 2000 && rec().playStatus()?.playing; i++) expect(rec()._stepExportForTests!(1)).toBe(1)
        await pumpUntil(() => events.length > 1, 400)
        const done = events[1]
        if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
        expect(done.soundOutput).toBe(true)
    })

    test("export_replay, as magerie export-take calls it, writes the whole take to the folder and answers with the file", async () => {
        mountBoard()
        const opened = openReplayWindow(fixtureTake(), fs().join(dir, "replays"))
        expect(opened.ok ? "opened" : opened.error).toBe("opened")
        const refs: MCPAppRefs = {
            getGraph: () => ({ nodes: [], connections: [] }),
            getDocumentName: () => "Board take 1",
            getFilePath: () => null,
            getIsDirty: () => false,
            dispatchAction: () => {},
            getBridge: () => null,
            pipeline: { getNodeOutput: () => null, execute: () => {} },
            undo: () => {},
            redo: () => {},
            getCanUndo: () => false,
            getCanRedo: () => false,
            isHeadless: () => true,
        }
        const server = createMCPServer(createMCPContext(refs))
        server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
        const folder = fs().join(dir, "videos")
        let answer: JSONRPCResponse | null = null
        void Promise.resolve(server.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "export_replay", arguments: { folder, fps: FPS } } } as JSONRPCRequest))
            .then((r) => { answer = r as JSONRPCResponse })
        // The headless host's pass: a step while the export drives frames,
        // else a frame.
        let steps = 0
        for (let i = 0; i < 3000 && !answer; i++) {
            const ran = rec()._stepExportForTests!(1)
            steps += ran
            if (ran === 0) advanceFrames(1)
            await wallSleep(ran ? 0 : 5)
        }
        if (!answer) throw new Error("export_replay never answered")
        const result = (answer as JSONRPCResponse).result as { isError?: boolean; content: Array<{ text?: string }>; structuredContent?: { success: boolean; path: string; endedBy: string } }
        expect(result.isError ? result.content[0]?.text : "ok").toBe("ok")
        expect(result.structuredContent!.endedBy).toBe("end")
        const path = result.structuredContent!.path
        expect(fs().dirname(path)).toBe(folder)
        expect(fs().basename(path).endsWith(".mp4")).toBe(true)
        // Liveness: the steps made the video.
        expect(steps).toBeGreaterThan(30)
        const info = await probe(path)
        if (!info) throw new Error("the video does not open")
        expect(Math.abs(info.duration - 1176.719 / 1000)).toBeLessThan(1.5 / FPS)
    })
}, { platformGated: !HAS_WRITER })

describe("Record Mode: a take a headless app opens is never its document", () => {
    beforeEach(() => {
        freshDir()
        releaseBoard()
    })
    afterEach(() => {
        _resetReplayForTests()
        releaseBoard()
    })

    test("a take opened as the board's document opens a clone of its board: a save writes the clone, the take's bytes stay", async () => {
        mountBoard()
        const take = fixtureTake()
        const before = fs().readFileBuffer(take)
        if (!before.ok) throw new Error("cannot read the take")
        const paths: Array<string | null> = []
        let handle: DocumentHandle | null = null
        const actions = new Proxy({}, {
            get: (_t, key) => key === "setFilePath" ? (path: string | null) => { paths.push(path) } : key === "documentHandle" ? undefined : () => {},
        }) as ApplyOpenedDocumentActions
        const ok = await openTakeReplay(take, {
            draftsDir: dir,
            setUpload: () => {},
            setDocHandle: (h) => { handle = h },
            closeDocHandle: () => {},
            docHandleRef: { current: null },
            applyActions: actions,
        })
        expect(ok).toBe(true)
        // The document's file is the clone, never the take.
        const doc = handle as DocumentHandle | null
        if (!doc) throw new Error("no document handle")
        expect(paths.length).toBe(1)
        expect(paths[0] === take).toBe(false)
        expect(doc.filePath === take).toBe(false)
        expect(doc.filePath).toBe(paths[0]!)
        // A save of the document leaves the take as it was.
        const saved = doc.save()
        expect(saved.ok ? "saved" : saved.error.message).toBe("saved")
        const after = fs().readFileBuffer(take)
        if (!after.ok) throw new Error("cannot read the take")
        const a = new Uint8Array(after.value)
        const b = new Uint8Array(before.value)
        expect(a.length).toBe(b.length)
        expect(a.every((v, i) => v === b[i])).toBe(true)
        doc.close()
    })
})
