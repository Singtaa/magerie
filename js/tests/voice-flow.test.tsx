// The panel's text box (docs/design/voice-notes.md section 10.2j), windowless:
// everything said in one flow, the newest words in view, a scroll back that
// holds still while the talk goes on, and the switch changed over mid-talk.

import React from "react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import {
    setVoiceHost, startVoiceNote, stopVoiceNote, getVoiceState, closeVoicePanel, openVoicePanel, resetVoiceDelivery,
    VoiceNotesPanel,
} from "../src/voice"
import { _dropVoiceNotesForTests, _forgetVoiceNotesForTests } from "../src/voice/testing"
import {
    describeIf, test, expect, beforeEach, afterEach, mountTestHarness, click, expectElement, auditLayout, settle, advanceFrames,
    getText, getRect, elementExists, scroll,
} from "./framework"
import { voiceEngine } from "./test-helpers/voiceEngine"

let boardFile: string | undefined

function mountBoard(): void {
    mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [], connections: [] }} />)
    advanceFrames(2)
    host()
}

function host(): void {
    setVoiceHost({
        getBoard: () => ({ name: "Pairs", target: "4120/w1", windowId: "w1", file: boardFile, doc: "0" }),
        getViewport: () => null, getSelection: () => [], getTool: () => "pointer",
        getGraph: () => ({ nodes: [], connections: [] }), getParams: () => ({}), subscribeEdits: () => () => {},
    })
}

/** The engine; a level every 200 ms is enough for the hour. */
const scriptedEngine = () => voiceEngine(undefined, 200)

function start(): void {
    openVoicePanel()
    expect(startVoiceNote()).toBe(true)
    advanceFrames(1)
}

/** The rows glide up 120 ms. */
const still = () => settle("the flow is still", () => {
    const y = getRect("voice-notes-flow-rows").y
    advanceFrames(2)
    return getRect("voice-notes-flow-rows").y === y
})

function inView(testId: string): boolean {
    if (!elementExists(testId)) return false
    const row = getRect(testId)
    const box = getRect("voice-notes-flow")
    return row.y + row.height <= box.y + box.height + 1 && row.y + row.height > box.y
}

const THOUGHT = "I think number %n of these two looks better because the roof is much heavier and the rope hangs down like a real rope."
const thought = (n: number) => THOUGHT.replace("%n", String(n))

