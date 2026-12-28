// Record Mode: the brush a take was recorded with. The tool in hand, the
// colour and each paint tool's brush live in the app, not the board, so a
// take keeps them in its meta at Record and every play from 0 puts them back:
// a second play in the same window, after the first picked another brush,
// paints with the take's again. A take from before they were kept plays with
// the brush picked now and its face says so.
import React from "react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, getText } from "./framework"
import { setRecordHost, startTake, stopTake, getRecordState, openReplayWindow, playReplay, replayNotes } from "../src/record"
import type { RecordHost, RecordPaintState, RecordPaintDoor } from "../src/record"
import { _setTakesFolderForTests, _setSavedTakesFolderForTests, _resetReplayForTests, setRecordState } from "../src/record/testing"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"

const fs = () => magerie.fs
const rec = () => magerie.record!

const NOT_RECORDED = "The brush wasn't recorded. It plays with the one picked now."

let dir = ""
let seq = 0

function makeBoard(path: string): void {
    const store = magerie.blobstore!.create(path)
    if (!store) throw new Error(`could not create ${path}`)
    store.writeManifest(JSON.stringify({ name: "Board" }))
    store.close()
}

const AT_RECORD: RecordPaintState = {
    tool: "brush",
    color: "#336699", // eslint-disable-line magerie/no-raw-hex-colors -- the take's colour, read back
    tools: { brush: { presetId: "pencil", settings: { size: 12, opacity: 0.5 } }, eraser: { presetId: "soft", settings: { size: 30 } } },
}

/** A board host whose paint state is `paint` (left out: a host from before
 *  the brush was kept); every setPaintState lands in `restored`. */
function host(paint: (() => RecordPaintState) | null, restored: RecordPaintState[]): RecordHost {
    return {
        getBoard: () => ({ filePath: "", name: "Board", dirty: true }),
        bakeBoard: (path) => {
            makeBoard(path)
            return { poll: () => ({ ok: true }) }
        },
        getUiState: () => ({ view: null, selection: [], tool: "brush", subgraphPath: [] }),
        setView: () => {},
        getBoardState: () => ({ nodes: [], wireIds: [] }),
        snapNode: () => {},
        addNode: () => {},
        removeNode: () => {},
        restartBoard: async () => true,
        ...(paint ? { getPaintState: paint } : {}),
        setPaintState: (s) => { restored.push(s) },
    }
}

async function takeOne(): Promise<string> {
    expect(startTake("call")).toBe(true)
    advanceFrames(1)
    stopTake("call")
    rec()._finishEndingForTests!()
    await flushAll()
    return getRecordState().lastTake!.path
}

describe("Record Mode: a take plays with the brush it was recorded with", () => {
    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-paint-state"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
        _setTakesFolderForTests(fs().join(dir, "support"))
        _setSavedTakesFolderForTests(fs().join(dir, "Magerie Takes"))
    })
    afterEach(() => {
        stopTake("call")
        rec()._finishEndingForTests!()
        _resetReplayForTests()
        setRecordHost(null)
        _setTakesFolderForTests(null)
        _setSavedTakesFolderForTests(null)
        setRecordState({ lastTake: null, error: null })
    })

    test("the take keeps the tool, colour and brushes at Record, and every play from 0 puts them back", async () => {
        const restored: RecordPaintState[] = []
        let now = AT_RECORD
        setRecordHost(host(() => now, restored))
        const take = await takeOne()
        // A brush picked after Record is not the take's.
        now = { ...AT_RECORD, tools: { ...AT_RECORD.tools, brush: { presetId: "blender", settings: { size: 80 } } } }

        const opened = openReplayWindow(take, fs().join(dir, "replays"))
        if (!opened.ok) throw new Error(opened.error)
        expect(JSON.parse(opened.replay.meta.paint)).toEqual(AT_RECORD)
        expect(replayNotes()).not.toContain(NOT_RECORDED)

        expect(playReplay({ rate: 0 })).toBe(true)
        expect(restored).toEqual([AT_RECORD])
        rec().pause()
        // The second play from the start, after the first picked Blender.
        expect(playReplay({ fromMs: 0, rate: 0 })).toBe(true)
        expect(restored).toEqual([AT_RECORD, AT_RECORD])
        rec().pause()
        // A play from later goes on with the brush the take has there.
        expect(playReplay({ fromMs: 1, rate: 0 })).toBe(true)
        expect(restored.length).toBe(2)
    })

    test("a take from before the brush was kept plays with the brush picked now, and says so", async () => {
        const restored: RecordPaintState[] = []
        setRecordHost(host(null, restored))
        const take = await takeOne()

        const opened = openReplayWindow(take, fs().join(dir, "replays"))
        if (!opened.ok) throw new Error(opened.error)
        expect("paint" in opened.replay.meta).toBe(false)
        expect(replayNotes()).toContain(NOT_RECORDED)
        // Liveness: the play ran from 0, where a kept brush is put back.
        expect(playReplay({ rate: 0 })).toBe(true)
        expect(rec().playStatus()?.playing).toBe(true)
        expect(restored).toEqual([])
    })
})

describe("Record Mode: the board's paint door", () => {
    beforeEach(releaseBoard)
    afterEach(releaseBoard)

    test("the board hands out its tool, colour and each tool's brush, and takes them back", async () => {
        const door: React.MutableRefObject<RecordPaintDoor | null> = { current: null }
        const tools: string[] = []
        const colors: string[] = []
        mountTestHarness(<GraphContentAreaBoard graph={{ nodes: [], connections: [] }} activeTool="brush" paintDoorRef={door} onActivateTool={(t) => tools.push(t)} onColorChange={(c) => colors.push(c)} />)
        advanceFrames(2)
        await flushAll()
        if (!door.current) throw new Error("the board set no paint door")
        const was = door.current.get()
        expect(was.tool).toBe("brush")
        expect(was.color).toBe("#ff0000") // eslint-disable-line magerie/no-raw-hex-colors -- the harness's colour
        expect(Object.keys(was.tools).sort()).toEqual(["brush", "clone", "eraser", "heal", "smudge", "spot"])

        const settings = { ...was.tools.brush.settings, size: 33 }
        door.current.set({ tool: "eraser", color: "#00ff00", tools: { brush: { presetId: "take-brush", settings } } }) // eslint-disable-line magerie/no-raw-hex-colors -- the take's colour
        await flushAll()
        expect(tools).toEqual(["eraser"])
        expect(colors).toEqual(["#00ff00"]) // eslint-disable-line magerie/no-raw-hex-colors -- the take's colour
        const now = door.current.get()
        expect(now.tools.brush.presetId).toBe("take-brush")
        expect(now.tools.brush.settings.size).toBe(33)
        // A tool the take does not name keeps its own.
        expect(now.tools.eraser).toEqual(was.tools.eraser)
        // The brush picker shows the take's brush.
        expect(getText("debug-active-preset")).toBe("take-brush")
    })
})
