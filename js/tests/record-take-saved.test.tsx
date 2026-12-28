// Where a take is saved (docs/design/record-mode.md section 9, "The recording
// flow"): beside its board; a never-saved board's in Magerie Takes in the
// person's Movies folder. And a take joins File > Open Recent.
import { describe, test, expect, beforeEach, afterEach, flushAll, advanceFrames, appDataTouchCount, takeAppDataTouches } from "./framework"
import { mountProductionApp } from "./test-helpers"
import { setRecordHost, startTake, stopTake, getRecordState, savedTakesFolder } from "../src/record"
import type { RecordHost } from "../src/record"
import { _setTakesFolderForTests, _setSavedTakesFolderForTests, setRecordState } from "../src/record/testing"

const fs = () => magerie.fs
const rec = () => magerie.record!

let dir = ""
let seq = 0
let board = ""
let recents: { added: string[]; removed: string[] } = { added: [], removed: [] }

function makeBoard(path: string): void {
    const store = magerie.blobstore!.create(path)
    if (!store) throw new Error(`could not create ${path}`)
    store.writeManifest(JSON.stringify({ name: "Board" }))
    store.close()
}

function host(getBoard: RecordHost["getBoard"]): RecordHost {
    return {
        getBoard,
        bakeBoard: (path) => {
            makeBoard(path)
            return { poll: () => ({ ok: true }) }
        },
        getUiState: () => ({ view: null, selection: [], tool: "pointer", subgraphPath: [] }),
        setView: () => {},
        getBoardState: () => ({ nodes: [], wireIds: [] }),
        snapNode: () => {},
        addNode: () => {},
        removeNode: () => {},
        restartBoard: async () => false,
        addRecent: (p) => { recents.added.push(p) },
        removeRecent: (p) => { recents.removed.push(p) },
    }
}

/** Record, a frame, Stop, and the writer done: the take's path. */
async function takeOne(): Promise<string> {
    expect(startTake("call")).toBe(true)
    advanceFrames(1)
    stopTake("call")
    rec()._finishEndingForTests!()
    await flushAll()
    return getRecordState().lastTake!.path
}

describe("Record Mode: where a take is saved", () => {
    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-take-card"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
        recents = { added: [], removed: [] }
        _setTakesFolderForTests(fs().join(dir, "support"))
    })
    afterEach(() => {
        stopTake("call")
        rec()._finishEndingForTests!()
        setRecordHost(null)
        _setTakesFolderForTests(null)
        _setSavedTakesFolderForTests(null)
        setRecordState({ lastTake: null, error: null })
    })

    test("a never-saved board's takes go to Magerie Takes in the Movies folder, named after the board, and join Open Recent", async () => {
        // The folder itself: the person's Movies (Videos) folder's Magerie Takes.
        expect(savedTakesFolder()).toBe(fs().join(magerie.shell.videosFolder(), "Magerie Takes"))
        expect(fs().exists(savedTakesFolder())).toBe(true)

        const saved = fs().join(dir, "Magerie Takes")
        _setSavedTakesFolderForTests(saved)
        setRecordHost(host(() => ({ filePath: "", name: "Untitled", dirty: true })))
        const first = await takeOne()
        expect(first).toBe(fs().join(saved, "Untitled take 1.mgr"))
        expect(rec().isTake(first)).toBe(true)
        expect(await takeOne()).toBe(fs().join(saved, "Untitled take 2.mgr"))
        // Nothing of either is left in the support folder.
        const support = fs().readDir(fs().join(dir, "support"))
        expect(support.ok ? support.value.map((e) => e.name).filter((n) => n.endsWith(".mgr")) : []).toEqual([])
        expect(recents.added).toEqual([first, fs().join(saved, "Untitled take 2.mgr")])
    })

    test("a saved board's take is still saved beside it", async () => {
        board = fs().join(dir, "Intro.mage")
        makeBoard(board)
        _setSavedTakesFolderForTests(fs().join(dir, "Magerie Takes"))
        setRecordHost(host(() => ({ filePath: board, name: "Intro", dirty: false })))
        expect(await takeOne()).toBe(fs().join(dir, "Intro take 1.mgr"))
    })
})

// #1403: the App recovers cut-short takes from its takes folder at mount; a
// test's App reads this process's, never the person's. Here and not in
// dev-app-data: an App mount keeps App's save handler registered for the rest
// of the run, so it must come after document-save-request in index.tsx.
describe("the App's take recovery reads this process's takes (#1403)", () => {
    test("mounting the App reaches none of the person's data", () => {
        const mark = appDataTouchCount()
        mountProductionApp()
        flushAll()
        // Liveness: the App is up, so its record bridge ran its recovery.
        expect(magerie.findElementByTestId("node-graph") !== null).toBe(true)
        expect(takeAppDataTouches(mark) ?? "none").toBe("none")
    })
})
