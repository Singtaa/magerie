// Record Mode and the window's size (docs/design/record-mode.md sections 3
// and 5). A replay plays in the take's window size, so its export is that
// size times the display's scale: the window is sized to the take before
// the capture starts (a capture fixes its size then), and the card offers
// that size, not the window's as it was when Export was pressed. Measured
// 8 Nov 2026: a 1280 x 800 take exported from a 1728 x 1000 window came out
// 3456 x 2000, the take's picture scaled into it with a black band.
//
// A take bigger than the screen does not play: AppKit kept a 2400 x 1300
// take's window to the screen's 1000 visible points, the face sat below
// the window, a window event put the layout back to the window mid-play,
// and the export was cut and scaled. The face says so, and that Export
// still works: it runs in the background, a headless Magerie at the take's
// size (record-export-background). Continue from here stays.

import React from "react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, wallSleep, repoPath, click, getText, expectElement } from "./framework"
import { View } from "magerie-react"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { NativeExportEvent } from "../src/magerie"
import { openReplayWindow, RecorderPanel, getRecordState, exportReplay } from "../src/record"
import { _resetReplayForTests, setRecordState, _setSavedTakesFolderForTests, _resetExportSettingsForTests } from "../src/record/testing"
import { ThemeProvider } from "../src/theme"
import { setBoardClock, endTake } from "../src/determinism"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"

const fs = () => magerie.fs
const rec = () => magerie.record!

/** The move-undo fixture's window, in points (its state row). */
const TAKE = { w: 1280, h: 800 }
/** The window before Play: smaller than the take. */
const BEFORE = { w: 1000, h: 700 }

const even = (n: number) => { const r = Math.round(n); return r - (r % 2) }

/** The text under the element `testId`, depth first. */
function textUnder(testId: string): string {
    const find = (n: ReturnType<typeof magerie.snapshotElementTree>): ReturnType<typeof magerie.snapshotElementTree> => {
        if (!n) return null
        if (n.testId === testId) return n
        for (const c of n.children) {
            const f = find(c)
            if (f) return f
        }
        return null
    }
    const texts: string[] = []
    const walk = (n: NonNullable<ReturnType<typeof magerie.snapshotElementTree>>) => {
        if (n.text) texts.push(n.text)
        n.children.forEach(walk)
    }
    const at = find(magerie.snapshotElementTree())
    if (!at) throw new Error(`no element ${testId}`)
    walk(at)
    return texts.join(" ")
}

describe("Record Mode: a replay's video is the take's size", () => {
    let dir = ""
    let seq = 0

    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-window-size"), `case-${Date.now()}-${++seq}`)
        const takes = fs().join(dir, "Magerie Takes")
        fs().mkdir(takes, true)
        _setSavedTakesFolderForTests(takes)
        _resetExportSettingsForTests()
        releaseBoard()
        rec()._fakeExportCaptureForTests!(true)
    })
    afterEach(() => {
        rec().exportStop()
        rec()._fakeExportCaptureForTests!(false)
        rec()._screenRoomForTests!(0, 0)
        setBoardClock(null)
        endTake()
        _resetReplayForTests()
        _setSavedTakesFolderForTests(null)
        _resetExportSettingsForTests()
        setRecordState({ lastTake: null, error: null, exportRun: null })
        releaseBoard()
    })

    /** The window at BEFORE, the 1280 x 800 fixture open as a replay in it,
     *  not played yet. */
    function openFace(): void {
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
                    <GraphContentAreaBoard graph={start} activeTool="pointer" undoRef={undo} redoRef={redo} />
                    <RecorderPanel />
                </View>
            </ThemeProvider>,
        )
        flushAll()
        advanceFrames(3)
        // Liveness: the window is not the take's yet.
        const root = magerie.snapshotElementTree()!
        expect(`${root.rect.w}x${root.rect.h}`).toBe(`${BEFORE.w}x${BEFORE.h}`)
        expectElement("replay-export-button").toBeVisible()
    }

    test("the card offers the take's size times the display's, not the window's", () => {
        openFace()
        click("replay-export-button")
        flushAll()
        const scale = magerie.getDevicePixelRatio() || 1
        expect(textUnder("replay-export-size-toggle")).toBe(`${even(TAKE.w * scale)} × ${even(TAKE.h * scale)}, full detail`)
    })

    test("Export sizes the window to the take before the capture starts: the video is the take's points times the scale", async () => {
        openFace()
        const scale = magerie.getDevicePixelRatio() || 1
        let finished: Extract<NativeExportEvent, { type: "finished" }> | null = null
        const r = rec()
        const exportStart = r.exportStart
        r.exportStart = (settings, onEvent) => exportStart.call(r, settings, (event: NativeExportEvent) => {
            if (event.type === "finished") finished = event
            onEvent(event)
        })
        try {
            click("replay-export-button")
            flushAll()
            click("replay-export-start")
            flushAll()
            for (let i = 0; i < 600 && getRecordState().exportRun?.phase !== "done"; i++) {
                advanceFrames(1)
                await wallSleep(4)
            }
        } finally {
            r.exportStart = exportStart
        }
        const run = getRecordState().exportRun
        if (run?.phase !== "done") throw new Error(`the export did not finish: ${JSON.stringify(run)}`)
        const f = finished as Extract<NativeExportEvent, { type: "finished" }> | null
        if (!f) throw new Error("no finished event")
        expect(f.ok ? "ok" : f.error).toBe("ok")
        expect(`${f.width}x${f.height}`).toBe(`${even(TAKE.w * scale)}x${even(TAKE.h * scale)}`)
    })
})

