// Apple's speech model is not on every Mac: a talk gets it first
// (src/platform/apple/speech/SpeechModel.swift). Until it is here the line says
// so, a hold is told that nothing is heard, and nothing goes to the agent; when
// it cannot be got, a sentence and Try again.

import React from "react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import {
    beginHold, cancelHold, closeVoicePanel, endHold, endVoiceNotes, getVoiceState, holdMayBegin, resetVoiceDelivery, setVoiceHost,
} from "../src/voice"
import { _dropVoiceNotesForTests, _setVoiceSkillHomeForTests } from "../src/voice/testing"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, advanceFrames, auditLayout, click, elementExists, expectElement, getText, settle, stubNative } from "./framework"
import { voiceEngine } from "./test-helpers/voiceEngine"

const GETTING = "Getting the speech model..."
const NOT_YET = "Not listening yet: getting the speech model"
const FAILED = "Couldn't get the speech model. Is this Mac online?"

function useBoard(): void {
    mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [], connections: [] }} />)
    advanceFrames(2)
    setVoiceHost({
        getBoard: () => ({ name: "Pairs", target: "4120/w1", windowId: "w1", doc: "0" }),
        getViewport: () => null, getSelection: () => [], getTool: () => "pointer",
        getGraph: () => ({ nodes: [], connections: [] }), getParams: () => ({}), subscribeEdits: () => () => {},
    })
}

/** `id` says `text`, whole and readable in `inside`. */
function says(id: string, text: string, inside: string): void {
    advanceFrames(2)
    expect(getText(id)).toBe(text)
    expectElement(id).toBeVisible()
    expectElement(id).toMeetWCAG("AA")
    expectElement(id).toBeInsideOf(inside)
    expect(auditLayout(inside).filter((i) => i.severity === "error")).toHaveLength(0)
}

const said = () => getVoiceState().pieces.map((p) => p.text.trim())

describeIf(typeof magerie.voice !== "undefined" && magerie.isDevBuild, "Voice Notes on a Mac without Apple's speech model", () => {
    beforeEach(() => {
        resetVoiceDelivery()
        // No agent on this computer, whatever another test left in the run's own home.
        _setVoiceSkillHomeForTests(magerie.fs.join(magerie.fs.tempDir, "voice-model-no-agents"))
    })
    afterEach(() => {
        _setVoiceSkillHomeForTests(null)
        endHold()
        closeVoicePanel()
        setVoiceHost(null)
        resetVoiceDelivery()
        _dropVoiceNotesForTests()
    })

    test("the line says it is on its way, a hold is told nothing is heard, and the first hold after it goes", () => {
        const mic = voiceEngine()
        const mics: boolean[] = []
        stubNative(magerie.voice, "listen", (on) => { mics.push(on) })
        useBoard()
        click("voice-notes-open")
        mic.model(false)
        says("voice-notes-talk-line", GETTING, "voice-notes-panel")

        mic.down()
        says("voice-notes-talk-line", NOT_YET, "voice-notes-panel")
        mic.up()
        says("voice-notes-talk-line", GETTING, "voice-notes-panel")
        // Not "Didn't hear anything": it never listened. And no mic for it.
        expect(getVoiceState().nothing).toBe(false)
        expect(elementExists("voice-notes-status")).toBe(false)
        expect(said()).toEqual([])
        expect(mics).toEqual([])

        mic.model(true)
        says("voice-notes-talk-line", "to talk to your agent", "voice-notes-panel")
        mic.say("make it red", 800)
        expect(said()).toEqual(["make it red"])
        expect(mics).toContain(true)
    })

    test("held from a closed panel until it is here: the small line says so, then the hold begins by itself", () => {
        const mic = voiceEngine()
        useBoard()
        mic.down()
        expect(getVoiceState().held).toBe("talking")
        mic.model(false)
        says("voice-notes-bar-line", NOT_YET, "voice-notes-bar")
        mic.quiet(3000)
        mic.model(true)
        expect(getVoiceState().held).toBe("talking")
        mic.speak("now it hears")
        says("voice-notes-bar-line", "To your agent. Esc cancels.", "voice-notes-bar")
        mic.up()
        mic.quiet(800)
        expect(said()).toEqual(["now it hears"])
    })

    test("let go, or cancelled, before it is here: nothing begins", () => {
        const mic = voiceEngine()
        useBoard()
        click("voice-notes-open")
        mic.model(false)
        mic.down()
        cancelHold()
        expect(getVoiceState().held).toBe("")
        endHold()
        mic.down()
        endHold()
        mic.model(true)
        expect(getVoiceState().held).toBe("")
        mic.speak("to the viewers")
        mic.quiet(800)
        expect(said()).toEqual([])
    })

    test("it cannot be got: one sentence and Try again, which asks again; a key still down does not", async () => {
        const mic = voiceEngine()
        useBoard()
        let starts = 0
        const start = magerie.voice.start
        stubNative(magerie.voice, "start", (o, onResult) => { starts++; return start(o, onResult) })
        click("voice-notes-open")
        mic.model(false)
        mic.down()
        mic.error(FAILED)
        await settle("the talk is over", () => getVoiceState().phase === "ready")
        advanceFrames(5)
        expect(starts).toBe(1)
        endHold()
        says("voice-notes-status", FAILED, "voice-notes-panel")
        expectElement("voice-notes-again").toBeVisible()
        expectElement("voice-notes-again").toBeInsideOf("voice-notes-panel")

        click("voice-notes-again")
        expect(starts).toBe(2)
        expect(getVoiceState().phase).toBe("listening")
        advanceFrames(2)
        expect(elementExists("voice-notes-again")).toBe(false)
        expect(elementExists("voice-notes-status")).toBe(false)
        mic.model(false)
        mic.model(true)
        mic.say("make it red", 800)
        expect(said()).toEqual(["make it red"])
    })

    test("no network: it says so at once, with nothing to press, and goes on by itself when there is one", () => {
        const mic = voiceEngine()
        useBoard()
        click("voice-notes-open")
        mic.model(false, true)
        says("voice-notes-talk-line", "Waiting for a network...", "voice-notes-panel")
        says("voice-notes-status", FAILED, "voice-notes-panel")
        expect(elementExists("voice-notes-again")).toBe(false)
        mic.down()
        says("voice-notes-talk-line", "Not listening yet: no network", "voice-notes-panel")

        // The network is back, and the key is still down.
        mic.model(false)
        says("voice-notes-talk-line", NOT_YET, "voice-notes-panel")
        expect(elementExists("voice-notes-status")).toBe(false)
        mic.model(true)
        expect(getVoiceState().held).toBe("talking")
        mic.speak("make it red")
        mic.up()
        mic.quiet(800)
        expect(said()).toEqual(["make it red"])
    })

    test("no network, and the small line: it says that nothing is heard", () => {
        const mic = voiceEngine()
        useBoard()
        mic.down()
        mic.model(false, true)
        says("voice-notes-bar-line", "Not listening yet: no network", "voice-notes-bar")
        mic.up()
        says("voice-notes-bar-line", "Waiting for a network...", "voice-notes-bar")
    })

    test("closed while it comes: closed", () => {
        const mic = voiceEngine()
        useBoard()
        click("voice-notes-open")
        mic.model(false)
        expect(beginHold(holdMayBegin())).toBe(true)
        endVoiceNotes()
        expect(getVoiceState().phase).toBe("off")
        expect(getVoiceState().getting).toBe(false)
    })
})
