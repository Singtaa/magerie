// A talk end to end (docs/design/voice-notes.md section 10.2n), windowless:
// each hold of the talk key reaches the agent picked as it is let go, with
// what was pointed at as it was said, and nothing is lost while the agent
// works, when the pick changes, or at Stop. The session, the
// panel, the delivery and the /cli voice op are the app's own; the engine is a
// script of results on its own clock, but for the last test, which plays a
// made talk (breath, um, pauses) through the real Mac transcriber.

import React from "react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode } from "../src/node-graph"
import {
    setVoiceHost, startVoiceNote, stopVoiceNote, getVoiceState, closeVoicePanel, openVoicePanel, resetVoiceDelivery,
    voiceNotesRun, voiceNoteTrack, pickVoiceAgent, voicePointerDown, voicePointerMove, voiceAgents, foldVoicePanel, readVoiceNote, leaveVoice,
    beginHold, endHold, holdMayBegin, voicePokesWaiting,
} from "../src/voice"
import { _dropVoiceNotesForTests, _forgetVoiceNotesForTests } from "../src/voice/testing"
import { createMCPContext, createMCPServer, handleCliRequest } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp"
import {
    describeIf, test, expect, beforeEach, afterEach, mountTestHarness, click, expectElement, auditLayout, settle, advanceFrames,
    getText, repoPath, getRect, elementExists, forEachWindowSize, stubNative, withMockTimers,
} from "./framework"
import { voiceEngine } from "./test-helpers/voiceEngine"
import { REAL_SPEECH, useRealSpeech } from "./test-helpers/realSpeech"

/** The first 14 s of scripts/voice-talk-bench's talk, a made voice (Kokoro am_michael). */
const TALK_WAV = repoPath("js/tests/fixtures/voice/talk-three-thoughts.wav")
/** Two holds as results (src/core/voice/README.md). */
const TEST_VOICE = repoPath("js/tests/fixtures/voice/two-holds.voice.json")
/** TALK_WAV's first thought is over, ms. */
const FIRST_END = 9000

let tool = "pointer"
let boardFile: string | undefined
let params: Record<string, unknown> = {}

function mountBoard(): void {
    const node = createGraphNode({ type: "image", id: "pair-1", x: 500, y: 80 })
    node.label = "Well, left"
    mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [node], connections: [] }} />)
    advanceFrames(2)
    setVoiceHost({
        getBoard: () => ({ name: "Pairs", target: "4120/w1", windowId: "w1", file: boardFile, doc: "0" }),
        getViewport: () => null,
        getSelection: () => [],
        getTool: () => tool,
        getGraph: () => ({ nodes: [{ id: node.id, type: node.type, label: node.label, x: node.x, y: node.y }], connections: [] }),
        getParams: () => ({ [node.id]: { ...params } }),
        subscribeEdits: () => () => {},
    })
}


function cliServer() {
    const refs: MCPAppRefs = {
        getGraph: () => ({ nodes: [], connections: [] }), getDocumentName: () => "Pairs", getFilePath: () => null, getIsDirty: () => false,
        dispatchAction: () => {}, getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {}, setBlockingAssetLoads: () => {}, encodeThumbnail: () => undefined },
        undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
    }
    return createMCPServer(createMCPContext(refs))
}

let calls = 0
/** `magerie voice` as an agent's shell makes it: the line it exits with. */
function listen(server: ReturnType<typeof cliServer>, name = "Builder"): Promise<string> {
    return handleCliRequest(server, JSON.stringify({ op: "voice", listener: `sh-${++calls}`, name, folder: "site", wait: 30 }), { initialized: false }).then((r) => r.body)
}

function read(server: ReturnType<typeof cliServer>, which: string): Promise<{ status: number; body: string }> {
    return handleCliRequest(server, JSON.stringify({ op: "voice", read: which }), { initialized: false }).then((r) => ({ status: r.status, body: r.body }))
}

const line = (n: number) => `Voice note ${n} on board "Pairs" is ready: magerie voice --target 4120/w1 --read ${n}`

function startTalk(): void {
    openVoicePanel()
    expect(startVoiceNote()).toBe(true)
    advanceFrames(1)
}

function clean(): void {
    boardFile = undefined
    closeVoicePanel()
    setVoiceHost(null)
    resetVoiceDelivery()
    _dropVoiceNotesForTests()
    tool = "pointer"
    params = {}
}

