// Record Mode export: the keys pressed, in the video's frames
// (record/exportKeys.ts, ExportKeys.tsx). A row of key chips from the take's
// own key rows at the player's take time, while an export with "Keys
// pressed" on plays the take.

import React from "react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, wallSleep, repoPath, getText, expectElement, auditLayout } from "./framework"
import { View } from "magerie-react"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import { openReplayWindow, RecorderPanel, exportReplay, exportSettings } from "../src/record"
import { _resetReplayForTests, setRecordState, keyChipsAt, keyLabel, KEY_SHOW_MS } from "../src/record/testing"
import type { TakeKey } from "../src/record/testing"
import { ThemeProvider } from "../src/theme"
import { setBoardClock, endTake } from "../src/determinism"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"

const fs = () => magerie.fs
const rec = () => magerie.record!
const isMac = magerie.platform === "macos"
const SHIFT = 1, CTRL = 2, META = 8
// The take's Cmd as this platform plays it: the player swaps a Mac take's
// Cmd for Windows' Ctrl (TakePlayer.cpp SwapCommand), so its chips read Ctrl.
const COMMAND = isMac ? META : CTRL

describe("Record Mode export: key chips", () => {
    test("a chord reads as the app's shortcuts show it; a modifier alone shows nothing", () => {
        expect(keyLabel("]", 0)).toBe("]")
        expect(keyLabel(" ", 0)).toBe("Space")
        expect(keyLabel("ArrowLeft", 0)).toBe("←")
        expect(keyLabel("Escape", 0)).toBe("Esc")
        expect(keyLabel("b", 0)).toBe("B")
        expect(keyLabel("z", META)).toBe(isMac ? "⌘Z" : "Z")
        expect(keyLabel("z", META | SHIFT)).toBe(isMac ? "⇧⌘Z" : "Shift+Z")
        expect(keyLabel("Shift", SHIFT)).toBe(null)
        expect(keyLabel("Meta", META)).toBe(null)
    })

    test("a chip shows from its press for 1.5 s of take time and fades over its last 0.3 s; a key pressed again counts up", () => {
        const keys: TakeKey[] = [[100, "]", "BracketRight", 0], [300, "]", "BracketRight", 0], [500, "b", "KeyB", 0]]
        const at = (ms: number) => keyChipsAt(keys, ms).map((c) => `${c.label}${c.count > 1 ? ` x${c.count}` : ""} ${c.opacity.toFixed(2)}`)
        expect(at(50)).toEqual([])
        expect(at(100)).toEqual(["] 1.00"])
        expect(at(320)).toEqual(["] x2 1.00"])
        expect(at(600)).toEqual(["] x2 1.00", "B 1.00"])
        // 1.5 s after the second ], its chip is gone; B is 0.1 s from its end.
        expect(at(300 + KEY_SHOW_MS)).toEqual(["B 0.67"])
        expect(at(500 + KEY_SHOW_MS)).toEqual([])
    })

    test("the newest five show; a press long gone does not count up a new one", () => {
        const keys: TakeKey[] = "abcdefg".split("").map((k, i) => [i * 10, k, `Key${k.toUpperCase()}`, 0] as TakeKey)
        expect(keyChipsAt(keys, 70).map((c) => c.label)).toEqual(["C", "D", "E", "F", "G"])
        const again: TakeKey[] = [[0, "x", "KeyX", 0], [KEY_SHOW_MS + 10, "x", "KeyX", 0]]
        expect(keyChipsAt(again, KEY_SHOW_MS + 20).map((c) => c.count)).toEqual([1])
    })
})

