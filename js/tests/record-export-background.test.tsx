// Record Mode: a take too big for the screen exports in the background
// (docs/design/record-mode.md, B1). It cannot play in a window (the window
// cannot take its size), so Export starts this app's own executable
// headless at the take's size (--export-job,
// src/core/record/BackgroundTakeExport.h), which writes the .mp4 the H1 way
// and quits. The window plays nothing; the face shows how far the child is,
// with Stop, then the usual line. The child is a real process here: the
// harness app, booting this tree's app bundle (test.sh installs it).
//
// The child touches none of the person's state: here its HOME is a folder
// of the test's, which must stay empty. It dies with its parent: its stdin
// closing (the parent quit or crashed) aborts it, and no file is left.
import React from "react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, wallSleep, repoPath, click, getText, expectElement } from "./framework"
import { View } from "magerie-react"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import { openReplayWindow, RecorderPanel, getRecordState } from "../src/record"
import { _resetReplayForTests, setRecordState, _setSavedTakesFolderForTests, _resetExportSettingsForTests } from "../src/record/testing"
import { ThemeProvider } from "../src/theme"
import { setBoardClock, endTake } from "../src/determinism"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import type { NativeExportEvent } from "../src/magerie"

const fs = () => magerie.fs
const rec = () => magerie.record!

/** The move-undo fixture: 1280 x 800 points at 2x, 1176.719 ms long. */
const TAKE = { w: 1280, h: 800, scale: 2, ms: 1176.719 }
/** The window, smaller than the take, on a screen with room for it only. */
const BEFORE = { w: 1000, h: 700 }

type Probe = { duration: number; fps: number; width: number; height: number; hasAudio: boolean; codec: string }
const probe = (path: string) => new Promise<Probe | null>((resolve) => magerie.video.probe(path, resolve))

/** Frames and the child's events (read on the frame loop) until `done`;
 *  the child boots in a few seconds and exports in about the take's length. */
async function pumpUntil(done: () => boolean, ms = 20000): Promise<boolean> {
    const until = Date.now() + ms
    while (!done() && Date.now() < until) {
        advanceFrames(1)
        await wallSleep(20)
    }
    return done()
}

const exportDone = () => getRecordState().exportRun?.phase === "done"
const progressAt = () => {
    const run = getRecordState().exportRun
    return run?.phase === "running" && run.background ? run.takeMs : -1
}
const entries = (path: string) => {
    const r = fs().readDir(path, { includeHidden: true })
    return r.ok ? r.value.map((e) => e.name).sort() : [`<${r.error.code}>`]
}
/** Every file under `path`, relative to it. */
const filesUnder = (path: string) => {
    const r = fs().readDir(path, { includeHidden: true, recursive: true })
    return r.ok ? r.value.map((e) => e.path.slice(path.length + 1) + (e.isDirectory ? "/" : "")).sort() : [`<${r.error.code}>`]
}

// The child writes its file through the platform's video file writer: the
// Mac's (AVAssetWriter) so far.
const HAS_WRITER = typeof magerie !== "undefined" && magerie.platform === "macos"