// Voice Notes runs in a dev build only; the stubs make any Mac able.
describeIf(typeof magerie.voice !== "undefined" && magerie.isDevBuild, "a talk", () => {
    beforeEach(() => {
        resetVoiceDelivery()
        stubNative(magerie.voice, "mics", () => [])
    })
    afterEach(clean)

    test("opened once, and each hold goes as the key is let go, in order, with no other press", async () => {
        const mic = voiceEngine()
        expect(voiceNotesRun()).toBe(true)
        mountBoard()
        const server = cliServer()
        click("voice-notes-open")
        advanceFrames(2)
        expect(getVoiceState().phase).toBe("listening")
        auditLayout("voice-notes-panel")
        const first = listen(server)
        mic.say("pick the left one", 800)
        expect(await first).toBe(line(1))
        expect((await read(server, "1")).body).toContain("pick the left one")

        const second = listen(server)
        mic.say("next pair", 2000)
        expect(await second).toBe(line(2))
        const note = (await read(server, "2")).body
        expect(note).toContain("Part of a talk: it goes on from note 1.")
        expect(note).toContain("next pair")
        expect(note).not.toContain("left one")
        expect(getVoiceState().phase).toBe("listening")
        advanceFrames(2)
        expect(getText("voice-notes-note-1")).toBe("pick the left one  read by Builder")
        expect(getText("voice-notes-note-2")).toBe("next pair  read by Builder")
        auditLayout("voice-notes-panel")
        expectElement("voice-notes-flow").toBeInsideOf("voice-notes-panel")
    })

    test("the engine hangs after Stop: the words that came are a note, the panel says so and records again, and its X closes", () => {
        withMockTimers((timers) => {
            const mic = voiceEngine()
            let cancels = 0
            stubNative(magerie.voice, "stop", () => {})
            stubNative(magerie.voice, "cancel", () => { cancels++ })
            mountBoard()
            openVoicePanel()
            startTalk()
            mic.down()
            mic.speak("make it red")
            stopVoiceNote()
            advanceFrames(2)
            expect(getVoiceState().phase).toBe("stopping")
            // Each result while it waits starts the 10 s again: the timer before it is gone, a new one is there.
            const waits = () => timers.list().filter((t) => t.delay === 10_000).map((t) => t.id)
            const seen = [waits()]
            for (let k = 0; k < 3; k++) {
                mic.level(100, 0.001)
                seen.push(waits())
            }
            expect(seen.map((w) => w.length)).toEqual([1, 1, 1, 1])
            expect(new Set(seen.map((w) => w[0])).size).toBe(4)
            timers.fireUpTo(10_000)
            advanceFrames(2)
            expect(cancels).toBe(1)
            expect(getVoiceState().phase).toBe("ready")
            expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["make it red"])
            expectElement("voice-notes-status").toBeVisible()
            expect(getText("voice-notes-status")).toBe("The last words did not come.")
            expectElement("voice-notes-status").toBeInsideOf("voice-notes-panel")
            auditLayout("voice-notes-panel")

            startTalk()
            expect(getVoiceState().error).toBe("")
            click("voice-notes-close")
            advanceFrames(2)
            expect(getVoiceState().phase).toBe("stopping")
            timers.fireUpTo(10_000)
            advanceFrames(2)
            expect(getVoiceState().phase).toBe("off")
            expect(waits()).toEqual([])
        })
    })

    test("talk without the key, and a hold with only a hmm in it, send nothing", () => {
        const mic = voiceEngine()
        mountBoard()
        startTalk()
        mic.quiet(3000)
        mic.speak("the roof is much heavier here")
        mic.quiet(3000)
        mic.say("Hmm.", 300)
        expect(getVoiceState().nothing).toBe(true)
        stopVoiceNote()
        expect(getVoiceState().phase).toBe("ready")
        expect(getVoiceState().pieces).toEqual([])
    })

    test("while the agent works, notes wait in order; its next listen takes them all in one line and one read", async () => {
        const mic = voiceEngine()
        mountBoard()
        const server = cliServer()
        const first = listen(server)
        startTalk()
        mic.say("make the well bigger", 2000)
        expect(await first).toBe(line(1))
        mic.say("the rope too", 2000)
        mic.say("keep the stones", 2000)
        advanceFrames(2)
        expect(getVoiceState().waiting).toBe(2)
        expect(getText("voice-notes-status")).toBe("Builder has your last note. 2 notes wait for it.")
        expect(getText("voice-notes-note-3")).toBe("keep the stones  waits for Builder")
        expect(await listen(server)).toBe('Voice notes 2 and 3 on board "Pairs" are ready, in order: magerie voice --target 4120/w1 --read 2,3')
        const both = (await read(server, "2,3")).body
        expect(both.indexOf("the rope too")).toBeGreaterThan(0)
        expect(both.indexOf("keep the stones")).toBeGreaterThan(both.indexOf("the rope too"))
        advanceFrames(2)
        expect(getText("voice-notes-note-3")).toBe("keep the stones  read by Builder")
        // One it was never given stays unread to it, said as such.
        expect((await read(server, "8,9")).status).toBe(422)
    })

    test("a stroke goes with the words said then, and in no other piece; a change made meanwhile too", async () => {
        const mic = voiceEngine()
        mountBoard()
        const server = cliServer()
        void listen(server)
        startTalk()
        tool = "laser"
        const r = getRect("node-pair-1")
        const at = (dx: number, dy: number) => ({ x: r.x + dx, y: r.y + dy, containerX: r.x + dx, containerY: r.y + dy })
        mic.down()
        mic.speak("look at")
        voicePointerDown({ ...at(30, 40), button: 0 })
        voicePointerMove({ ...at(90, 42), buttons: 1 })
        voicePointerMove({ ...at(90, 42), buttons: 0 })
        params = { scale: 2 }
        mic.speak("this edge")
        mic.up()
        mic.say("next pair", 2000)
        expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["look at this edge", "next pair"])
        const one = readVoiceNote(1)!
        expect(one).toContain("this[1] edge")
        expect(one).toContain("underlined with the laser on image node \"Well, left\"")
        expect(one).toContain("scale")
        const track = voiceNoteTrack(1)!
        expect(track.laser.length).toBe(1)
        // On the note's own clock: the stroke is where the word is.
        expect(Math.abs(track.laser[0].t - track.words.find((w) => w.w === "this")!.t0)).toBeLessThan(400)
        const two = readVoiceNote(2)!
        expect(two).not.toContain("laser on")
        expect(two).not.toContain("scale")
        expect(voiceNoteTrack(2)!.laser).toEqual([])
    })

    test("another pick mid-way takes the next piece; what waits for an agent at work stays its own", async () => {
        const mic = voiceEngine()
        mountBoard()
        const server = cliServer()
        const builder = listen(server, "Builder")
        startTalk()
        mic.say("the first pair", 2000)
        expect(await builder).toBe(line(1))
        mic.say("the second pair", 2000)
        const painter = listen(server, "Painter")
        await Promise.resolve()
        pickVoiceAgent(voiceAgents().find((a) => a.name === "Painter")!.id)
        mic.say("the third pair", 2000)
        expect(await painter).toBe(line(3))
        expect(await listen(server, "Builder")).toBe(line(2))
    })

    test("no agent yet: the pieces wait, and the first to listen gets them all", async () => {
        const mic = voiceEngine()
        mountBoard()
        const server = cliServer()
        startTalk()
        mic.say("the first pair", 2000)
        mic.say("the second pair", 2000)
        advanceFrames(2)
        expect(getText("voice-notes-status")).toBe("2 notes wait for an agent to listen.")
        expect(await listen(server)).toBe('Voice notes 1 and 2 on board "Pairs" are ready, in order: magerie voice --target 4120/w1 --read 1,2')
    })

    test("no agent for over a minute: the old notes are offered, to send or delete, and only the one just made goes by itself", async () => {
        const base = Date.now()
        let wall = 0
        stubNative(Date, "now", () => base + wall)
        const mic = voiceEngine((ms) => { wall += ms })
        mountBoard()
        const server = cliServer()
        startTalk()
        mic.say("the first pair", 2000)
        mic.say("the second pair", 2000)
        mic.quiet(61000)
        mic.say("the third pair", 2000)
        expect(await listen(server)).toBe(line(3))
        advanceFrames(2)
        expect(getVoiceState().pieces.map((p) => p.n)).toEqual([3])
        expect(getText("voice-notes-left-title")).toBe("2 notes from before were not read")
        auditLayout("voice-notes-panel")
        click("voice-notes-left-0-send")
        advanceFrames(2)
        // The status takes one row, then two: the Delete aimed at stays where it is.
        const at = getRect("voice-notes-left-0-delete").y
        const statuses: number[] = []
        const still = () => {
            advanceFrames(2)
            statuses.push(elementExists("voice-notes-status") ? getRect("voice-notes-status").height : 0)
            expect(getRect("voice-notes-left-0-delete").y).toBe(at)
        }
        still()
        expect(await listen(server)).toBe(line(1))
        still()
        expect((await read(server, "1")).body).toContain("the first pair")
        expect(getText("voice-notes-left-0")).toBe("the second pair")
        still()
        expect(new Set(statuses).size).toBeGreaterThan(1)
        click("voice-notes-left-0-delete")
        advanceFrames(2)
        expect(elementExists("voice-notes-left-title")).toBe(false)
        expect(voicePokesWaiting("")).toBe(0)
    })

    test("folded with no agent, the bar says the notes wait, whole in the smallest window and a wide one", () => {
        const mic = voiceEngine()
        mountBoard()
        startTalk()
        foldVoicePanel(true)
        advanceFrames(2)
        const whole = (words: string) => forEachWindowSize([[400, 300], [1440, 900]], (width) => {
            expect(getText("voice-notes-bar-line")).toBe(words)
            expectElement("voice-notes-bar-line").toNotBeTruncated()
            expectElement("voice-notes-bar-line").toBeInsideOf("voice-notes-bar")
            const bar = getRect("voice-notes-bar")!
            expect(bar.x + bar.width).toBeLessThan(width)
            expectElement("voice-notes-bar-line").toMeetWCAG("AA")
        })
        whole("No agent is listening.")
        mic.say("the first pair", 2000)
        advanceFrames(2)
        whole("No agent is listening. 1 note waits.")
        mic.say("the second pair", 2000)
        advanceFrames(2)
        whole("No agent is listening. 2 notes wait.")
    })

    test("the transcriber fails while the key is held: what it had goes, and the panel says why", async () => {
        const mic = voiceEngine()
        mountBoard()
        const server = cliServer()
        const first = listen(server)
        startTalk()
        mic.down()
        mic.speak("the forge")
        mic.error("The microphone went away. Close this and open it again.")
        expect(await first).toBe(line(1))
        advanceFrames(2)
        expect(getVoiceState().phase).toBe("ready")
        expect(getText("voice-notes-status")).toBe("The microphone went away. Close this and open it again.")
    })

    test("notes left unread when the board closed wait in the panel, each with Send and Delete; the bar says when the agent is gone", async () => {
        const mic = voiceEngine()
        boardFile = magerie.fs.join(magerie.fs.tempDir, "voice-panel-left.mage")
        magerie.fs.writeFile(boardFile, "x")
        mountBoard()
        startTalk()
        for (const words of ["delete the left one", "keep the right one"]) mic.say(words, 2500)
        closeVoicePanel()
        resetVoiceDelivery()
        _forgetVoiceNotesForTests()
        const server = cliServer()
        const got = listen(server)
        await settle("the agent listens", () => voiceAgents().length === 1)
        openVoicePanel()
        advanceFrames(2)
        expect(voiceAgents().length).toBe(1)
        auditLayout("voice-notes-panel")
        expect(getText("voice-notes-left-title")).toBe("2 notes from before were not read")
        for (const id of ["voice-notes-left-title", "voice-notes-left-0"]) expectElement(id).toMeetWCAG("AA")
        for (const id of ["voice-notes-left-0-send", "voice-notes-left-0-delete", "voice-notes-agent-toggle"]) expectElement(id).toBeInsideOf("voice-notes-panel")
        click("voice-notes-left-0-delete")
        advanceFrames(2)
        expect(getText("voice-notes-left-0")).toBe("keep the right one")
        click("voice-notes-left-0-send")
        advanceFrames(2)
        expect(elementExists("voice-notes-left-title")).toBe(false)
        expect(await got).toContain("Voice note 1 ")
        expect((await read(server, "1")).body).toContain("keep the right one")

        const again = listen(server)
        await settle("the agent listens", () => voiceAgents().length === 1)
        expect(startVoiceNote()).toBe(true)
        advanceFrames(2)
        click("voice-notes-fold")
        expect(leaveVoice("", "Builder")).toBe(1)
        await again
        advanceFrames(2)
        expect(getText("voice-notes-bar-line")).toBe("Builder is not listening.")
        // Opened again: no other to pick, so no list, but what to say to have one.
        click("voice-notes-unfold")
        advanceFrames(2)
        expect(getText("voice-notes-status")).toBe("Builder is not listening.")
        expect(elementExists("voice-notes-agent-toggle")).toBe(false)
        expectElement("voice-notes-to").toBeInsideOf("voice-notes-panel")
        expectElement("voice-notes-to").toMeetWCAG("AA")
        expect(auditLayout("voice-notes-panel").filter((i) => i.severity === "error")).toHaveLength(0)
    })

    test("sixty pieces no agent has read yet are all still there to read", async () => {
        const mic = voiceEngine()
        mountBoard()
        const server = cliServer()
        startTalk()
        for (let i = 1; i <= 60; i++) mic.say(`pair number ${i}`, 2000)
        const got = await listen(server)
        expect(got.endsWith(`--read ${Array.from({ length: 60 }, (_, i) => i + 1).join(",")}`)).toBe(true)
        const all = (await read(server, got.split("--read ")[1])).body
        for (const i of [1, 30, 60]) expect(all).toContain(`pair number ${i}\n`)
        expect(all.split("Track: ").length).toBe(2)
    })
})

