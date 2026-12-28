// The second round of ways a continuous talk could mislead an agent (docs/
// design/voice-notes.md section 10.2h): notes that outlive their window, and
// boards that look alike. As voice-talk-breaks.test.tsx: no window, no mic.

import {
    setVoiceHost, startVoiceNote, stopVoiceNote, closeVoicePanel, openVoicePanel, resetVoiceDelivery,
    readVoiceNote, waitForVoicePoke,
} from "../src/voice"
import { _dropVoiceNotesForTests, _forgetVoiceNotesForTests } from "../src/voice/testing"
import { describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { voiceEngine } from "./test-helpers/voiceEngine"

interface TestNode { id: string; type: string; label: string; x: number; y: number }

let board: { name: string; file: string; nodes: TestNode[]; scale: number } = { name: "", file: "", nodes: [], scale: 1 }
let wall = 0
let target = "4120/w1"

const node = (id: string, label: string): TestNode => ({ id, type: "image", label, x: 0, y: 0 })

/** A new window on a board: nothing in memory, the disk as it was. */
function openWindow(name: string, file: string, id = "4120/w1"): void {
    setVoiceHost(null)
    resetVoiceDelivery()
    _forgetVoiceNotesForTests()
    target = id
    board = { name, file, nodes: [node("pair-1", "Well, left"), node("pair-2", "Well, right")], scale: 1 }
    setVoiceHost({
        getBoard: () => ({ name: board.name, target, windowId: "w1", file: board.file, level: "", levelName: "" }),
        getViewport: () => null,
        getSelection: () => [],
        getTool: () => "laser",
        getGraph: () => ({ nodes: board.nodes, connections: [] }),
        getParams: () => Object.fromEntries(board.nodes.map((n) => [n.id, { scale: board.scale }])),
        subscribeEdits: () => () => {},
    })
}

const engine = () => voiceEngine((ms) => { wall += ms })

let calls = 0
async function listen(name: string): Promise<string | null> {
    let got: string | null = null
    void waitForVoicePoke(`sh-${++calls}`, name, 45_000, "site", "").then((line) => { got = line })
    for (let i = 0; i < 5; i++) await Promise.resolve()
    return got
}

function startTalk(): void {
    openVoicePanel()
    expect(startVoiceNote()).toBe(true)
}

/** A real file for a board, so its notes are looked for by it. */
function boardFile(name: string): string {
    const path = magerie.fs.join(magerie.fs.tempDir, `voice-breaks2-${name}.mage`)
    magerie.fs.writeFile(path, "x")
    return path
}

describeIf(typeof magerie.voice !== "undefined", "a talk, tried to break again", () => {
    beforeEach(() => {
        resetVoiceDelivery()
    })
    afterEach(() => {
        closeVoicePanel()
        setVoiceHost(null)
        resetVoiceDelivery()
        _dropVoiceNotesForTests()
        magerie.fs.deleteRecursive(magerie.fs.join(magerie.fs.appDataDir, "voice-notes"))
    })

    // After a board is opened again nothing sends by itself, however new:
    // unread notes wait in the panel, with Send and Delete.
    test("a note left on a board that was never saved starts no agent on the next board opened", async () => {
        const mic = engine()
        openWindow("Untitled", "")
        startTalk()
        mic.say("delete the left one", 2000)
        openWindow("Poster", boardFile("poster"), "5000/w1")
        expect(await listen("Builder")).toBe(null)
    })

    test("a note made before the board's first save starts no agent after it, on that board or another", async () => {
        const mic = engine()
        openWindow("Untitled", "")
        startTalk()
        mic.say("delete the left one", 2000)
        board = { ...board, name: "Pairs", file: boardFile("pairs") }
        mic.say("keep the right one", 2000)
        openWindow("Poster", boardFile("poster"), "5000/w1")
        expect(await listen("Builder")).toBe(null)
        openWindow("Pairs", boardFile("pairs"), "6000/w1")
        expect(await listen("Builder")).toBe(null)
    })

    test("a board opened again starts no agent with an old note, a second later or a month later", async () => {
        const mic = engine()
        openWindow("Pairs", boardFile("pairs"))
        startTalk()
        mic.say("delete the left one", 2000)
        openWindow("Pairs", boardFile("pairs"), "5000/w1")
        wall += 1000
        const soon = await listen("Builder")
        openWindow("Pairs", boardFile("pairs"), "6000/w1")
        wall += 30 * 24 * 3600 * 1000
        const late = await listen("Builder")
        expect([soon, late]).toEqual([null, null])
    })

    test("opening another version of the same board is not told as edits", () => {
        const mic = engine()
        openWindow("Pairs v1", boardFile("v1"))
        startTalk()
        mic.down()
        mic.speak("look at the well")
        board = { name: "Pairs v2", file: boardFile("v2"), nodes: [node("pair-1", "Well, left")], scale: 3 }
        mic.speak("now this version")
        mic.up()
        stopVoiceNote()
        const text = readVoiceNote(1)!
        expect(text).not.toContain("removed `pair-2`")
        expect(text).not.toContain("scale 1 to 3")
    })
})