describeIf(HAS_WRITER, "Record Mode: Export on a take too big for the screen runs it in a headless Magerie", () => {
    let dir = ""
    let takes = ""
    let home = ""
    let seq = 0

    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-export-background"), `case-${Date.now()}-${++seq}`)
        takes = fs().join(dir, "Magerie Takes")
        home = fs().join(dir, "home")
        fs().mkdir(takes, true)
        fs().mkdir(home, true)
        _setSavedTakesFolderForTests(takes)
        _resetExportSettingsForTests()
        releaseBoard()
        // The child's HOME: whatever it writes of the person's lands here.
        rec()._backgroundExportEnvForTests!({ HOME: home })
    })
    afterEach(async () => {
        // A child still running goes as with its parent.
        if (rec()._closeBackgroundExportInputForTests!()) await pumpUntil(() => !rec().exportStatus().running, 10000)
        rec()._backgroundExportEnvForTests!({})
        rec()._screenRoomForTests!(0, 0)
        setBoardClock(null)
        endTake()
        _resetReplayForTests()
        _setSavedTakesFolderForTests(null)
        _resetExportSettingsForTests()
        setRecordState({ lastTake: null, error: null, exportRun: null })
        releaseBoard()
    })

    /** The fixture open as a replay in a window of `BEFORE`, on a screen
     *  with room for `BEFORE` only. */
    function openTooBig(): string {
        rec()._screenRoomForTests!(BEFORE.w, BEFORE.h)
        magerie.setWindowSize(BEFORE.w, BEFORE.h)
        advanceFrames(2)
        const take = fs().join(dir, "Board take 1.mgr")
        const r = fs().readFileBuffer(repoPath("js/tests/fixtures/record/format2-move-undo.mgr"))
        if (!r.ok) throw new Error("cannot read the fixture")
        const w = fs().writeFileBuffer(take, r.value)
        if (!w.ok) throw new Error(w.error.message)
        const opened = openReplayWindow(take, fs().join(dir, "replays"))
        expect(opened.ok ? "opened" : opened.error).toBe("opened")
        const start = { nodes: [createGraphNode({ type: "noise", x: 200, y: 200, id: "n1" })], connections: [] } as unknown as Graph
        const undo = { current: null } as React.MutableRefObject<(() => void) | null>
        const redo = { current: null } as React.MutableRefObject<(() => void) | null>
        mountTestHarness(
            <ThemeProvider>
                <View testID="app-root" style={{ flex: 1 }}>
                    <GraphContentAreaBoard graph={start} activeTool="pointer" undoRef={undo} redoRef={redo} size={BEFORE} />
                    <RecorderPanel />
                </View>
            </ThemeProvider>,
        )
        flushAll()
        advanceFrames(3)
        expectElement("replay-export-button").toBeVisible()
        return take
    }

    const windowNow = () => { const r = magerie.snapshotElementTree()!.rect; return `${r.w}x${r.h}` }

    /** Export from the face: its button, then the card's. */
    function pressExport(): void {
        click("replay-export-button")
        flushAll()
        expect(getText("replay-export-note")).toBe("Exports the whole take (0:01) in the background.")
        click("replay-export-start")
        flushAll()
    }

    test("Export runs the whole take in the background at its size: the face shows how far, the window plays nothing, and the child leaves nothing of the person's", async () => {
        const take = openTooBig()
        const before = fs().readFileBuffer(take)
        if (!before.ok) throw new Error("cannot read the take")
        expect(getText("replay-note-text")).toContain("Too big to play on this screen. Export still works.")
        pressExport()
        // The face stays, with the child's progress and Stop.
        expectElement("replay-export-progress").toBeVisible()
        expectElement("replay-export-progress-text").toMeetWCAG("AA")
        expectElement("replay-export-progress").toBeInsideOf("app-root")
        expectElement("replay-export-stop").toBeVisible()
        expect(getText("replay-export-progress-text")).toBe("Exporting in the background. 0:00 of 0:01.")
        expect(rec().exportStatus().background).toBe(true)
        // The child reports where its take is before it ends.
        expect(await pumpUntil(() => progressAt() > 0 || exportDone())).toBe(true)
        expect(await pumpUntil(exportDone)).toBe(true)
        flushAll()
        // The window never played the take, nor took its size.
        expect(`${rec().playStatus()!.playing} ${windowNow()}`).toBe(`false ${BEFORE.w}x${BEFORE.h}`)
        expect(getText("replay-export-done-text")).toBe("Exported Board take 1.mp4.")
        expectElement("replay-export-show").toBeVisible()
        const out = fs().join(takes, "Board take 1.mp4")
        const info = await probe(out)
        if (!info) throw new Error("the video did not probe")
        // The take's points at the scale it was recorded at, its whole length.
        expect([info.width, info.height]).toEqual([TAKE.w * TAKE.scale, TAKE.h * TAKE.scale])
        expect(Math.abs(info.duration - TAKE.ms / 1000)).toBeLessThan(1.5 / 60)
        expect(entries(takes)).toEqual(["Board take 1.mp4"])
        // Nothing of the person's: the child's HOME has nothing in it, the
        // take is as it was, and the job's folder goes once the child has.
        expect(filesUnder(home)).toEqual([])
        const after = fs().readFileBuffer(take)
        if (!after.ok) throw new Error("cannot read the take")
        expect(after.value.byteLength).toBe(before.value.byteLength)
        expect(new Uint8Array(after.value).every((v, i) => v === new Uint8Array(before.value)[i])).toBe(true)
        const jobs = fs().processCacheDir("magerie-exports")
        expect(await pumpUntil(() => !fs().exists(jobs) || entries(jobs).length === 0, 10000)).toBe(true)
    })

    // The child is a headless Magerie: it may open no sound output, so
    // nothing it plays reaches the person's speakers (the engine's side is
    // record-export-stepped's "a headless app's session").
    test("the child says it opens no sound output, and this window may", async () => {
        openTooBig()
        const events: NativeExportEvent[] = []
        const started = rec().exportStart({ path: fs().join(takes, "silent.mp4"), fps: 60 }, (e) => events.push(e))
        expect(started.ok ? "started" : started.error).toBe("started")
        expect(await pumpUntil(() => events.some((e) => e.type === "finished"))).toBe(true)
        const done = events.find((e) => e.type === "finished")
        if (!done || done.type !== "finished") throw new Error("no finished event")
        expect({ ok: done.ok, background: done.background, soundOutput: done.soundOutput }).toEqual({ ok: true, background: true, soundOutput: false })
        // Liveness for the claim: this, a windowed app, may.
        expect(magerie._testAudioForTests!().soundOutput).toBe(true)
    })

    test("Stop ends the video where the child's take is, as a click does in a window: the file plays to there", async () => {
        rec()._backgroundExportEnvForTests!({ HOME: home, MAGERIE_EXPORT_STEP_DELAY_MS: "40" })
        openTooBig()
        pressExport()
        expectElement("replay-export-progress").toBeVisible()
        expect(await pumpUntil(() => progressAt() >= 300)).toBe(true)
        click("replay-export-stop")
        expect(await pumpUntil(exportDone)).toBe(true)
        flushAll()
        const run = getRecordState().exportRun
        if (run?.phase !== "done") throw new Error("no export line")
        expect(`${run.endedBy} ${run.path === fs().join(takes, "Board take 1.mp4")}`).toBe("stop true")
        expect(getText("replay-export-done-text")).toBe("Stopped at 0:00. Saved Board take 1.mp4.")
        const info = await probe(run.path!)
        if (!info) throw new Error("the video did not probe")
        expect(info.duration).toBeGreaterThan(0.2)
        expect(info.duration).toBeLessThan(TAKE.ms / 1000 - 0.1)
        expect(Math.abs(info.duration - run.takeMs / 1000)).toBeLessThan(1.5 / 60)
        expect(entries(takes)).toEqual(["Board take 1.mp4"])
    })

    test("the parent going mid-export (the child's stdin closes, as when this app quits or crashes) aborts the child: it exits, and no file is left", async () => {
        rec()._backgroundExportEnvForTests!({ HOME: home, MAGERIE_EXPORT_STEP_DELAY_MS: "40" })
        openTooBig()
        pressExport()
        expectElement("replay-export-progress").toBeVisible()
        // Mid-take: the writer has frames in its file by now.
        expect(await pumpUntil(() => progressAt() >= 300)).toBe(true)
        expect(rec()._closeBackgroundExportInputForTests!()).toBe(true)
        // The line comes once the child is gone (reaped): it exited.
        expect(await pumpUntil(exportDone, 10000)).toBe(true)
        const run = getRecordState().exportRun
        if (run?.phase !== "done") throw new Error("no export line")
        expect(`${run.endedBy} ${run.path}`).toBe("failed null")
        expect(rec().exportStatus().running).toBe(false)
        // No .mp4, and no writer's temp file beside where it would be.
        expect(entries(takes)).toEqual([])
        expect(filesUnder(home)).toEqual([])
    })

    test("liveness: the same take on a screen with room for it plays in the window, and its Export is the window's", () => {
        rec()._screenRoomForTests!(1400, 900)
        magerie.setWindowSize(BEFORE.w, BEFORE.h)
        advanceFrames(2)
        const take = fs().join(dir, "Board take 1.mgr")
        const r = fs().readFileBuffer(repoPath("js/tests/fixtures/record/format2-move-undo.mgr"))
        if (!r.ok || !fs().writeFileBuffer(take, r.value).ok) throw new Error("cannot copy the fixture")
        const opened = openReplayWindow(take, fs().join(dir, "replays"))
        expect(opened.ok ? "opened" : opened.error).toBe("opened")
        mountTestHarness(
            <ThemeProvider>
                <View testID="app-root" style={{ flex: 1 }}>
                    <RecorderPanel />
                </View>
            </ThemeProvider>,
        )
        flushAll()
        advanceFrames(3)
        click("replay-export-button")
        flushAll()
        expect(getText("replay-export-note")).toBe("Plays the whole take (0:01). A click or key stops it.")
    })
}, { platformGated: !HAS_WRITER })