describeIf(typeof magerie.voice !== "undefined" && magerie.isDevBuild, "a talk through the test voice", () => {
    beforeEach(() => {
        resetVoiceDelivery()
        stubNative(magerie.voice, "mics", () => [])
    })
    afterEach(() => {
        clean()
        // The test voice stays until the next start. This one fails or finds no
        // file, opens no mic, and later files see this machine's own engine again.
        if (!REAL_SPEECH) {
            magerie.voice.start({ wavPath: "none.wav" }, () => {})
            magerie.voice.cancel()
        }
    })

    const hold = async (ms: number) => {
        expect(beginHold(holdMayBegin())).toBe(true)
        const from = magerie.voice.nowMs()
        await settle("the hold is long enough", () => magerie.voice.nowMs() - from >= ms, { budgetMs: 8000 })
        endHold()
    }

    test("a word with no length, and a sentence that ends in a pause: each hold goes whole, though let go before its last words are out", async () => {
        expect(magerie.fs.exists(TEST_VOICE)).toBe(true)
        mountBoard()
        const server = cliServer()
        openVoicePanel()
        expect(startVoiceNote({ scriptPath: TEST_VOICE })).toBe(true)
        const r = getRect("node-pair-1")!
        const at = { x: r.x + 40, y: r.y + 60, containerX: r.x + 40, containerY: r.y + 60 }
        const said = hold(950)
        await settle("the word is said", () => magerie.voice.nowMs() >= 500, { budgetMs: 8000 })
        voicePointerDown({ ...at, button: 0 })
        voicePointerMove({ ...at, buttons: 0 })
        await said
        await settle("the first note", () => getVoiceState().pieces.length === 1, { budgetMs: 8000 })
        await hold(1150)
        await settle("the second note", () => getVoiceState().pieces.length === 2, { budgetMs: 8000 })
        expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["pick this one", "and make it. red"])
        expect((await read(server, "1")).body).toContain("pick this one[1]")
        stopVoiceNote()
        await settle("the talk ended", () => getVoiceState().phase === "ready", { budgetMs: 8000 })
    })

    test("it runs where the machine has no engine, and a plain start there still says why not", async () => {
        mountBoard()
        stubNative(magerie.voice, "availability", () => "No engine here.")
        expect(startVoiceNote()).toBe(false)
        expect(getVoiceState().unavailable).toBe("No engine here.")
        expect(startVoiceNote({ scriptPath: TEST_VOICE })).toBe(true)
        expect(getVoiceState().phase).toBe("listening")
        expect(getVoiceState().unavailable).toBe("")
        stopVoiceNote()
        await settle("the talk ended", () => getVoiceState().phase === "ready", { budgetMs: 8000 })
    })

    test("once its talk ends, the engine asked about is the machine's own again", async () => {
        const own = [magerie.voice.needsModel(), magerie.voice.availability()]
        mountBoard()
        expect(startVoiceNote({ scriptPath: TEST_VOICE })).toBe(true)
        stopVoiceNote()
        await settle("the talk ended", () => getVoiceState().phase === "ready", { budgetMs: 8000 })
        expect([magerie.voice.needsModel(), magerie.voice.availability()]).toEqual(own)
    })

    test("a file that is not one says so in the panel", async () => {
        mountBoard()
        openVoicePanel()
        expect(startVoiceNote({ scriptPath: TALK_WAV })).toBe(true)
        await settle("the error", () => getVoiceState().error !== "", { budgetMs: 8000 })
        expect(getVoiceState().error).toContain("The test voice ")
    })

    test("another window cancels and closes: the talk that runs here goes on", async () => {
        mountBoard()
        openVoicePanel()
        expect(startVoiceNote({ scriptPath: TEST_VOICE })).toBe(true)
        advanceFrames(2)
        expect(magerie._cancelVoiceInOtherRuntimeForTests()).toBe(true)
        await hold(950)
        await settle("the first note", () => getVoiceState().pieces.length === 1, { budgetMs: 8000 })
        expect(getVoiceState().pieces[0].text).toBe("pick this one")
        expect(getVoiceState().phase).toBe("listening")
        // The engine is still this talk's: no other may start beside it.
        expect(magerie.voice.start({ scriptPath: TEST_VOICE }, () => {})).toBe(false)
    })

    test("closed as its last word is on the way: that word does not end the next talk", async () => {
        mountBoard()
        openVoicePanel()
        expect(startVoiceNote({ scriptPath: TEST_VOICE })).toBe(true)
        advanceFrames(2)
        stopVoiceNote()
        // The engine's "done" comes from its own thread and waits for the next frame: none runs here.
        const from = magerie.voice.nowMs()
        while (magerie.voice.nowMs() - from < 300);
        expect(getVoiceState().phase).toBe("stopping")
        closeVoicePanel()
        openVoicePanel()
        expect(startVoiceNote({ scriptPath: TEST_VOICE })).toBe(true)
        // Only the app's own frames hand the engine's results out: advanceFrames would leave them queued.
        await settle("the app's frames ran", () => magerie.voice.nowMs() > 400, { budgetMs: 8000 })
        expect(getVoiceState().phase).toBe("listening")
        // The talk that runs is the panel's own: it ends it, and the engine is free.
        closeVoicePanel()
        expect(startVoiceNote({ scriptPath: TEST_VOICE })).toBe(true)
    })
})

