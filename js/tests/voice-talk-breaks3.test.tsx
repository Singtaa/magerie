// The third round of ways a continuous talk could mislead an agent (docs/
// design/voice-notes.md section 10.2h): what happens to a note as its window
// goes from one board to another. As voice-talk-breaks.test.tsx: no mic.

import React, { useState } from "react"
import {
    setVoiceHost, startVoiceNote, stopVoiceNote, getVoiceState, closeVoicePanel, openVoicePanel, resetVoiceDelivery, readVoiceNote,
    readVoiceNotes, noVoiceNotes, voiceNoteTrack, voiceBoardSaved, voiceBoardChanged, sendLeftVoiceNote, waitForVoicePoke,
} from "../src/voice"
import { _dropVoiceNotesForTests, _forgetVoiceNotesForTests } from "../src/voice/testing"
import { VoiceNotesBridge } from "../src/app/testing"
import { describeIf, test, expect, beforeEach, afterEach, stubNative, mountTestHarness, releaseTestHarness, advanceFrames } from "./framework"
import { voiceEngine } from "./test-helpers/voiceEngine"

const DAY = 24 * 3600 * 1000

interface TestBoard { name: string; file: string; doc: string; draft?: boolean }

let board: TestBoard = { name: "", file: "", doc: "0" }
let wall = 0
/** The note folders the open window gave native, to go when it closes. */
let owned: string[] = []
/** The runs that are over, as after a crash. */
let runsOver = false

const nodes = [{ id: "pair-1", type: "image", label: "Well, left", x: 0, y: 0, params: {} }]

/** The open window closes, or Magerie quits: native ends its script. */
function closeWindow(): void {
    for (const dir of owned) magerie.voice._windowCloseProbeForTests(dir)
    owned = []
}

/** Every file of every note on disk, by its path under the notes' folder. */
function onDisk(dir = notesRoot(), under = ""): string[] {
    const listed = magerie.fs.readDir(dir, { includeHidden: true })
    if (!listed.ok) return []
    return listed.value.flatMap((e) => e.isDirectory ? onDisk(magerie.fs.join(dir, e.name), `${under}${e.name}/`) : [`${under}${e.name}`])
}

/** A new window on a board: nothing in memory, the disk as it was. */
function openWindow(name: string, file: string): void {
    setVoiceHost(null)
    resetVoiceDelivery()
    _forgetVoiceNotesForTests()
    board = { name, file, doc: "0" }
    setVoiceHost({
        getBoard: () => ({ ...board, target: "4120/w1", windowId: "w1", level: "", levelName: "" }),
        getViewport: () => null,
        getSelection: () => [],
        getTool: () => "laser",
        getGraph: () => ({ nodes, connections: [] }),
        getParams: () => ({}),
        subscribeEdits: () => () => {},
    })
}

let goTo: (steps: "open" | "new", name: string, file: string) => void = () => {}

/** The App's document state and the real bridge. `goTo` sets the state in
 *  the order the App does, each on its own render as outside an input event:
 *  open: useDocumentOpen's applyNewlyOpenedHandle, whose handle comes before
 *  applyOpenedDocument's batch; new: useDocumentNew. */
function BridgeBoard({ name, file, draft }: { name: string; file: string | null; draft: string }) {
    const [filePath, setFilePath] = useState(file)
    const [handle, setHandle] = useState<{ documentPath: string } | null>({ documentPath: file ?? draft })
    const [documentName, setDocumentName] = useState(name)
    const [switchKey, setSwitchKey] = useState(0)
    goTo = (steps, toName, toFile) => {
        setHandle(null)
        setHandle({ documentPath: toFile })
        if (steps === "open") {
            // One batch in the App; the key first here, so only the handle comes before it.
            setSwitchKey((k) => k + 1)
            setDocumentName(toName)
            setFilePath(toFile)
        } else {
            setDocumentName(toName)
            setFilePath(null)
            setSwitchKey((k) => k + 1)
        }
    }
    const refs = {
        documentNameRef: { current: documentName }, filePathRef: { current: filePath }, docHandleRef: { current: handle },
        subgraphPathRef: { current: [] }, graphBridgeRef: { current: null }, graphRef: { current: { nodes, connections: [] } },
        historyLogRef: { current: null },
        playbackStore: { videoPlaybackAt: () => null, videoSessionsNow: () => [], videoSessionClips: () => [], subscribeVideoActions: () => () => {} },
    } as unknown as React.ComponentProps<typeof VoiceNotesBridge>["boardRefs"]
    return <VoiceNotesBridge boardRefs={refs} activeTool={"pointer" as never} pickTool={() => {}} documentSwitchKey={switchKey} />
}

