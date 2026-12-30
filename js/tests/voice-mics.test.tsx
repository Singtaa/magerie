// Which mic a hold hears (voice/mics.ts, the panel's MicSelect): it is named,
// another can be picked and stays picked, and one that gives no sound is said
// by name. Seen on Windows: the default was Steam's streaming mic, which
// carries nothing, and the panel only said "Didn't hear anything".

import React from "react"
import { AppOverlayProvider } from "../src/components"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import {
    closeVoicePanel, endHold, foldVoicePanel, getVoiceState, holdLine, micInUse, micSilence, micWarning, pickVoiceMic, resetVoiceDelivery, setVoiceHost, waitForVoicePoke,
} from "../src/voice"
import { _dropVoiceNotesForTests } from "../src/voice/testing"
import { loadSettings, saveSettingsKeys } from "../src/settings"
import { describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, advanceFrames, auditLayout, click, elementExists, expectElement, forEachWindowSize, getRect, getText, settle, stubNative } from "./framework"
import { voiceEngine } from "./test-helpers/voiceEngine"
import type { VoiceMic } from "../src/voice"

const mic = (id: string, name: string, more: Partial<VoiceMic> = {}): VoiceMic => ({ id, name, isDefault: false, isVirtual: false, muted: false, volume: 1, ...more })
const STEAM = mic("steam", "Microphone (Steam Streaming Microphone)", { isDefault: true, isVirtual: true, volume: 0.58 })
const BUDS = mic("buds", "Headset (soundcore P31i)")

const MADE = "Microphone (Steam Streaming Microphone) is made by a program and may carry no sound. Pick your mic."
const ONLY = "Microphone (Steam Streaming Microphone) is made by a program and may carry no sound. If so, connect another mic."
const NO_SOUND = "No sound from Headset (soundcore P31i)."

describe("voice notes: what is said of a mic", () => {
    test("the default until one is picked; a picked one that is gone is no other", () => {
        expect(micInUse([STEAM, BUDS], null)).toEqual(STEAM)
        expect(micInUse([STEAM, BUDS], BUDS)).toEqual(BUDS)
        expect(micInUse([STEAM], BUDS)).toBe(null)
    })

    test("before a hold: a program's mic only while nobody picked it, a muted one always", () => {
        expect(micWarning([STEAM, BUDS], null)).toBe(MADE)
        expect(micWarning([STEAM, BUDS], STEAM)).toBe("")
        expect(micWarning([STEAM, BUDS], BUDS)).toBe("")
        // The only one: there is nothing to pick.
        expect(micWarning([STEAM], null)).toBe(ONLY)
        expect(micWarning([STEAM], BUDS)).toBe("Headset (soundcore P31i) is not connected. Pick another mic.")
        expect(micWarning([mic("a", "Desk", { isDefault: true, muted: true })], null)).toBe("Desk is muted in the system's sound settings.")
        expect(micWarning([mic("a", "Desk", { isDefault: true, volume: 0 })], null)).toBe("Desk is at volume 0 in the system's sound settings.")
        // An engine with no choice of mics.
        expect(micWarning([], null)).toBe("")
    })

    test("words came from it: said no more, until something new is in their way", () => {
        expect(micWarning([STEAM, BUDS], null, STEAM)).toBe("")
        expect(micWarning([STEAM, BUDS], null, BUDS)).toBe(MADE)
        const quiet = { ...STEAM, volume: 0 }
        expect(micWarning([quiet], null, STEAM)).toBe("Microphone (Steam Streaming Microphone) is at volume 0 in the system's sound settings.")
        expect(micWarning([quiet], null, quiet)).toBe("")
        expect(micWarning([{ ...quiet, muted: true }], null, quiet)).toBe("Microphone (Steam Streaming Microphone) is muted in the system's sound settings.")
    })

    test("after one: silence names the mic, or why; a quiet room is no silence", () => {
        expect(micSilence([BUDS], BUDS, 0)).toBe(NO_SOUND)
        expect(micSilence([BUDS], BUDS, 0.001)).toBe("")
        expect(micSilence([{ ...BUDS, muted: true }], BUDS, 0)).toBe("Headset (soundcore P31i) is muted in the system's sound settings.")
        expect(micSilence([], null, 0)).toBe("")
    })

    test("the log's line has the mic and how loud, no words", () => {
        expect(holdLine(1240, "Desk", 0.1, 3)).toBe("[voice] hold 1.2 s on Desk: loudest -20 dB, 3 words")
        expect(holdLine(1240, "Desk", 0.1, 3, 312.4)).toBe("[voice] hold 1.2 s on Desk: loudest -20 dB, 3 words, the mic opened in 312 ms")
        expect(holdLine(900, "", 0, 0)).toBe("[voice] hold 0.9 s on the system's mic: no sound, 0 words")
    })
})

