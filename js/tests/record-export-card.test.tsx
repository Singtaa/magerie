// Record Mode export: the card in a replay window (record/ExportCard.tsx).
// Export opens it with the defaults (full detail, 60 fps, cursor and keys on,
// Magerie Takes in Movies), one line under the settings, Cancel and Export;
// Export plays the whole take into a video named after the take and leaves
// the line saying so.

import React from "react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, wallSleep, repoPath, click, getText, getRect, expectElement, auditLayout } from "./framework"
import { View } from "magerie-react"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import { openReplayWindow, RecorderPanel, exportSettings, getRecordState } from "../src/record"
import { _resetReplayForTests, setRecordState, _setSavedTakesFolderForTests, _resetExportSettingsForTests } from "../src/record/testing"
import { ThemeProvider } from "../src/theme"
import { setBoardClock, endTake } from "../src/determinism"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"

const fs = () => magerie.fs
const rec = () => magerie.record!

describe("Record Mode export: the card", () => {
    let dir = ""
    let takes = ""
    let seq = 0

    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-export-card"), `case-${Date.now()}-${++seq}`)
        takes = fs().join(dir, "Magerie Takes")
        fs().mkdir(takes, true)
        _setSavedTakesFolderForTests(takes)
        _resetExportSettingsForTests()
        releaseBoard()
        rec()._fakeExportCaptureForTests!(true)
    })
    afterEach(() => {
        rec().exportStop()
        rec()._fakeExportCaptureForTests!(false)
        setBoardClock(null)
        endTake()
        _resetReplayForTests()
        _setSavedTakesFolderForTests(null)
        _resetExportSettingsForTests()
        setRecordState({ lastTake: null, error: null, exportRun: null })
        releaseBoard()
    })

    /** The move-undo fixture (1.18 s) open as a replay, the face up. */
    function openFace(): void {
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

    test("Export opens the card with the defaults and one line under them, laid out inside the window", () => {
        openFace()
        click("replay-export-button")
        flushAll()
        expectElement("replay-export-card").toBeVisible()
        expectElement("replay-export-card").toBeInsideOf("window")
        expect(auditLayout("replay-export-card").filter((i) => i.severity === "error")).toEqual([])
        for (const id of ["replay-export-size-row", "replay-export-fps-row", "replay-export-cursor-row", "replay-export-keys-row", "replay-export-folder-row", "replay-export-note", "replay-export-cancel", "replay-export-start"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("replay-export-card")
        }
        // The defaults.
        const s = exportSettings()
        expect(`${s.size} ${s.fps} cursor ${s.cursor} keys ${s.keys}`).toBe("full 60 cursor true keys true")
        expect(s.folder).toBe(takes)
        expect(getText("replay-export-folder")).toBe(takes.startsWith(fs().homeDir) ? "~" + takes.slice(fs().homeDir.length) : takes)
        // One line, the take's length in it.
        expect(getText("replay-export-note")).toBe("Plays the whole take (0:01). A click or key stops it.")
        expectElement("replay-export-note").toMeetWCAG("AA")
        expectElement("replay-export-folder").toMeetWCAG("AA")
        const note = getRect("replay-export-note")
        const metrics = magerie.getFontMetrics({ fontSize: 12 })
        expect(note.height).toBeLessThan((metrics.ascent + metrics.descent) * 1.6)
    })

    test("a switch changes its setting, and Cancel closes the card with the settings kept", () => {
        openFace()
        click("replay-export-button")
        flushAll()
        click("replay-export-keys")
        flushAll()
        expect(exportSettings().keys).toBe(false)
        click("replay-export-cursor")
        flushAll()
        expect(exportSettings().cursor).toBe(false)
        click("replay-export-cancel")
        flushAll()
        expect(magerie.findElementByTestId("replay-export-card")).toBeFalsy()
        // Liveness: the face is still up, and opening again shows them kept.
        expectElement("replay-export-button").toBeVisible()
        click("replay-export-button")
        flushAll()
        expectElement("replay-export-card").toBeVisible()
        expect(`${exportSettings().cursor} ${exportSettings().keys}`).toBe("false false")
    })

    test("Export plays the whole take with the face out of the frames, then the line names the video, after the take", async () => {
        openFace()
        click("replay-export-button")
        flushAll()
        click("replay-export-start")
        flushAll()
        // Running: the face is out of the frames.
        let sawRunning = false
        for (let i = 0; i < 600 && getRecordState().exportRun?.phase !== "done"; i++) {
            if (getRecordState().exportRun?.phase === "running") {
                if (!sawRunning) {
                    flushAll()
                    expect(magerie.findElementByTestId("replay-export-button")).toBeFalsy()
                    expect(magerie.findElementByTestId("replay-export-card")).toBeFalsy()
                }
                sawRunning = true
            }
            advanceFrames(1)
            await wallSleep(4)
        }
        expect(sawRunning).toBe(true)
        const run = getRecordState().exportRun
        if (run?.phase !== "done") throw new Error(`the export did not finish: ${JSON.stringify(run)}`)
        expect(run.endedBy).toBe("end")
        expect(run.path).toBe(fs().join(takes, "Board take 1.mp4"))
        flushAll()
        expectElement("replay-export-done").toBeVisible()
        expectElement("replay-export-done").toBeInsideOf("window")
        expect(getText("replay-export-done-text")).toBe("Exported Board take 1.mp4.")
        expectElement("replay-export-done-text").toMeetWCAG("AA")
        expectElement("replay-export-show").toBeVisible()
        expectElement("replay-export-show").toBeInsideOf("replay-export-done")
        expect(auditLayout("replay-export-done").filter((i) => i.severity === "error")).toEqual([])
        // The face is back.
        expectElement("replay-export-button").toBeVisible()
    })
})