describeIf(REAL_SPEECH && magerie.isDevBuild, "a talk through the real transcriber", () => {
    beforeEach(() => {
        resetVoiceDelivery()
    })
    afterEach(clean)

    test("a hold with a breath, two pauses and an um in it comes whole, the next one on its own", async () => {
        expect(magerie.fs.exists(TALK_WAV)).toBe(true)
        useRealSpeech()
        mountBoard()
        const server = cliServer()
        const first = listen(server)
        openVoicePanel()
        expect(startVoiceNote({ wavPath: TALK_WAV, realtime: true, listening: true })).toBe(true)
        expect(beginHold(0)).toBe(true)
        await settle("the first thought is said", () => magerie.voice.nowMs() >= FIRST_END, { budgetMs: 16000 })
        endHold()
        await settle("the first note", () => getVoiceState().pieces.length > 0, { budgetMs: 16000 })
        expect(await first).toBe(line(1))
        const one = (await read(server, "1")).body.toLowerCase()
        expect(one).toContain("left one looks better")
        expect(one).toContain("bulkier")
        expect(one).not.toContain("pick that")
        expect(beginHold(holdMayBegin())).toBe(true)
        await settle("the file played", () => magerie.voice.nowMs() >= 14_100, { budgetMs: 16000 })
        endHold()
        stopVoiceNote()
        await settle("the talk ended", () => getVoiceState().phase === "ready", { budgetMs: 8000 })
        expect(getVoiceState().pieces.length).toBe(2)
        expect(getVoiceState().pieces[1].text.toLowerCase()).toContain("pick that one")
    })
}, { platformGated: magerie.platform === "windows" && !REAL_SPEECH })