/** The dropdown as it stands in the panel, closed. */
const PICK = "voice-notes-mic-pick-toggle"

describeIf(typeof magerie.voice !== "undefined" && magerie.isDevBuild, "voice notes: the panel's mic", () => {
    let kept: { id: string; name: string } | undefined

    beforeEach(() => {
        resetVoiceDelivery()
        kept = loadSettings().voiceMic
        saveSettingsKeys({ voiceMic: undefined })
    })
    afterEach(() => {
        endHold()
        closeVoicePanel()
        setVoiceHost(null)
        resetVoiceDelivery()
        _dropVoiceNotesForTests()
        saveSettingsKeys({ voiceMic: kept })
    })

    /** The panel, open, on these mics; `asked`: the mic of each start and setMic. */
    function open(mics: VoiceMic[]) {
        const engine = voiceEngine()
        const asked: string[] = []
        const now = { mics }
        const start = magerie.voice.start
        stubNative(magerie.voice, "mics", () => now.mics)
        stubNative(magerie.voice, "setMic", (id) => { asked.push(id) })
        stubNative(magerie.voice, "start", (options, onResult) => { asked.push(options.mic ?? ""); return start(options, onResult) })
        // The app's one slot for an open list, which every Select of the window shares.
        mountTestHarness(<AppOverlayProvider><NodeGraphTestWrapper initialGraph={{ nodes: [], connections: [] }} /></AppOverlayProvider>)
        advanceFrames(2)
        setVoiceHost({
            getBoard: () => ({ name: "Pairs", target: "4120/w1", windowId: "w1", doc: "0" }),
            getViewport: () => null, getSelection: () => [], getTool: () => "pointer",
            getGraph: () => ({ nodes: [], connections: [] }), getParams: () => ({}), subscribeEdits: () => () => {},
        })
        click("voice-notes-open")
        advanceFrames(2)
        return { engine, asked, now }
    }

    /** A hold of a second in which the mic gives sound of this loudness, and no word comes. */
    function holdFor(engine: ReturnType<typeof voiceEngine>, rms: number): void {
        engine.down()
        engine.level(1000, rms)
        engine.up()
        engine.quiet(300)
        advanceFrames(2)
    }

    function says(text: string): void {
        expect(getText("voice-notes-mic-says")).toBe(text)
        expectElement("voice-notes-mic-says").toBeVisible()
        expectElement("voice-notes-mic-says").toMeetWCAG("AA")
        expectElement("voice-notes-mic-says").toBeInsideOf("voice-notes-panel")
        expectElement(PICK).toBeVisible()
        expectElement(PICK).toBeInsideOf("voice-notes-panel")
        expect(auditLayout("voice-notes-panel").filter((i) => i.severity === "error")).toHaveLength(0)
    }

    test("a program's mic as the default is said before the first hold; nothing switches by itself", () => {
        const { asked } = open([STEAM, BUDS])
        says(MADE)
        expect(asked).toEqual([""])
        expect(getVoiceState().mic).toBe(null)
    })

    test("a note heard on it: the warning goes, and stays away in the small line and the next opening", () => {
        // What was heard stays known while the app runs: a mic of this test's own.
        const { engine } = open([{ ...STEAM, id: "steam-heard" }])
        says(ONLY)
        engine.say("make this blue", 300)
        advanceFrames(2)
        expect(getVoiceState().pieces.length, "liveness: a note was made").toBe(1)
        expect(elementExists("voice-notes-mic-says")).toBe(false)
        foldVoicePanel(true)
        advanceFrames(2)
        expect(getText("voice-notes-bar-line")).toBe("No agent is listening. 1 note waits.")
        foldVoicePanel(false)
        advanceFrames(1)
        click("voice-notes-close")
        advanceFrames(2)
        click("voice-notes-open")
        advanceFrames(2)
        expectElement(PICK).toBeVisible()
        expect(elementExists("voice-notes-mic-says")).toBe(false)
    })

    test("minimized, the warning is there to its last word, and the line is one line again without it", () => {
        const { engine } = open([{ ...STEAM, id: "steam-folded" }])
        foldVoicePanel(true)
        advanceFrames(2)
        const oneLine = 32
        forEachWindowSize([[400, 300], [1440, 900]], (width) => {
            expect(getText("voice-notes-bar-line")).toBe(ONLY)
            expectElement("voice-notes-bar-line").toNotBeTruncated()
            expectElement("voice-notes-bar-line").toBeInsideOf("voice-notes-bar-fill")
            expectElement("voice-notes-bar-line").toMeetWCAG("AA")
            const bar = getRect("voice-notes-bar")!
            expect(bar.x + bar.width).toBeLessThan(width)
            // Its words have as much room to the right as the mic has to the left.
            const [fill, mic, words] = ["voice-notes-bar-fill", "voice-notes-bar-mic", "voice-notes-bar-line"].map((id) => getRect(id)!)
            expect(fill.x + fill.width - words.x - words.width).toBeGreaterThan(mic.x - fill.x)
            expect(bar.height).toBeGreaterThan(oneLine + 8)
        })
        expect(auditLayout("voice-notes-bar").filter((i) => i.severity === "error")).toHaveLength(0)
        engine.say("make this blue", 300)
        advanceFrames(2)
        expect(getText("voice-notes-bar-line")).toBe("No agent is listening. 1 note waits.")
        expect(getRect("voice-notes-bar")!.height).toBeLessThan(oneLine + 9)
    })

    test("a mic picked is heard at once, kept, and asked for by the next talk", () => {
        const { asked } = open([STEAM, BUDS])
        pickVoiceMic("buds")
        advanceFrames(2)
        expect(elementExists("voice-notes-mic-says")).toBe(false)
        expect(asked).toEqual(["", "buds"])
        expect(loadSettings().voiceMic).toEqual({ id: "buds", name: BUDS.name })
        click("voice-notes-close")
        advanceFrames(2)
        click("voice-notes-open")
        expect(asked).toEqual(["", "buds", "buds"])
    })

    test("with agents connected, the open list stays open as the panel redraws, and picks a mic", () => {
        const { asked } = open([STEAM, BUDS])
        void waitForVoicePoke("sh-1", "Builder", 60000)
        advanceFrames(2)
        expectElement("voice-notes-agent-toggle").toBeVisible()
        click(PICK)
        advanceFrames(2)
        expectElement("voice-notes-mic-pick-menu-option-buds").toBeVisible()
        // Each of these redraws the panel, the closed list of agents with it.
        void waitForVoicePoke("sh-2", "Aria", 60000)
        advanceFrames(2)
        expect(getVoiceState().agents.length, "liveness: the panel has the second agent").toBe(2)
        expectElement("voice-notes-mic-pick-menu-option-buds").toBeVisible()
        click("voice-notes-mic-pick-menu-option-buds")
        advanceFrames(2)
        expect(asked).toEqual(["", "buds"])
        expect(elementExists("voice-notes-mic-pick-menu-option-buds"), "closed by the pick").toBe(false)
    })

    test("a hold with no sound names the mic until one is heard; the small line says it too", () => {
        const { engine } = open([{ ...BUDS, isDefault: true }])
        expect(elementExists("voice-notes-mic-says")).toBe(false)
        holdFor(engine, 0)
        says(NO_SOUND)
        expect(elementExists("voice-notes-status")).toBe(false)
        foldVoicePanel(true)
        advanceFrames(2)
        expect(getText("voice-notes-bar-line")).toBe(NO_SOUND)
        foldVoicePanel(false)
        engine.say("make this blue", 300)
        advanceFrames(2)
        expect(elementExists("voice-notes-mic-says")).toBe(false)
    })

    test("a hold with sound and no words blames no mic", () => {
        const { engine } = open([{ ...BUDS, isDefault: true }])
        holdFor(engine, 0.01)
        expect(getText("voice-notes-status")).toBe("Didn't hear anything")
        expect(elementExists("voice-notes-mic-says")).toBe(false)
    })

    test("muted while the panel is open: said without a hold", async () => {
        const desk = { ...BUDS, isDefault: true }
        const { now } = open([desk])
        now.mics = [{ ...desk, muted: true }]
        await settle("the mute is seen", () => { advanceFrames(1); return elementExists("voice-notes-mic-says") })
        says("Headset (soundcore P31i) is muted in the system's sound settings.")
    })

    test("the picked mic unplugged: it says so and picks no other", async () => {
        const { asked, now } = open([STEAM, BUDS])
        pickVoiceMic("buds")
        now.mics = [STEAM]
        await settle("it is gone", () => { advanceFrames(1); return elementExists("voice-notes-mic-says") })
        says("Headset (soundcore P31i) is not connected. Pick another mic.")
        expect(asked).toEqual(["", "buds"])
        expect(getVoiceState().mic?.id).toBe("buds")
    })

    test("an engine with no choice of mics shows none", () => {
        const { engine } = open([])
        expect(elementExists(PICK)).toBe(false)
        holdFor(engine, 0)
        expect(getText("voice-notes-status")).toBe("Didn't hear anything")
    })
})
