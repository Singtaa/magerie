// The fourth round of ways a continuous talk could mislead an agent (docs/
// design/voice-notes.md section 10.2h): words, marks and a single note when
// another board opens in the middle. As voice-talk-breaks.test.tsx: no mic.

import {
    setVoiceHost, startVoiceNote, getVoiceState, closeVoicePanel, openVoicePanel, resetVoiceDelivery,
    readVoiceNote,
} from "../src/voice"
import { _dropVoiceNotesForTests } from "../src/voice/testing"
import { describeIf, test, expect, beforeEach, afterEach, stubNative } from "./framework"
import { voiceEngine } from "./test-helpers/voiceEngine"

interface TestNode { id: string; type: string; label: string; x: number; y: number }

let board: { name: string; file: string; doc: string; nodes: TestNode[] } = { name: "", file: "", doc: "0", nodes: [] }
let edited: ((kind: string) => void) | null = null

const node = (id: string, label: string): TestNode => ({ id, type: "image", label, x: 0, y: 0 })

function usePairs(): void {
    board = { name: "Pairs", file: "/tmp/pairs.mage", doc: "0", nodes: [node("pair-1", "Well, left"), node("pair-2", "Well, right")] }
    setVoiceHost({
        getBoard: () => ({ name: board.name, file: board.file, doc: board.doc, target: "4120/w1", windowId: "w1", level: "", levelName: "" }),
        getViewport: () => null,
        getSelection: () => [],
        getTool: () => "laser",
        getGraph: () => ({ nodes: board.nodes, connections: [] }),
        getParams: () => Object.fromEntries(board.nodes.map((n) => [n.id, {}])),
        subscribeEdits: (listener) => { edited = listener; return () => { edited = null } },
    })
}

/** Another board opens in the window; the edit stands for the 250 ms tick. */
function openPoster(): void {
    board = { name: "Poster", file: "/tmp/poster.mage", doc: "1", nodes: [node("title-1", "Title")] }
    edited?.("open")
}

function engine() {
    const base = Date.now()
    let wall = 0
    stubNative(Date, "now", () => base + wall)
    return voiceEngine((ms) => { wall += ms })
}

function startTalk(): void {
    openVoicePanel()
    expect(startVoiceNote()).toBe(true)
}

/** The note that holds these words, as an agent reads it. */
function noteWith(words: string): string {
    for (let n = 1; n <= 9; n++) {
        const text = readVoiceNote(n)
        if (text?.replace(/\[\d+\]/g, "").includes(words)) return text
    }
    return "none"
}

const ABOUT_PAIRS = 'This note is about the board "Pairs"'

describeIf(typeof magerie.voice !== "undefined", "a talk, with another board opened before its words have come", () => {
    beforeEach(() => {
        resetVoiceDelivery()
    })
    afterEach(() => {
        closeVoicePanel()
        setVoiceHost(null)
        resetVoiceDelivery()
        _dropVoiceNotesForTests()
    })

    // As on a slow PC: the key is up, the words come after the switch.
    test("words the engine still owes from the first board are a note about it", () => {
        const mic = engine()
        usePairs()
        startTalk()
        mic.down()
        mic.quiet(800)
        mic.up(false)
        openPoster()
        mic.quiet(1000)
        expect(getVoiceState().pieces.length).toBe(0)
        mic.final("delete the left one", 0)
        mic.said()
        mic.say("make the title red", 500)
        expect(noteWith("delete the left one")).toContain(ABOUT_PAIRS)
        expect(noteWith("make the title red")).not.toContain(ABOUT_PAIRS)
    })

    test("a node added on the second board is not what \"this\" meant on the first", () => {
        const mic = engine()
        usePairs()
        startTalk()
        mic.down()
        mic.speak("delete this one")
        mic.up(false)
        openPoster()
        mic.quiet(100)
        board = { ...board, nodes: [...board.nodes, node("new-1", "Blur")] }
        edited?.("add-node")
        mic.said()
        mic.quiet(500)
        const text = noteWith("delete this one")
        expect(text).toContain(ABOUT_PAIRS)
        expect(text).not.toContain("new-1")
    })
})
