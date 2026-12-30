// The first time Voice Notes' panel opens it says in two sentences that the board is
// recorded, where and for how long, and when the mic turns off
// (js/src/voice/FirstWords.tsx). Once per person, and a hold goes on under it.

import React from "react"
import {
    describeIf, test, expect, beforeEach, afterEach, mountTestHarness, click, expectElement, elementExists, auditLayout, advanceFrames, getText,
    getRect, getComputedLayout, hoverAt, stubNative,
} from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { voiceEngine, type VoiceEngine } from "./test-helpers/voiceEngine"
import { closeVoicePanel, endVoiceNotes, getVoiceState, openVoiceNotes, resetVoiceDelivery, setVoiceHost, VoiceNotesPanel } from "../src/voice"
import { _dropVoiceNotesForTests } from "../src/voice/testing"
import { loadSettings, saveSettingsKeys } from "../src/settings"
import { TALK_DAYS } from "../src/record"
import { View } from "../src/magerie-react"

const MAC = typeof magerie.voice !== "undefined" && magerie.isDevBuild
const told = () => loadSettings().voiceNotesTold === true

describeIf(MAC, "voice notes: the first time the panel opens", () => {
    let mic: VoiceEngine

    beforeEach(() => {
        mic = voiceEngine()
        saveSettingsKeys({ voiceNotesTold: undefined })
        setVoiceHost({
            getBoard: () => ({ name: "Pairs", target: "4120/w1", windowId: "w1", doc: "0" }), getViewport: () => null, getSelection: () => [], getTool: () => "pointer",
            getGraph: () => ({ nodes: [], connections: [] }), getParams: () => ({}), subscribeEdits: () => () => {},
        })
    })
    afterEach(() => {
        closeVoicePanel()
        setVoiceHost(null)
        resetVoiceDelivery()
        _dropVoiceNotesForTests()
        saveSettingsKeys({ voiceNotesTold: undefined })
    })

    function mount() {
        mountTestHarness(<View style={{ width: 900, height: 700 }}><VoiceNotesPanel /></View>)
        advanceFrames(2)
    }

    test("it says that the board is recorded, where and for how long, in a few words; OK, and never again", () => {
        mount()
        openVoiceNotes()
        advanceFrames(3)
        const what = getText("voice-notes-first-what")
        for (const part of ["This board is recorded", "only on this computer", `${TALK_DAYS} days`]) expect(what).toContain(part)
        // A few words only.
        expect(what.split(" ").length <= 22).toBe(true)
        for (const id of ["voice-notes-first-what", "voice-notes-first-ok"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("voice-notes-panel")
        }
        expectElement("voice-notes-first-what").toMeetWCAG("AA")
        expect(auditLayout("voice-notes-panel").filter((i) => i.severity === "error")).toHaveLength(0)

        click("voice-notes-first-ok")
        advanceFrames(2)
        expect(elementExists("voice-notes-panel")).toBe(true)
        expect(elementExists("voice-notes-first")).toBe(false)
        expect(told()).toBe(true)

        closeVoicePanel()
        openVoiceNotes()
        advanceFrames(3)
        expect(elementExists("voice-notes-talk")).toBe(true)
        expect(elementExists("voice-notes-first")).toBe(false)
    })

    test("where nothing records, as on Windows, it speaks of no recording", () => {
        stubNative(magerie, "record", undefined as never)
        mount()
        openVoiceNotes()
        advanceFrames(3)
        const what = getText("voice-notes-first-what")
        for (const part of ["The mic is on only while you hold the key", "The sound is not kept"]) expect(what).toContain(part)
        expect(/record|days|GB/i.test(what)).toBe(false)
        expectElement("voice-notes-first-what").toBeVisible()
        expectElement("voice-notes-first-what").toMeetWCAG("AA")
        expectElement("voice-notes-first-ok").toBeInsideOf("voice-notes-panel")
        expect(auditLayout("voice-notes-panel").filter((i) => i.severity === "error")).toHaveLength(0)
        click("voice-notes-first-ok")
        advanceFrames(2)
        expect(told()).toBe(true)
    })

    test("a hold with nothing on the screen opens the panel that says it, and is heard; the next opens the small line", () => {
        mount()
        mic.down()
        advanceFrames(3)
        expect(elementExists("voice-notes-first")).toBe(true)
        expect(getVoiceState().held).toBe("talking")
        mic.speak("make this one green")
        mic.up()
        mic.quiet(1500)
        advanceFrames(3)
        expect(getVoiceState().pieces.map((p) => p.text).join(" ")).toContain("make this one green")
        // Still there to be read: talking is not reading.
        expect(elementExists("voice-notes-first")).toBe(true)
        expect(told()).toBe(false)

        click("voice-notes-close")
        closeVoicePanel()
        advanceFrames(2)
        expect(told()).toBe(true)
        mic.down()
        advanceFrames(3)
        expect(elementExists("voice-notes-bar")).toBe(true)
        expect(elementExists("voice-notes-panel")).toBe(false)
        mic.up()
        endVoiceNotes()
    })

    // It stays hidden for a new customer too.
    test("never opened: the mic button shows only near its corner, and opens the panel", () => {
        const button = "voice-notes-button"
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [], connections: [] }} />)
        hoverAt(600, 100)
        advanceFrames(12)
        expect(getComputedLayout(button).opacity).toBe(0)
        const r = getRect(button)
        hoverAt(r.x + r.width + 20, r.y - 20)
        advanceFrames(12)
        expect(getComputedLayout(button).opacity).toBe(1)
        expectElement(button).toBeVisible()
        click("voice-notes-open")
        advanceFrames(3)
        expectElement("voice-notes-first").toBeInsideOf("voice-notes-panel")
    })

    test("minimized over them, they were read; closed by the app, they were not", () => {
        mount()
        openVoiceNotes()
        closeVoicePanel()
        expect(told()).toBe(false)
        openVoiceNotes()
        advanceFrames(3)
        click("voice-notes-fold")
        advanceFrames(2)
        expect(told()).toBe(true)
        click("voice-notes-unfold")
        advanceFrames(2)
        expect(elementExists("voice-notes-panel")).toBe(true)
        expect(elementExists("voice-notes-first")).toBe(false)
    })
})
