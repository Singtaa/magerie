// Record Mode: live-pointer catch-up's decisions travel in the take. Record
// installs the sink that writes each one as a ui row, and a replay played
// from the take's start installs the source that plays them back
// (determinism-live-pointer.test.tsx proves the catch-up side with the sink
// and source called directly).

import { describeIf, test, expect, afterEach, beforeEach, diffPixels } from "./framework"
import { livePointerCatchup } from "../src/node-graph/hooks"
import { setBoardClock } from "../src/determinism"
import { isGPUAvailable } from "../src/pipeline"
import { setRecordHost, startTake, stopTake, openReplayWindow, playReplay, closeReplayWindow } from "../src/record"
import { _setTakesFolderForTests, setRecordState } from "../src/record/testing"
import { mountPainter, pacedStroke } from "./live-pointer-take"
import type { LivePointer } from "./live-pointer-take"

const rec = () => magerie.record!
const fs = () => magerie.fs
let dir = ""
let seq = 0

/** Both runs on one frame clock: 16 ms of it a frame (the take's own clock
 *  is determinism-clock's to prove). */
let clockMs = 0
function frame(ms = 16): void {
    clockMs += ms
    magerie.forceRender()
}

describeIf(isGPUAvailable(), "Record Mode: live-pointer decisions travel in the take", () => {
    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-live-pointer"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
        const board = fs().join(dir, "Intro.mage")
        const store = magerie.blobstore!.create(board)!
        store.writeManifest(JSON.stringify({ name: "Board" }))
        store.close()
        _setTakesFolderForTests(fs().join(dir, "takes"))
        setRecordHost({
            getBoard: () => ({ filePath: board, name: "Intro", dirty: false }),
            bakeBoard: () => null,
            getUiState: () => ({ view: { x: 0, y: 0, scale: 1 }, selection: [], tool: "pointer", subgraphPath: [] }),
            setView: () => {},
            getBoardState: () => ({ nodes: [], wireIds: [] }),
            snapNode: () => {},
            addNode: () => {},
            removeNode: () => {},
            restartBoard: async () => false,
        })
        setRecordState({ lastTake: null, error: null })
    })
    afterEach(() => {
        closeReplayWindow({ discard: true })
        stopTake("call")
        rec()._finishEndingForTests!()
        setRecordHost(null)
        _setTakesFolderForTests(null)
        setRecordState({ lastTake: null, error: null })
        setBoardClock(null)
        livePointerCatchup.setPointerSource(null)
    })

    test("a take records a paced stroke's drops, synthesized samples and forced lift, and its replay paints the take's pixels", async () => {
        // Recording, with the physical pointer.
        let cursor: LivePointer = null
        livePointerCatchup.setPointerSource(() => cursor)
        expect(startTake("call")).toBe(true)
        setBoardClock(() => clockMs)
        clockMs = 0
        const live = mountPainter("live-take-recorded")
        await pacedStroke(live, (at) => { cursor = at }, frame)
        const recorded = live.pixels()
        stopTake("call")
        const take = rec()._finishEndingForTests!()!
        const ui = rec().rows(take.path, "ui")
        const decisions = (ui.ok ? ui.rows : []).filter((u) => u.k === "livePointer").map((u) => u.d as Record<string, unknown>)
        // Liveness: the take holds each kind of decision.
        expect(decisions.filter((d) => "drop" in d).length).toBeGreaterThan(0)
        expect(decisions.filter((d) => "synth" in d).length).toBeGreaterThan(0)
        expect(decisions.filter((d) => "lift" in d).length).toBe(1)

        // Replay: injected samples, the physical pointer somewhere else.
        livePointerCatchup.setPointerSource(() => ({ x: 900, y: 900, buttons: 0 }))
        expect(openReplayWindow(take.path, fs().join(dir, "replays")).ok).toBe(true)
        expect(playReplay({ rate: 0 })).toBe(true)
        setBoardClock(() => clockMs)
        clockMs = 0
        const replay = mountPainter("live-take-replayed")
        await pacedStroke(replay, null, frame)

        expect(diffPixels(recorded, replay.pixels()).count).toBe(0)
    })
})
