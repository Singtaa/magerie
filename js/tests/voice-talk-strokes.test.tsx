// The laser and the talk key (docs/design/voice-notes.md section 10.2n): a
// stroke goes with the hold it was drawn in or still showed at, also with no
// words, and is not lost when the window closes mid-talk. As
// voice-talk-breaks.test.tsx: no mic, the engine a script on its own clock.

import {
    setVoiceHost, startVoiceNote, stopVoiceNote, getVoiceState, closeVoicePanel, openVoicePanel, resetVoiceDelivery,
    readVoiceNote, voiceNoteTrack, voicePointerDown, voicePointerMove,
} from "../src/voice"
import { _dropVoiceNotesForTests, _forgetVoiceNotesForTests } from "../src/voice/testing"
import { describeIf, test, expect, beforeEach, afterEach, stubNative } from "./framework"
import { voiceEngine } from "./test-helpers/voiceEngine"

let boardFile = "/tmp/pairs.mage"
let tool = "laser"
let tick: (() => void) | null = null

function theBoard(): void {
    setVoiceHost({
        getBoard: () => ({ name: "Pairs", file: boardFile, doc: boardFile === "/tmp/other.mage" ? "1" : "0", target: "4120/w1", windowId: "w1", level: "", levelName: "" }),
        getViewport: () => null,
        getSelection: () => [],
        getTool: () => tool,
        getGraph: () => ({ nodes: [{ id: "pair-1", type: "image", label: "Well, left", x: 0, y: 0 }], connections: [] }),
        getParams: () => ({ "pair-1": {} }),
        subscribeEdits: () => () => {},
    })
}

function engine() {
    const base = Date.now()
    let wall = 0
    stubNative(Date, "now", () => base + wall)
    // The session's 250 ms tick, run by hand.
    stubNative(globalThis as unknown as { setInterval: (f: () => void, ms: number) => unknown }, "setInterval", (f, ms) => {
        if (ms === 250) tick = f
        return 0
    })
    return voiceEngine((ms) => { wall += ms })
}

const at = (x: number, y: number) => ({ x, y, containerX: x, containerY: y })

/** A loop with the laser, 300 ms of it; `released`: the pointer moves on after. */
function circle(mic: ReturnType<typeof engine>, released = true): void {
    voicePointerDown({ ...at(100, 100), button: 0 })
    for (const [x, y] of [[160, 100], [160, 160], [102, 104]]) {
        mic.quiet(100)
        voicePointerMove({ ...at(x, y), buttons: 1 })
    }
    if (released) voicePointerMove({ ...at(102, 104), buttons: 0 })
}

function startTalk(): void {
    openVoicePanel()
    expect(startVoiceNote()).toBe(true)
}

const texts = () => getVoiceState().pieces.map((p) => p.text)
/** How many strokes each note holds. */
const strokes = () => getVoiceState().pieces.map((p) => voiceNoteTrack(p.n)!.laser.length)
const CIRCLED = "With no words, the person circled[1]."

describeIf(typeof magerie.voice !== "undefined", "a talk: which hold a circle goes with", () => {
    beforeEach(() => {
        resetVoiceDelivery()
    })
    afterEach(() => {
        closeVoicePanel()
        setVoiceHost(null)
        resetVoiceDelivery()
        _dropVoiceNotesForTests()
        tool = "laser"
        boardFile = "/tmp/pairs.mage"
        tick = null
    })

    test("a circle drawn while the key is held, or still shown as it goes down, is the note's; the others are the viewers'", () => {
        const mic = engine()
        theBoard()
        expect(startVoiceNote()).toBe(true)
        const hold = (words: string, inside = false) => {
            mic.quiet(300)
            mic.down()
            mic.speak(words)
            mic.quiet(300)
            if (inside) circle(mic)
            mic.quiet(200)
            mic.up()
            mic.quiet(6000)
        }
        circle(mic)
        mic.quiet(3000)
        hold("bring the next one")
        hold("this one is better", true)
        circle(mic)
        hold("make this brighter")
        circle(mic)
        mic.quiet(3000)
        hold("that is all")
        expect(texts()).toEqual(["bring the next one", "this one is better", "make this brighter", "that is all"])
        expect(strokes()).toEqual([0, 1, 1, 0])
        stopVoiceNote()
    })

    test("a circle with no words, another board opened before it went: it is about the board it was on", () => {
        const mic = engine()
        theBoard()
        startTalk()
        mic.down()
        circle(mic)
        mic.up(false)
        boardFile = "/tmp/other.mage"
        tick!()
        mic.said()
        mic.quiet(500)
        mic.say("so the other board needs red", 500)
        expect(texts()).toEqual(["Circled", "so the other board needs red"])
        expect(strokes()).toEqual([1, 0])
        // One window, so what tells them apart is the warning on the one left.
        expect(readVoiceNote(1)!).toContain('This note is about the board "Pairs". Its window shows another one now')
        expect(readVoiceNote(1)!).toContain(CIRCLED)
        expect(readVoiceNote(2)!).not.toContain("This note is about the board")
    })

    test("a window gone while the key is held leaves the circle as an unread note", () => {
        const mic = engine()
        boardFile = magerie.fs.join(magerie.fs.tempDir, "voice-late-circle.mage")
        magerie.fs.writeFile(boardFile, "x")
        theBoard()
        startTalk()
        mic.down()
        circle(mic)
        tick!()
        // As a crash: nothing told the session.
        _forgetVoiceNotesForTests()
        resetVoiceDelivery()
        theBoard()
        mic.quiet(0)
        const left = magerie.fs.readDir(magerie.fs.join(magerie.fs.appDataDir, "voice-notes"))
        const found: string[] = []
        for (const run of left.ok ? left.value : []) {
            const dirs = magerie.fs.readDir(magerie.fs.join(magerie.fs.appDataDir, "voice-notes", run.name))
            for (const d of dirs.ok ? dirs.value : []) {
                const note = magerie.fs.readFile(magerie.fs.join(magerie.fs.appDataDir, "voice-notes", run.name, d.name, "note.json"))
                if (note.ok) found.push((JSON.parse(note.value) as { text: string }).text)
            }
        }
        expect(found.filter((t) => t.includes(CIRCLED)).length).toBe(1)
    })

    test("a click, a drag or a resting cursor alone sends nothing", () => {
        const mic = engine()
        tool = "pointer"
        theBoard()
        startTalk()
        mic.down()
        circle(mic)
        voicePointerMove({ ...at(120, 120), buttons: 0 })
        mic.up()
        expect(getVoiceState().nothing).toBe(true)
        stopVoiceNote()
        expect(texts()).toEqual([])
    })
})
