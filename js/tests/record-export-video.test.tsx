// Record Mode export end to end, with the window's own capture
// (platform/windows/WindowsWindowVideo.cpp): a take's replay exported through
// the card, then the .mp4 read back. Its length is the take's at 60 fps, its
// size the window's, the replayed cursor is drawn in its frames and the face
// is not in them. And a capture that cannot write says why, and leaves no file.

import React from "react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, wallSleep, repoPath, click, getRect, expectElement, readTexture, readRegion } from "./framework"
import { View } from "magerie-react"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { NativeExportEvent } from "../src/magerie"
import { openReplayWindow, RecorderPanel, getRecordState, RECORDER_PANEL_TEST_ID } from "../src/record"
import { _resetReplayForTests, setRecordState, _setSavedTakesFolderForTests, _resetExportSettingsForTests } from "../src/record/testing"
import { ThemeProvider } from "../src/theme"
import { setBoardClock, endTake } from "../src/determinism"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"

const fs = () => magerie.fs
const rec = () => magerie.record!
type Drawn = NonNullable<ReturnType<NonNullable<NonNullable<typeof magerie.record>["_exportCursorForTests"]>>>
type Rect = { x: number; y: number; width: number; height: number }
type Probe ={ duration: number; fps: number; width: number; height: number; hasAudio: boolean; codec: string }

const probe = (path: string) => new Promise<Probe | null>((resolve) => magerie.video.probe(path, resolve))
const thumbnail = (path: string, timeSec: number, maxDim: number) =>
    new Promise<{ textureId: string; width: number; height: number } | null>((resolve) => magerie.video.thumbnail(path, timeSec, maxDim, resolve))

/** The luminance spread over a rect of a decoded frame (`scale` its pixels
 *  a point): text or a cursor's art shows both dark and light. */
function spread(px: ReturnType<typeof readTexture>, r: { x: number; y: number; width: number; height: number }, scale: number): number {
    let lo = 255, hi = 0
    const x0 = Math.max(0, Math.floor(r.x * scale)), y0 = Math.max(0, Math.floor(r.y * scale))
    const x1 = Math.min(px.width, Math.ceil((r.x + r.width) * scale)), y1 = Math.min(px.height, Math.ceil((r.y + r.height) * scale))
    for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
            const p = px.at(x, y)
            const l = 0.2126 * p.r + 0.7152 * p.g + 0.0722 * p.b
            lo = Math.min(lo, l)
            hi = Math.max(hi, l)
        }
    }
    return hi - lo
}

