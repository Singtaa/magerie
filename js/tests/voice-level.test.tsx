// The mic's level comes about 10 times a second while Voice Notes listens. Only
// its icon may render for that: not the panel, its text box or its bar. Renders
// are counted by what each part reads from the theme as it renders. Nor may the
// words said so far be read again.

import React from "react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import {
    setVoiceHost, startVoiceNote, getVoiceState, closeVoicePanel, openVoicePanel, resetVoiceDelivery, foldVoicePanel, beginHold, holdMayBegin,
} from "../src/voice"
import { _dropVoiceNotesForTests } from "../src/voice/testing"
import { defaultTheme } from "../src/theme"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, advanceFrames, expectElement, flushAll, stubNative, restoreAtTestEnd } from "./framework"

/** An engine the test speaks through; its sounds move no timer. */
function engine() {
    let t = 0
    let tell: (json: string) => void = () => {}
    const send = (r: object) => tell(JSON.stringify(r))
    stubNative(magerie.voice, "availability", () => "")
    stubNative(magerie.voice, "needsModel", () => false)
    stubNative(magerie.voice, "mics", () => [])
    stubNative(magerie.voice, "nowMs", () => t)
    stubNative(magerie.voice, "start", (_o, onResult) => { t = 0; tell = onResult; return true })
    stubNative(magerie.voice, "stop", () => send({ kind: "done" }))
    stubNative(magerie.voice, "cancel", () => {})
    stubNative(magerie.voice, "listen", () => {})
    stubNative(magerie.voice, "cut", () => {})
    return {
        /** As both engines do: the mic says it is open before its first sound. */
        open: () => { send({ kind: "mic", open: true, at: t }); flushAll() },
        live: (text: string) => { send({ kind: "volatile", text, start: t }); flushAll() },
        final: (text: string) => {
            const words = text.split(" ").map((w, i) => ({ w, t0: t + i * 20, t1: t + i * 20 + 15 }))
            send({ kind: "final", text: ` ${text}`, words })
            flushAll()
        },
        level: (rms: number) => { send({ kind: "level", rms, t: (t += 100) }); flushAll() },
    }
}

function useBoard(): void {
    setVoiceHost({
        getBoard: () => ({ name: "Pairs", target: "4120/w1", windowId: "w1", doc: "0" }),
        getViewport: () => null, getSelection: () => [], getTool: () => "pointer",
        getGraph: () => ({ nodes: [], connections: [] }), getParams: () => ({}), subscribeEdits: () => () => {},
    })
}

/** How often the text sizes were read since the last call: every part of the panel but the mic reads one as it renders. */
function textRenders(): () => number {
    const type = defaultTheme.typography
    let n = 0
    for (const key of ["fontSizeMd", "fontSizeBase"] as const) {
        const was = Object.getOwnPropertyDescriptor(type, key)!
        const size = type[key]
        Object.defineProperty(type, key, { configurable: true, enumerable: true, get: () => { n++; return size } })
        restoreAtTestEnd(() => Object.defineProperty(type, key, was))
    }
    return () => { const was = n; n = 0; return was }
}

describeIf(typeof magerie.voice !== "undefined" && magerie.isDevBuild, "a sound while Voice Notes listens", () => {
    beforeEach(() => {
        resetVoiceDelivery()
    })
    afterEach(() => {
        closeVoicePanel()
        setVoiceHost(null)
        resetVoiceDelivery()
        _dropVoiceNotesForTests()
    })

    for (const [name, folded, mic] of [["the open panel", false, "voice-notes-mic"], ["the small line", true, "voice-notes-bar-mic"]] as const) {
        test(`${name}: 100 sounds render the mic and nothing else`, () => {
            const sound = engine()
            const renders = textRenders()
            mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [], connections: [] }} />)
            advanceFrames(2)
            useBoard()
            openVoicePanel()
            if (getVoiceState().phase !== "listening") expect(startVoiceNote()).toBe(true)
            foldVoicePanel(folded)
            advanceFrames(1)
            expect(getVoiceState().folded).toBe(folded)
            sound.open()
            expect(getVoiceState().hears).toBe(true)

            // The count is live: folding it renders it.
            renders()
            foldVoicePanel(!folded)
            foldVoicePanel(folded)
            flushAll()
            expect(renders()).toBeGreaterThan(0)

            const before = getVoiceState()
            for (let i = 0; i < 100; i++) sound.level(i % 2 === 0 ? 0.1 : 0.02)
            expect(renders()).toBe(0)
            expect(getVoiceState()).toBe(before)
            sound.level(0.5)
            advanceFrames(1)
            expectElement(mic).toHaveStyle({ opacity: 1 })
            sound.level(0.025)
            advanceFrames(1)
            expectElement(mic).toHaveStyle({ opacity: 0.6 })
        })
    }

    test("a long hold: a sound reads no word again, at 25 finals as at 88", () => {
        const mic = engine()
        useBoard()
        openVoicePanel()
        expect(startVoiceNote()).toBe(true)
        expect(beginHold(holdMayBegin())).toBe(true)
        // Every word a mark may be on is put in lower case first.
        let read = 0
        const lower = String.prototype.toLowerCase
        stubNative(String.prototype, "toLowerCase", function (this: string) { read++; return lower.call(this) })
        let said = 0
        /** Words read again in 10 sounds. */
        const atASound = (finals: number): number => {
            while (said < finals) { mic.final("we keep talking here and"); said++ }
            mic.level(0.1)
            read = 0
            for (let i = 0; i < 10; i++) mic.level(0.1)
            return read
        }
        expect(atASound(25)).toBe(0)
        // The count is live: a final's words are read as it comes.
        mic.final("we keep talking here and")
        said++
        expect(read).toBeGreaterThan(0)
        expect(atASound(88)).toBe(0)
        expect(getVoiceState().pieces.length).toBe(0)
    })
})
