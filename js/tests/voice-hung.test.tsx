// A transcriber that hangs in the middle of a talk (voice/hung.ts): the engine
// cut the sound at the key's up and never says that the words before it are
// out. A new talk takes its place by itself, once, and the panel asks for the
// words again; a person who says nothing sets nothing off.

import React from "react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import {
    beginHold, cancelHold, closeVoicePanel, endHold, foldVoicePanel, getVoiceState, holdMayBegin, resetVoiceDelivery, setVoiceHost, waitForVoicePoke,
} from "../src/voice"
import { _createAnswerWatchForTests as createAnswerWatch, _dropVoiceNotesForTests } from "../src/voice/testing"
import { describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, advanceFrames, auditLayout, click, elementExists, expectElement, getText, settle, stubNative } from "./framework"
import { voiceEngine } from "./test-helpers/voiceEngine"

const AGAIN = "The words didn't come. Say it again."
const REST = "The last words didn't come. Say them again."

describe("voice notes: the engine still answers, or hangs", () => {
    const hold = (more = {}) => ({ from: 1000, to: 2000, cancelled: false, loudest: 0.1, ...more })
    /** The watch, looking every 250 ms from the hold's end on, to `t`. */
    function after(watch: ReturnType<typeof createAnswerWatch>, h: ReturnType<typeof hold>, t: number) {
        for (let at = 2000; at <= t; at += 250) watch.look([h], at)
        return watch.words(h, t)
    }
    /** One whose engine has not answered yet: it looks from the talk's start on. */
    function cold() {
        const watch = createAnswerWatch()
        for (let at = 0; at < 2000; at += 250) watch.look([], at)
        return watch
    }
    /** One that has answered before, and heard the hold. */
    function used() {
        const watch = cold()
        watch.heard(1500)
        return watch
    }

    test("cut and never answered: 8 s, and 15 s before its first answer, when its model may still load", () => {
        expect(after(used(), hold({ cutTo: 2100 }), 9900)).toBe("wait")
        expect(after(used(), hold({ cutTo: 2100 }), 10_250)).toBe("hung")
        expect(after(cold(), hold({ cutTo: 2100 }), 16_900)).toBe("wait")
        expect(after(cold(), hold({ cutTo: 2100 }), 17_250)).toBe("hung")
        expect(after(used(), hold({ cutTo: 2100, allSaid: true }), 2250)).toBe("here")
    })

    test("not cut: it hangs when all sound stopped in the hold; with words after it, or no sound in it, what came is all", () => {
        expect(after(used(), hold(), 10_250)).toBe("hung")
        const talksOn = used()
        talksOn.heard(3000)
        expect(after(talksOn, hold(), 5900)).toBe("wait")
        expect(after(talksOn, hold(), 6250)).toBe("here")
        expect(after(used(), hold({ loudest: 0 }), 10_250)).toBe("here")
    })

    test("the app stood still, or the computer slept: that is no time the engine had", () => {
        const watch = used()
        const h = hold({ cutTo: 2100 })
        after(watch, h, 2250)
        watch.look([h], 62_250)
        expect(watch.words(h, 62_250)).toBe("wait")
        for (let t = 62_500; t <= 70_000; t += 250) watch.look([h], t)
        expect(watch.words(h, 70_000)).toBe("hung")
    })
})