describeIf(typeof magerie.voice !== "undefined" && magerie.isDevBuild, "the voice panel's text box", () => {
    beforeEach(() => {
        resetVoiceDelivery()
    })
    afterEach(() => {
        boardFile = undefined
        closeVoicePanel()
        setVoiceHost(null)
        resetVoiceDelivery()
        _dropVoiceNotesForTests()
    })

    test("an hour of talk: the newest words are in view, a scroll back holds still, the arrow follows again", async () => {
        const mic = scriptedEngine()
        mountBoard()
        start()
        const took: number[] = []
        for (let n = 1; n <= 400; n++) {
            const from = Date.now()
            mic.say(thought(n), 2000)
            took.push(Date.now() - from)
        }
        const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)
        console.log(`[voice-flow] ms for notes 1-100: ${sum(took.slice(0, 100))}, 301-400: ${sum(took.slice(300))}`)
        // The hour's last notes cost no more than its first.
        expect(sum(took.slice(300))).toBeLessThan(sum(took.slice(0, 100)) * 2.5)
        advanceFrames(2)
        await still()
        expect(getVoiceState().pieces.length).toBe(400)
        expect(inView("voice-notes-note-400")).toBe(true)
        // Only the rows near the view are there.
        expect(elementExists("voice-notes-note-1")).toBe(false)
        const mounted = Array.from({ length: 400 }, (_, i) => elementExists(`voice-notes-note-${i + 1}`)).filter(Boolean).length
        expect(mounted).toBeGreaterThan(1)
        expect(mounted).toBeLessThan(20)
        // Each row is as high as its text wraps: none runs into the next.
        const a = getRect("voice-notes-note-399")
        const b = getRect("voice-notes-note-400")
        console.log(`[voice-flow] row ${a.height}, to the next ${b.y - a.y}`)
        expect(b.y - (a.y + a.height)).toBeGreaterThanOrEqual(4)
        expect(b.y - (a.y + a.height)).toBeLessThan(10)
        expect(auditLayout("voice-notes-panel").filter((i) => i.severity === "error")).toHaveLength(0)
        expect(elementExists("voice-notes-latest")).toBe(false)

        scroll("voice-notes-flow", 0, 600)
        await still()
        expect(inView("voice-notes-note-400")).toBe(false)
        const row = Array.from({ length: 400 }, (_, i) => `voice-notes-note-${i + 1}`).find(inView)!
        const at = getRect(row).y
        for (let n = 401; n <= 404; n++) mic.say(thought(n), 2000)
        mic.down()
        mic.live("and one more")
        advanceFrames(4)
        expect(getRect(row).y).toBe(at)
        expectElement("voice-notes-latest").toBeInsideOf("voice-notes-flow")
        click("voice-notes-latest")
        await still()
        expect(inView("voice-notes-text")).toBe(true)
        expect(elementExists("voice-notes-latest")).toBe(false)

        // Back to the first words, and by the wheel to the end, which follows again.
        scroll("voice-notes-flow", 0, 1_000_000)
        await still()
        expect(getText("voice-notes-note-1")).toContain(thought(1))
        expect(inView("voice-notes-note-1")).toBe(true)
        mic.up()
        scroll("voice-notes-flow", 0, -1_000_000)
        mic.say(thought(405), 2000)
        advanceFrames(2)
        await still()
        expect(inView("voice-notes-note-405")).toBe(true)
    })

    test("a long hold follows its newest words too, and shorter words being said do not move the box", async () => {
        const mic = scriptedEngine()
        mountBoard()
        start()
        mic.down()
        for (let n = 1; n <= 12; n++) mic.speak(thought(n))
        mic.live(thought(13))
        advanceFrames(2)
        await still()
        expect(inView("voice-notes-text")).toBe(true)
        expect(getRect("voice-notes-text").height).toBeGreaterThan(getRect("voice-notes-flow").height)
        const box = getRect("voice-notes-flow")
        const top = getRect("voice-notes-flow-rows").y
        mic.live("I think")
        advanceFrames(2)
        await still()
        expect(getRect("voice-notes-flow-rows").y).toBe(top)
        expect(getRect("voice-notes-flow")).toEqual(box)
        mic.up()
        advanceFrames(2)
        expect(getVoiceState().pieces.length).toBe(1)
        expect(getText("voice-notes-note-1")).toContain(thought(12))
    })

    test("a note that goes stays in its place, dimmer, and the text says who has it; the next recording goes on below", async () => {
        const mic = scriptedEngine()
        mountBoard()
        start()
        mic.down()
        mic.speak("keep the left one")
        advanceFrames(2)
        await still()
        const at = getRect("voice-notes-text").y - getRect("voice-notes-flow").y
        mic.speak("because it is heavier")
        mic.up()
        advanceFrames(2)
        await still()
        expect(getRect("voice-notes-note-1").y - getRect("voice-notes-flow").y).toBe(at)
        expect(getText("voice-notes-note-1")).toBe("keep the left one because it is heavier  waits for an agent")
        expectElement("voice-notes-note-1").toMeetWCAG("AA")
        stopVoiceNote()
        expect(startVoiceNote()).toBe(true)
        mic.say("next pair", 2500)
        advanceFrames(2)
        expect(getText("voice-notes-note-1")).toContain("keep the left one")
        expect(getText("voice-notes-note-2")).toContain("next pair")
    })

    test("words said since the last note are on disk while the talk runs: a window that closes leaves them as a note", async () => {
        const mic = scriptedEngine()
        boardFile = magerie.fs.join(magerie.fs.tempDir, "voice-flow-said.mage")
        magerie.fs.writeFile(boardFile, "x")
        mountBoard()
        start()
        mic.say("the first pair", 2500)
        mic.down()
        mic.speak("the second pair is")
        mic.live("much bet")
        const root = magerie.fs.join(magerie.fs.appDataDir, "voice-notes")
        const onDisk = () => {
            const runs = magerie.fs.readDir(root, { includeHidden: false })
            return (runs.ok ? runs.value : []).some((run) => {
                const said = magerie.fs.readFile(magerie.fs.join(magerie.fs.join(magerie.fs.join(root, run.name), "note-2-said"), "note.json"))
                return said.ok && said.value.includes("the second pair is much bet")
            })
        }
        await settle("the words are on disk", onDisk)
        // As a crash leaves it: nothing in memory, nothing tidied up.
        _forgetVoiceNotesForTests()
        setVoiceHost(null)
        resetVoiceDelivery()
        host()
        openVoicePanel()
        const left = getVoiceState().left.map((l) => l.words)
        expect(left[0]).toBe("the first pair")
        expect(left).toContain("the second pair is much bet")
    })

    test("with the interface hidden the small line still shows while the board is recorded", () => {
        const mic = scriptedEngine()
        host()
        mountTestHarness(<VoiceNotesPanel chromeHidden />)
        advanceFrames(1)
        expect(elementExists("voice-notes-button")).toBe(false)
        start()
        mic.quiet(200)
        advanceFrames(1)
        expectElement("voice-notes-bar").toBeVisible()
        stopVoiceNote()
        advanceFrames(1)
        expect(elementExists("voice-notes-bar")).toBe(false)
    })
})