/** `a` grown to hold `b` padded by `pad`. */
function union(a: Rect | null, b: Rect, pad: number): Rect {
    const x0 = Math.min(a?.x ?? Infinity, b.x - pad), y0 = Math.min(a?.y ?? Infinity, b.y - pad)
    const x1 = Math.max(a ? a.x + a.width : -Infinity, b.x + b.width + pad), y1 = Math.max(a ? a.y + a.height : -Infinity, b.y + b.height + pad)
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

/** The mean luminance difference between a decoded frame and the window's
 *  device pixels (`k` pixels a point, the same size), inside `within` (or
 *  the whole frame) and outside each of `outside`, every 4th pixel. */
function differs(px: ReturnType<typeof readTexture>, screen: ReturnType<typeof readTexture>, k: number, within: Rect | null, outside: Rect[]): number {
    const inside = (r: Rect, x: number, y: number) => x >= r.x * k && x < (r.x + r.width) * k && y >= r.y * k && y < (r.y + r.height) * k
    const x0 = within ? Math.max(0, Math.floor(within.x * k)) : 0, y0 = within ? Math.max(0, Math.floor(within.y * k)) : 0
    const x1 = within ? Math.min(px.width, Math.ceil((within.x + within.width) * k)) : px.width
    const y1 = within ? Math.min(px.height, Math.ceil((within.y + within.height) * k)) : px.height
    let sum = 0, n = 0
    for (let y = y0; y < y1; y += 4) {
        for (let x = x0; x < x1; x += 4) {
            if (outside.some((r) => inside(r, x, y))) continue
            const p = px.at(x, y), q = screen.at(x, y)
            sum += Math.abs(0.2126 * (p.r - q.r) + 0.7152 * (p.g - q.g) + 0.0722 * (p.b - q.b))
            n++
        }
    }
    return n ? sum / n : 0
}

describeIf(magerie.platform === "windows", "Record Mode export with the window's own capture: the video read back", () => {
    let dir = ""
    let takes = ""
    let seq = 0

    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-export-video"), `case-${Date.now()}-${++seq}`)
        takes = fs().join(dir, "Magerie Takes")
        fs().mkdir(takes, true)
        _setSavedTakesFolderForTests(takes)
        _resetExportSettingsForTests()
        releaseBoard()
        rec()._fakeExportCaptureForTests!(false)
    })
    afterEach(() => {
        rec().exportStop()
        setBoardClock(null)
        endTake()
        _resetReplayForTests()
        _setSavedTakesFolderForTests(null)
        _resetExportSettingsForTests()
        setRecordState({ lastTake: null, error: null, exportRun: null })
        releaseBoard()
    })

    /** The move-undo fixture (1.18 s) open as a replay, the face up;
     *  `untilMs` runs it on that long with the pointer moving every frame
     *  (circles, and a press held for three seconds in each six: a box
     *  select), so every frame of the video is a new one. */
    function openFace(untilMs?: number): void {
        const take = fs().join(dir, "Board take 1.mgr")
        const r = fs().readFileBuffer(repoPath("js/tests/fixtures/record/format2-move-undo.mgr"))
        if (!r.ok) throw new Error("cannot read the fixture")
        const w = fs().writeFileBuffer(take, r.value)
        if (!w.ok) throw new Error(w.error.message)
        if (untilMs) {
            let down = false
            for (let i = 0, t = 1200; t < untilMs - 200; i++, t = 1200 + (i * 1000) / 60) {
                const a = i / 90
                const x = Math.round(640 + 420 * Math.cos(a)), y = Math.round(400 + 260 * Math.sin(a * 1.3))
                const pressed = Math.floor((t - 1200) / 3000) % 2 === 1
                const e = pressed === down ? "move" : pressed ? "down" : "up"
                down = pressed
                const row = { t: Number(t.toFixed(3)), k: "ptr", e, x, y, b: 0, bs: down ? 1 : 0, m: 0, ts: 0, injected: true }
                expect(rec()._appendTakeRowForTests!(take, "input", "ptr", JSON.stringify(row))).toBe(true)
            }
            expect(rec()._setTakeMetaForTests!(take, "endMs", String(untilMs))).toBe(true)
        }
        const opened = openReplayWindow(take, fs().join(dir, "replays"))
        expect(opened.ok ? "opened" : opened.error).toBe("opened")
        const start = { nodes: [createGraphNode({ type: "noise", x: 200, y: 200, id: "n1" })], connections: [] } as unknown as Graph
        const undo = { current: null } as React.MutableRefObject<(() => void) | null>
        const redo = { current: null } as React.MutableRefObject<(() => void) | null>
        mountTestHarness(
            <ThemeProvider>
                <View testID="window" style={{ width: 1280, height: 800 }}>
                    <GraphContentAreaBoard graph={start} activeTool="pointer" undoRef={undo} redoRef={redo} />
                    <RecorderPanel />
                </View>
            </ThemeProvider>,
        )
        flushAll()
        advanceFrames(3)
        expectElement("replay-export-button").toBeVisible()
    }

    test("a take exported through the card: as long as the take at 60 fps, the window's size, the replayed cursor drawn and the face out of it", { timeout: 30000 }, async () => {
        openFace()
        const face = getRect(RECORDER_PANEL_TEST_ID)
        click("replay-export-button")
        flushAll()
        click("replay-export-start")
        flushAll()
        // The real capture runs on the wall clock: frames until it is done,
        // the cursor it drew last kept.
        let cursor: Drawn | null = null
        let chips: Rect | null = null
        let sawRunning = false
        for (let i = 0; i < 3000 && getRecordState().exportRun?.phase !== "done"; i++) {
            if (getRecordState().exportRun?.phase === "running") sawRunning = true
            advanceFrames(1)
            const d = rec()._exportCursorForTests!()
            if (d?.drawn) cursor = d
            // The chips' pill (the overlay itself spans the window's width).
            for (let c = 0; magerie.findElementByTestId(`replay-export-key-${c}`); c++) chips = union(chips, getRect(`replay-export-key-${c}`), 12)
            await wallSleep(4)
        }
        expect(sawRunning).toBe(true)
        const run = getRecordState().exportRun
        if (run?.phase !== "done") throw new Error(`the export did not finish: ${JSON.stringify(run)}`)
        expect(`${run.endedBy} ${run.error ?? ""}`).toBe("end ")
        if (!run.path) throw new Error("no video")
        expect(fs().exists(run.path)).toBe(true)
        // Nothing of the writing is left beside it.
        const left = fs().readDir(takes)
        expect(left.ok ? left.value.map((e) => e.name).sort() : left.error.message).toEqual(["Board take 1.mp4"])

        // As long as the take, at 60 fps, with the app's sound.
        const info = await probe(run.path)
        if (!info) throw new Error("the video does not read back")
        const scale = magerie.getDevicePixelRatio()
        expect(["avc1", "h264"]).toContain(info.codec.toLowerCase())
        expect(Math.round(info.fps)).toBe(60)
        expect(Math.abs(info.duration - run.takeMs / 1000)).toBeLessThan(2 / 60)
        // A whole number of frames (seconds come to the ms).
        expect(Math.abs(run.seconds * 60 - Math.round(run.seconds * 60))).toBeLessThan(0.1)
        expect(Math.abs(Math.round(run.seconds * 60) - (run.takeMs * 60) / 1000)).toBeLessThanOrEqual(1)
        expect(info.width).toBe(Math.round(1280 * scale))
        expect(info.height).toBe(Math.round(800 * scale))
        expect(info.hasAudio).toBe(true)

        // The last frame against the window now (the board as the take left
        // it, the face back, no cursor or key chips drawn): the same pixels
        // but for the face, absent from the video, and the replayed cursor
        // and keys, drawn in it.
        if (!cursor) throw new Error("the export drew no cursor")
        if (!chips) throw new Error("the export drew no key chips")
        const thumb = await thumbnail(run.path, info.duration - 1.5 / 60, info.width)
        if (!thumb) throw new Error("no frame decodes")
        const frame = readTexture(thumb.textureId)
        magerie.gpu!.releaseTexture(thumb.textureId)
        flushAll()
        const screen = readRegion({ x: 0, y: 0, width: 1280, height: 800 }, { device: true })
        expect(`${screen.width}x${screen.height}`).toBe(`${frame.width}x${frame.height}`)
        const k = frame.width / 1280
        const away = differs(frame, screen, k, null, [face, cursor, chips])
        const atFace = differs(frame, screen, k, face, [chips])
        const atCursor = differs(frame, screen, k, cursor, [])
        console.log(`[record-export-video] mean luminance difference from the window: the rest ${away.toFixed(2)}, the face ${atFace.toFixed(1)}, the cursor ${atCursor.toFixed(1)}`)
        expect(`the rest ${away < 4}, the face ${atFace > 10}, the cursor ${atCursor > 6}`).toBe("the rest true, the face true, the cursor true")
        expect(spread(frame, cursor, k)).toBeGreaterThan(120)
    })

    test("a take with every frame new keeps pace: each frame captured, encoded and written, the sound written as it plays, none dropped", { timeout: 40000 }, async () => {
        // Eight seconds with every frame new, the app silent: capture,
        // encoder and sound keep pace (the join's pace is pinned in
        // record-export-clock; the 37.6 s measure is in the README).
        const untilMs = 8000
        openFace(untilMs)
        const native = rec().exportStart
        let finished: Extract<NativeExportEvent, { type: "finished" }> | null = null
        rec().exportStart = (settings, onEvent) => native.call(rec(), settings, (e) => {
            if (e.type === "finished") finished = e
            onEvent(e)
        })
        try {
            click("replay-export-button")
            flushAll()
            click("replay-export-start")
            flushAll()
            for (let i = 0; i < 6000 && getRecordState().exportRun?.phase !== "done"; i++) {
                advanceFrames(1)
                await wallSleep(4)
            }
        } finally {
            rec().exportStart = native
        }
        const done = finished as Extract<NativeExportEvent, { type: "finished" }> | null
        if (!done) throw new Error(`the export did not finish: ${JSON.stringify(getRecordState().exportRun)}`)
        expect(`${done.endedBy} ${done.error}`).toBe("end ")
        const frames = Math.round(done.seconds * 60)
        expect(Math.abs(frames - (untilMs * 60) / 1000)).toBeLessThanOrEqual(1)
        // Every output frame written; nearly every one a new capture (a
        // frame the replay drew twice repeats).
        expect(`written ${done.frames}, dropped ${done.dropped}`).toBe(`written ${frames}, dropped 0`)
        expect(done.newFrames).toBeGreaterThan(frames * 0.95)
        // The sound runs the video's whole length, none of it left out.
        expect(Math.abs(done.audioFrames - done.seconds * 48000)).toBeLessThan(48000 / 60)
    })

    test("a capture whose folder is on a drive that is not there says why and ends with no video", { timeout: 20000 }, async () => {
        const events: NativeExportEvent[] = []
        const letter = "QRSTUVWXYZ".split("").find((l) => !fs().exists(`${l}:\\`))
        if (!letter) throw new Error("every drive letter from Q on is taken")
        const folder = `${letter}:\\no-such-drive\\Magerie Takes`
        const bad = `${folder}\\x.mp4`
        // The folder walk stops at the missing drive's root (it overflowed
        // the stack there, on any thread).
        expect(fs().mkdir(folder, true).ok).toBe(false)
        const started = rec().exportStart({ path: bad, fps: 60, cursor: true }, (e) => events.push(e))
        expect(started.ok ? "started" : started.error).toBe("started")
        for (let i = 0; i < 500 && events.length === 0; i++) {
            advanceFrames(1)
            await wallSleep(4)
        }
        const done = events[0]
        if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
        expect(done.ok).toBe(false)
        expect(done.error).toContain(`The folder ${folder} could not be made`)
        expect(done.endedBy).toBe("failed")
        expect(fs().exists(bad)).toBe(false)
        expect(rec().exportStatus().running).toBe(false)
    })
}, { platformGated: magerie.platform !== "windows" })