describe("Record Mode export: the keys pressed are in the frames, on the take's clock", () => {
    let dir = ""
    let seq = 0

    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-export-keys"), `case-${Date.now()}-${++seq}`)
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
        setRecordState({ lastTake: null, error: null, exportRun: null })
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

    // Take times the player's gate holds the export at, a few frames each,
    // so each row between two presses shows whatever a frame takes: ⌘Z alone
    // (477 to 509 ms), then ⌘Z ×2 alone (509 to 538 ms, 29 ms of take time,
    // less than one slow frame).
    const HOLDS_MS = [490, 520]
    const HELD_FRAMES = 3
    // After a frame shows a new row, the next frame comes this late: a slow
    // frame, as a loaded run gives. Without the
    // holds it skips the ⌘Z ×2 row.
    const SLOW_FRAME_MS = 60

    /** The take (a move, Cmd+Z twice, Cmd+Shift+Z) exported with the face
     *  in the window; the chip rows its frames showed, in order, each once,
     *  and the row each hold showed. With no record host the export plays
     *  ungated, so the gate is this test's. */
    async function exportShowing(keys: boolean): Promise<{ rows: string[]; held: string[]; endedBy: string }> {
        const start = { nodes: [createGraphNode({ type: "noise", x: 200, y: 200, id: "n1" })], connections: [] } as unknown as Graph
        const undo = { current: null } as React.MutableRefObject<(() => void) | null>
        const redo = { current: null } as React.MutableRefObject<(() => void) | null>
        const opened = openReplayWindow(fixtureTake(), fs().join(dir, "replays"))
        expect(opened.ok ? "opened" : opened.error).toBe("opened")
        mountTestHarness(
            <ThemeProvider>
                <View style={{ width: 1280, height: 800 }}>
                    <GraphContentAreaBoard graph={start} activeTool="pointer" undoRef={undo} redoRef={redo} />
                    <RecorderPanel />
                </View>
            </ThemeProvider>,
        )
        flushAll()
        advanceFrames(3)
        const done = exportReplay({ ...exportSettings(), keys, folder: dir })
        let settled = false
        void done.finally(() => { settled = true })
        const rows: string[] = []
        const held: string[] = []
        let hold = -1
        let heldFrames = 0
        let checked = false
        for (let i = 0; i < 600 && !settled; i++) {
            advanceFrames(1)
            await wallSleep(4)
            const chips: string[] = []
            for (let k = 0; magerie.findElementByTestId(`replay-export-key-${k}-text`); k++) chips.push(getText(`replay-export-key-${k}-text`))
            const row = chips.join(" | ")
            const s = rec().playStatus()
            if (s?.playing && hold < 0 && held.length === 0) {
                // The play has begun (it lifts the gate): hold before the first press.
                expect(s.nowMs).toBeLessThan(HOLDS_MS[0])
                hold = 0
                rec().setGate(HOLDS_MS[0])
            } else if (hold >= 0 && s && s.nowMs >= HOLDS_MS[hold]) {
                // Held there: this frame and the next ones draw that take time.
                // The gate is this test's (a replay check would set its own).
                expect(s.gateMs).toBe(HOLDS_MS[hold])
                expect(s.nowMs).toBe(HOLDS_MS[hold])
                if (++heldFrames === HELD_FRAMES) {
                    held.push(row)
                    heldFrames = 0
                    hold = hold + 1 < HOLDS_MS.length ? hold + 1 : -1
                    rec().setGate(hold >= 0 ? HOLDS_MS[hold] : -1)
                }
            }
            if (rows[rows.length - 1] !== row) {
                rows.push(row)
                if (row !== "") await wallSleep(SLOW_FRAME_MS)
            }
            if (chips.length > 0 && !checked) {
                // The first frame with a chip: it shows, inside its row, readable.
                checked = true
                // Mounted by the face's frame poll: laid out first.
                flushAll()
                expectElement("replay-export-keys-overlay").toBeVisible()
                expectElement("replay-export-key-0").toBeVisible()
                expectElement("replay-export-key-0").toBeInsideOf("replay-export-keys-overlay")
                expectElement("replay-export-key-0-text").toMeetWCAG("AA")
                expect(auditLayout("replay-export-keys-overlay").filter((i) => i.severity === "error")).toEqual([])
            }
        }
        expect(settled).toBe(true)
        const result = await done
        if (!result.ok) throw new Error(result.error)
        return { rows, held, endedBy: result.endedBy }
    }

    test("each press of the take shows as it plays: Cmd+Z, again (x2), then Cmd+Shift+Z beside it; none before the first; a slow frame skips none", async () => {
        const undo = keyLabel("z", COMMAND)!, redo = keyLabel("z", COMMAND | SHIFT)!
        const { rows, held, endedBy } = await exportShowing(true)
        // Liveness: the export played the take to its end, past both holds.
        expect(endedBy).toBe("end")
        // The rows at the holds' take times, whatever the frames took.
        expect(held).toEqual([undo, `${undo} ×2`])
        // The take's presses are at 477, 509 and 538 ms; it ends at 1177, so
        // the last row shows until the face comes back.
        expect(rows).toEqual(["", undo, `${undo} ×2`, `${undo} ×2 | ${redo}`, ""])
    })

    test("with Keys pressed off, no chip shows", async () => {
        const { rows, held, endedBy } = await exportShowing(false)
        expect(endedBy).toBe("end")
        // Liveness: the export stood at both take times a chip would show at.
        expect(held).toEqual(["", ""])
        expect(rows).toEqual([""])
    })
})