describe("Record Mode: a take bigger than the screen does not play", () => {
    let dir = ""
    let seq = 0

    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-window-size"), `big-${Date.now()}-${++seq}`)
        const takes = fs().join(dir, "Magerie Takes")
        fs().mkdir(takes, true)
        _setSavedTakesFolderForTests(takes)
        _resetExportSettingsForTests()
        releaseBoard()
        rec()._fakeExportCaptureForTests!(true)
    })
    afterEach(() => {
        rec().pause()
        rec().exportStop()
        rec()._fakeExportCaptureForTests!(false)
        rec()._hideBackgroundExportForTests!(false)
        rec()._screenRoomForTests!(0, 0)
        setBoardClock(null)
        endTake()
        _resetReplayForTests()
        _setSavedTakesFolderForTests(null)
        _resetExportSettingsForTests()
        setRecordState({ lastTake: null, error: null, exportRun: null })
        releaseBoard()
    })

    /** The 1280 x 800 fixture open as a replay, in a window of `BEFORE`,
     *  on a screen with room for `room` points. */
    function openOnScreen(room: { w: number; h: number }): void {
        rec()._screenRoomForTests!(room.w, room.h)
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
        expectElement("replay-play-button").toBeVisible()
    }

    const windowNow = () => { const r = magerie.snapshotElementTree()!.rect; return `${r.w}x${r.h}` }

    test("Play does nothing, the window keeps its size, and the face says so, and that Export still works where it does (a headless export: the Mac)", () => {
        openOnScreen({ w: 1000, h: 700 })
        // Beside the fixture's other note (it has no recorded brush).
        const exports = rec().exportStatus().backgroundAvailable
        expect(getText("replay-note-text")).toContain("Too big to play on this screen.")
        expect(`${getText("replay-note-text").includes("Export still works.")} ${!!magerie.findElementByTestId("replay-export-button")}`).toBe(`${exports} ${exports}`)
        expectElement("replay-note-text").toMeetWCAG("AA", "replay-note")
        expectElement("replay-note").toBeInsideOf("app-root")
        click("replay-play-button")
        flushAll()
        advanceFrames(5)
        expect(`${rec().playStatus()!.playing} ${windowNow()}`).toBe(`false ${BEFORE.w}x${BEFORE.h}`)
    })

    test("the platform's own room: the Mac's screen holds the test window; Windows does not say yet, so every take fits", () => {
        openOnScreen({ w: 0, h: 0 })
        const fit = rec().playStatus()!.screen
        expect(fit.fits).toBe(true)
        // The Mac's room is the screen's visible frame less the title bar, and
        // the test window (1280 x 800) is on that screen. Windows sets no
        // room (0 x 0).
        const mac = magerie.platform === "macos"
        expect(fit.room.w >= 1280 && fit.room.h >= 800).toBe(mac)
        // Only the Mac has a headless host to export a too-big take in.
        expect(rec().exportStatus().backgroundAvailable).toBe(mac)
    })

    test("where no headless export runs (Windows so far), a too-big take's face does not promise Export, offers none, and Export refuses: no child starts (liveness: the first test, where the Mac offers it)", async () => {
        rec()._hideBackgroundExportForTests!(true)
        openOnScreen({ w: 1000, h: 700 })
        expect(rec().exportStatus().backgroundAvailable).toBe(false)
        expect(getText("replay-note-text")).toContain("Too big to play on this screen.")
        expect(getText("replay-note-text")).not.toContain("Export still works")
        expect(magerie.findElementByTestId("replay-export-button")).toBeFalsy()
        const done = await exportReplay()
        expect(done.ok ? "exported" : done.error).toBe("Export is not available here yet")
        expect(`${rec().exportStatus().running} ${rec().exportStatus().background}`).toBe("false false")
    })

    test("liveness: on a screen with room for it, the same take plays at its size", () => {
        openOnScreen({ w: 1400, h: 900 })
        expect(magerie.findElementByTestId("replay-note-text") ? getText("replay-note-text") : "").not.toContain("Too big to play")
        click("replay-play-button")
        flushAll()
        advanceFrames(3)
        expect(`${rec().playStatus()!.playing} ${windowNow()}`).toBe(`true ${TAKE.w}x${TAKE.h}`)
    })
})