describeIf(typeof magerie.voice !== "undefined" && magerie.isDevBuild, "voice notes: a talk that hangs", () => {
    beforeEach(() => resetVoiceDelivery())
    afterEach(() => {
        endHold()
        closeVoicePanel()
        setVoiceHost(null)
        resetVoiceDelivery()
        _dropVoiceNotesForTests()
    })

    type Start = Parameters<typeof magerie.voice.start>[0]

    /** The panel open, an agent listening, one note made: the engine works. */
    function open() {
        const engine = voiceEngine()
        const starts: Start[] = []
        const did = { cancels: 0 }
        const start = magerie.voice.start
        stubNative(magerie.voice, "start", (options, onResult) => { starts.push(options); return start(options, onResult) })
        stubNative(magerie.voice, "cancel", () => { did.cancels++ })
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [], connections: [] }} />)
        advanceFrames(2)
        setVoiceHost({
            getBoard: () => ({ name: "Pairs", target: "4120/w1", windowId: "w1", doc: "0" }),
            getViewport: () => null, getSelection: () => [], getTool: () => "pointer",
            getGraph: () => ({ nodes: [], connections: [] }), getParams: () => ({}), subscribeEdits: () => () => {},
        })
        void waitForVoicePoke("sh-1", "Builder", 60000)
        click("voice-notes-open")
        advanceFrames(2)
        engine.say("make it red", 300)
        expect(notes()).toEqual(["make it red"])
        return { engine, starts, did }
    }

    const notes = () => getVoiceState().pieces.map((p) => p.text)
    /** The panel looks at the talk a few times a second. */
    const looked = () => new Promise((done) => setTimeout(done, 600))

    function says(text: string): void {
        advanceFrames(2)
        expect(getText("voice-notes-status")).toBe(text)
        expectElement("voice-notes-status").toBeVisible()
        expectElement("voice-notes-status").toMeetWCAG("AA")
        expectElement("voice-notes-status").toBeInsideOf("voice-notes-panel")
        expect(auditLayout("voice-notes-panel").filter((i) => i.severity === "error")).toHaveLength(0)
    }

    test("a new talk takes its place, the notes stay, the panel asks for the words again, and they are heard", async () => {
        const { engine, starts, did } = open()
        engine.down()
        engine.level(1000, 0.1)
        engine.up(false)
        engine.hang(7500)
        await looked()
        expect(starts.length, "not yet 8 s").toBe(1)
        engine.hang(600)
        await settle("the new talk", () => starts.length === 2)
        expect(did.cancels).toBe(1)
        expect({ ...starts[1], listening: false }).toEqual({ ...starts[0], listening: false })
        expect(starts[1].listening, "the key is up: the mic is off until it is held again").toBe(false)
        expect(getVoiceState().phase).toBe("listening")
        expect(getVoiceState().error).toBe("")
        expect(notes()).toEqual(["make it red"])
        expect(getVoiceState().nothing).toBe(false)
        says(AGAIN)

        foldVoicePanel(true)
        advanceFrames(2)
        expect(getText("voice-notes-bar-line")).toBe(AGAIN)
        expectElement("voice-notes-bar-line").toMeetWCAG("AA")
        expectElement("voice-notes-bar-line").toBeInsideOf("voice-notes-bar")
        expect(auditLayout("voice-notes-bar").filter((i) => i.severity === "error")).toHaveLength(0)
        foldVoicePanel(false)

        engine.say("and the left one bigger", 300)
        expect(notes()).toEqual(["make it red", "and the left one bigger"])
        expect(getVoiceState().lost).toBe("")
    })

    test("a key that is down begins its hold in the new talk", async () => {
        const { engine, starts } = open()
        engine.down()
        engine.level(1000, 0.1)
        engine.up(false)
        engine.hang(7000)
        engine.down()
        engine.hang(1100)
        await settle("the new talk", () => starts.length === 2)
        expect(getVoiceState().held).toBe("talking")
        engine.speak("the left one bigger")
        engine.up()
        engine.quiet(300)
        expect(notes()).toEqual(["make it red", "the left one bigger"])
    })

    test("what came before it hung goes as a note, and only the rest is asked for", async () => {
        const { engine, starts } = open()
        engine.down()
        engine.speak("make this bigger")
        engine.level(1000, 0.1)
        engine.up(false)
        engine.hang(8100)
        await settle("the new talk", () => starts.length === 2)
        expect(notes()).toEqual(["make it red", "make this bigger"])
        says(REST)
    })

    test("a hold with nothing said, answered as the engine does: no new talk, however long it is quiet", async () => {
        const { engine, starts, did } = open()
        engine.down()
        engine.quiet(1500)
        engine.up()
        engine.hang(500)
        expect(getVoiceState().nothing).toBe(true)
        engine.hang(20_000)
        await looked()
        expect([starts.length, did.cancels]).toEqual([1, 0])
        expect(getVoiceState().lost).toBe("")
        engine.say("next", 300)
        expect(notes()).toEqual(["make it red", "next"])
    })

    test("Esc took the hold back: the new talk comes without a word", async () => {
        const { engine, starts } = open()
        expect(beginHold(holdMayBegin())).toBe(true)
        engine.level(500, 0.1)
        cancelHold()
        engine.up(false)
        engine.hang(8100)
        await settle("the new talk", () => starts.length === 2)
        expect(getVoiceState().lost).toBe("")
    })

    test("the new one hangs too: the talk ends and says so, and Try again starts one", async () => {
        const { engine, starts, did } = open()
        for (const talk of [2, 3]) {
            engine.down()
            engine.level(1000, 0.1)
            engine.up(false)
            engine.hang(8100)
            await settle("the hang is seen", () => did.cancels === talk - 1)
        }
        expect(starts.length).toBe(2)
        expect(getVoiceState().phase).toBe("ready")
        expect(notes()).toEqual(["make it red"])
        says("Voice Notes can't hear words right now.")
        click("voice-notes-again")
        advanceFrames(2)
        expect(starts.length).toBe(3)
        engine.say("next", 300)
        expect(notes()).toEqual(["make it red", "next"])
        expect(elementExists("voice-notes-again")).toBe(false)
    })
})