function engine() {
    const base = Date.now()
    wall = 0
    stubNative(Date, "now", () => base + wall)
    owned = []
    runsOver = false
    stubNative(magerie.voice, "dropAtClose", (dir) => { owned.push(dir) })
    stubNative(magerie.voice, "runAlive", () => !runsOver)
    return voiceEngine((ms) => { wall += ms })
}

function startTalk(): void {
    openVoicePanel()
    expect(startVoiceNote()).toBe(true)
}

function boardFile(name: string): string {
    const path = magerie.fs.join(magerie.fs.tempDir, `voice-breaks3-${name}.mage`)
    magerie.fs.writeFile(path, "x")
    return path
}

const notesRoot = () => magerie.fs.join(magerie.fs.appDataDir, "voice-notes")

/** The notes waiting in the panel of a new window on this board. */
function leftOn(name: string, file: string): string[] {
    openWindow(name, file)
    openVoicePanel()
    const words = getVoiceState().left.map((l) => l.words)
    closeVoicePanel()
    return words
}

describeIf(typeof magerie.voice !== "undefined", "a talk, from one board to another", () => {
    beforeEach(() => {
        resetVoiceDelivery()
        magerie.fs.deleteRecursive(notesRoot())
    })
    afterEach(() => {
        closeVoicePanel()
        releaseTestHarness()
        setVoiceHost(null)
        resetVoiceDelivery()
        _dropVoiceNotesForTests()
        magerie.fs.deleteRecursive(notesRoot())
    })

    test("an unread note of a never-saved board does not move to the board opened after it", () => {
        const mic = engine()
        const poster = boardFile("poster")
        mountTestHarness(<BridgeBoard name="Board 1" file={null} draft={boardFile("draft")} />)
        startTalk()
        mic.say("delete the left one", 2000)
        stopVoiceNote()
        goTo("open", "Poster", poster)
        advanceFrames(2)
        // An agent that reads it now is told the window shows another board.
        const text = readVoiceNote(1)!
        expect(text).toContain('This note is about the board "Board 1"')
    })

    test("an unread note of a never-saved board is not listed on the board opened after it", () => {
        const mic = engine()
        const poster = boardFile("poster")
        mountTestHarness(<BridgeBoard name="Board 1" file={null} draft={boardFile("draft")} />)
        startTalk()
        mic.say("delete the left one", 2000)
        stopVoiceNote()
        goTo("open", "Poster", poster)
        advanceFrames(2)
        releaseTestHarness()
        expect(leftOn("Poster", poster)).toEqual([])
    })

    test("a saved board keeps its unread notes when New replaces it", () => {
        const mic = engine()
        const pairs = boardFile("pairs")
        mountTestHarness(<BridgeBoard name="Pairs" file={pairs} draft="" />)
        startTalk()
        mic.say("delete the left one", 2000)
        stopVoiceNote()
        goTo("new", "Board 2", boardFile("draft-2"))
        advanceFrames(2)
        releaseTestHarness()
        expect(leftOn("Pairs", pairs)).toEqual(["delete the left one"])
    })

    test("words said on one board are a note about it, though another opens before the next", () => {
        const mic = engine()
        openWindow("Pairs", boardFile("pairs"))
        startTalk()
        mic.say("delete the left one", 500)
        board = { name: "Poster", file: boardFile("poster"), doc: "1" }
        mic.say("and make this one bigger", 2500)
        stopVoiceNote()
        const first = [1, 2].map((n) => readVoiceNote(n) ?? "").find((text) => text.includes("delete the left one"))!
        expect(first).toContain('board "Pairs"')
    })

    test("a board on a drive that is away for a week has its unread notes when it is back", () => {
        const mic = engine()
        const pairs = boardFile("pairs")
        openWindow("Pairs", pairs)
        startTalk()
        mic.say("delete the left one", 2000)
        closeVoicePanel()
        magerie.fs.deleteRecursive(pairs)
        wall += 8 * DAY
        openWindow("Poster", boardFile("poster"))
        startTalk()
        mic.say("bigger letters", 2000)
        closeVoicePanel()
        expect(leftOn("Pairs", boardFile("pairs"))).toEqual(["delete the left one"])
    })

    test("a window open for over a week keeps the pictures and the track of the note it made a minute ago", () => {
        const mic = engine()
        openWindow("Pairs", boardFile("pairs"))
        startTalk()
        mic.say("the first day", 2000)
        wall += 8 * DAY
        mic.say("a minute ago", 2000)
        for (const n of [1, 2]) expect(readVoiceNote(n)).toBeTruthy()
        closeVoicePanel()
        const listed = magerie.fs.readDir(notesRoot(), { includeHidden: false })
        // A window starts a new folder each day.
        const track = (listed.ok ? listed.value : []).map((e) => magerie.fs.join(magerie.fs.join(magerie.fs.join(notesRoot(), e.name), "note-2"), "track.json"))
            .find((path) => magerie.fs.exists(path)) ?? ""
        expect(track).toContain("note-2")
        // A second window makes its first note.
        openWindow("Poster", boardFile("poster"))
        startTalk()
        mic.say("bigger letters", 2000)
        expect(magerie.fs.exists(track)).toBe(true)
    })

    // In the normal case a note leaves nothing saved on disk.
    test("a window that closes, or a quit, leaves no note an agent has read, and keeps one it has not", () => {
        const mic = engine()
        const pairs = boardFile("pairs")
        openWindow("Pairs", pairs)
        startTalk()
        mic.say("delete the left one", 2000)
        mic.say("keep the right one", 2000)
        stopVoiceNote()
        expect(readVoiceNote(1)).toContain("delete the left one")
        // Open, it all stays: the agent asks the track.
        expect(onDisk().filter((f) => f.endsWith("track.json"))).toHaveLength(2)
        expect(voiceNoteTrack(1)).not.toBe(null)
        closeWindow()
        expect(onDisk().every((f) => f.includes("/note-2/"))).toBe(true)
        expect(onDisk().some((f) => f.endsWith("/note-2/note.json"))).toBe(true)
        // Sent from the board open again, read, and that window closes too.
        openWindow("Pairs", pairs)
        openVoicePanel()
        const [left] = getVoiceState().left
        expect(left.words).toBe("keep the right one")
        sendLeftVoiceNote(left.dir)
        expect(readVoiceNote(1)).toContain("keep the right one")
        expect(onDisk().some((f) => f.endsWith("track.json"))).toBe(true)
        closeWindow()
        const listed = magerie.fs.readDir(notesRoot(), { includeHidden: true })
        expect(listed.ok && listed.value.map((e) => e.name)).toEqual([])
    })

    test("another board in the window: the read notes go and an agent that asks is told; the unread one stays until read", () => {
        const mic = engine()
        const pairs = boardFile("pairs")
        mountTestHarness(<BridgeBoard name="Pairs" file={pairs} draft="" />)
        startTalk()
        mic.say("delete the left one", 2000)
        mic.say("keep the right one", 2000)
        stopVoiceNote()
        readVoiceNote(1)
        goTo("open", "Poster", boardFile("poster"))
        advanceFrames(2)
        expect(readVoiceNote(1)).toBe(null)
        expect(noVoiceNotes([1])).toBe('voice note 1 went when the board "Pairs" closed, track and pictures too. Work from what you read, or ask the person.')
        expect(noVoiceNotes([9])).toBe("no voice note 9 in this window. A note lasts while its board is open.")
        expect(onDisk().every((f) => f.includes("/note-2/"))).toBe(true)
        // Read now, its track can be asked; it goes with the next board closed.
        expect(readVoiceNotes([1, 2])).toContain('Voice note 1 went when the board "Pairs" closed')
        expect(voiceNoteTrack(2)).not.toBe(null)
        goTo("open", "Third", boardFile("third"))
        advanceFrames(2)
        expect(onDisk()).toEqual([])
    })

    test("a note offered because no agent came, and read since, is not offered once its board closed", () => {
        const mic = engine()
        mountTestHarness(<BridgeBoard name="Pairs" file={boardFile("pairs")} draft="" />)
        startTalk()
        mic.say("delete the left one", 2000)
        mic.say("keep the right one", 2000)
        mic.quiet(61000)
        void waitForVoicePoke("a1", "Ann", 1000)
        const offered = () => getVoiceState().left.map((l) => l.words)
        expect(offered()).toEqual(["delete the left one", "keep the right one"])
        expect(readVoiceNote(1)).toContain("delete the left one")
        goTo("open", "Poster", boardFile("poster"))
        advanceFrames(2)
        expect(readVoiceNote(1)).toBe(null)
        expect(offered()).toEqual(["keep the right one"])
    })

    test("a save under a new name closes no board: its read notes stay", () => {
        const mic = engine()
        const pairs = boardFile("pairs")
        openWindow("Pairs", pairs)
        startTalk()
        mic.say("delete the left one", 2000)
        stopVoiceNote()
        readVoiceNote(1)
        board = { ...board, name: "Pairs 2", file: boardFile("pairs-2") }
        voiceBoardSaved(pairs, board.file)
        voiceBoardChanged()
        expect(readVoiceNote(1)).toContain("delete the left one")
        expect(voiceNoteTrack(1)).not.toBe(null)
    })

    test("after a crash the next start clears the read notes, and one whose board cannot come back; an open Magerie's stay", () => {
        const mic = engine()
        const pairs = boardFile("pairs")
        openWindow("Pairs", pairs)
        startTalk()
        mic.say("delete the left one", 2000)
        mic.say("keep the right one", 2000)
        stopVoiceNote()
        readVoiceNote(1)
        const before = onDisk()
        openWindow("Poster", boardFile("poster"))
        expect(onDisk()).toEqual(before)
        runsOver = true
        openWindow("Poster", boardFile("poster"))
        expect(onDisk().length).toBeGreaterThan(0)
        expect(onDisk().every((f) => f.includes("/note-2/"))).toBe(true)
        expect(leftOn("Pairs", pairs)).toEqual(["keep the right one"])
        // The unread note of a draft that is gone.
        board = { ...board, draft: true, file: boardFile("draft") }
        startTalk()
        mic.say("bigger letters", 2000)
        stopVoiceNote()
        magerie.fs.deleteRecursive(board.file)
        openWindow("Poster", boardFile("poster"))
        expect(onDisk().every((f) => f.includes("/note-2/"))).toBe(true)
    })

    test("after a crash an unread note stays when its folder cannot be listed, or its note.json cannot be read", () => {
        const mic = engine()
        const pairs = boardFile("pairs")
        openWindow("Pairs", pairs)
        startTalk()
        mic.say("keep the right one", 2000)
        stopVoiceNote()
        const before = onDisk()
        const noteFile = before.find((f) => f.endsWith("/note.json"))!
        const run = magerie.fs.join(notesRoot(), noteFile.split("/")[0])
        runsOver = true
        const readDir = magerie.fs.readDir
        let refused = 0
        const restore = stubNative(magerie.fs, "readDir", (path, options) => {
            if (path !== run) return readDir(path, options)
            refused++
            return { ok: false, error: { code: "EACCES", message: "refused", path } } as never
        })
        openWindow("Poster", boardFile("poster"))
        restore()
        expect(refused).toBeGreaterThan(0)
        expect(onDisk()).toEqual(before)
        magerie.fs.writeFile(magerie.fs.join(notesRoot(), noteFile), "{ cut sho")
        openWindow("Poster", boardFile("poster"))
        expect(onDisk()).toEqual(before)
    })

    test("a folder that names no window, an older Magerie's, stays a week", () => {
        engine()
        const old = magerie.fs.join(notesRoot(), `${new Date(Date.now()).toISOString().replace(/[:.]/g, "-")}-abcd`)
        magerie.fs.mkdir(magerie.fs.join(old, "note-1"), true)
        magerie.fs.writeFile(magerie.fs.join(magerie.fs.join(old, "note-1"), "track.json"), "{}")
        runsOver = true
        openWindow("Pairs", boardFile("pairs"))
        expect(onDisk()).toHaveLength(1)
        wall += 8 * DAY
        openWindow("Pairs", boardFile("pairs"))
        expect(onDisk()).toEqual([])
    })
})
