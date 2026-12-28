// Voice Notes end to end (docs/design/voice-notes.md section 10.3), windowless:
// the mic button fades in at the bottom-left corner; a
// spoken line ("Make this one brighter.", made with `say`, 16 kHz) goes
// through the real Mac transcriber at real-time pace in place of the mic, a
// node is clicked while "this" is said, and letting go of the key keeps the
// note in the app (no node on the board) and pokes the agent picked, waiting
// in `magerie voice` (the /cli voice op), with the line that reads the whole
// note. Only that line needs a real transcriber (test-helpers/realSpeech.ts).

import React from "react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode } from "../src/node-graph"
import type { GraphCommandBridge } from "../src/node-graph"
import {
    setVoiceHost, startVoiceNote, getVoiceState, openVoicePanel, closeVoicePanel, resetVoiceDelivery, voiceAgents, pickVoiceAgent,
    beginHold, endHold, stopVoiceNote,
} from "../src/voice"
import { _setVoiceNotesForCustomersForTests, _setVoiceSkillHomeForTests, _dropVoiceNotesForTests } from "../src/voice/testing"
import { createMCPContext, createMCPServer, handleCliRequest } from "../src/mcp"
import { nodeRegistry } from "../src/nodes"
import type { MCPAppRefs } from "../src/mcp"
import {
    describe, describeIf, test, expect, afterEach, mountTestHarness, click, expectElement, auditLayout, settle, advanceFrames,
    getText, repoPath, hoverAt, stubNative, getComputedLayout, getRect,
} from "./framework"
import { voiceEngine } from "./test-helpers/voiceEngine"
import { REAL_SPEECH, useRealSpeech } from "./test-helpers/realSpeech"

const VOICE = typeof magerie.voice !== "undefined" && magerie.isDevBuild
const WAV = repoPath("js/tests/fixtures/voice/this-one-brighter.wav")
/** "this" starts 1.02 s in (the transcriber's final on the file). */
const THIS_MS = 1020
/** The line an agent is woken with: the first note of the window. */
const pokeFor = (n: number) => `Voice note ${n} on board "Voice test" is ready: magerie voice --target 4120/w1 --read ${n}`
const POKE = pokeFor(1)

let homeSeq = 0
let home = ""
/** A home folder of the test's own with these agents' folders in it: the
 *  person's ~/.claude and ~/.codex are never read or written. */
function freshHome(agents: (".claude" | ".codex")[]): string {
    if (home) magerie.fs.deleteRecursive(home)
    home = magerie.fs.join(magerie.fs.tempDir, `voice-skill-home-${Date.now()}-${++homeSeq}`)
    expect(magerie.fs.mkdir(home, true).ok).toBe(true)
    for (const a of agents) expect(magerie.fs.mkdir(magerie.fs.join(home, a), true).ok).toBe(true)
    _setVoiceSkillHomeForTests(home)
    return home
}

function dropHome(): void {
    _setVoiceSkillHomeForTests(null)
    if (home) magerie.fs.deleteRecursive(home)
    home = ""
}

function mountBoard(): { node: string } {
    const node = createGraphNode({ type: "levels", id: "levels-1", x: 600, y: 60 })
    node.label = "Levels"
    let bridge: GraphCommandBridge | null = null
    resetVoiceDelivery()
    if (!home) freshHome([".claude"])
    mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [node], connections: [] }} onBridgeReady={(b) => { bridge = b }} />)
    advanceFrames(2)
    setVoiceHost({
        getBoard: () => ({ name: "Voice test", target: "4120/w1", windowId: "w1" }),
        getViewport: () => bridge?.getViewport() ?? null,
        getSelection: () => bridge?.getSelectedNodeIds() ?? [],
        getTool: () => "pointer",
        getGraph: () => ({ nodes: [{ id: node.id, type: node.type, label: "Levels", x: node.x, y: node.y, width: node.width, height: node.height }], connections: [] }),
        getParams: () => ({ [node.id]: { ...node.params } }),
        subscribeEdits: () => () => {},
    })
    return { node: node.id }
}

/** The app's /cli, as the `magerie` script reaches it. */
function cliServer() {
    const refs: MCPAppRefs = {
        getGraph: () => ({ nodes: [], connections: [] }), getDocumentName: () => "Voice test", getFilePath: () => null, getIsDirty: () => false,
        dispatchAction: () => {}, getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {}, setBlockingAssetLoads: () => {}, encodeThumbnail: () => undefined },
        undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
    }
    return createMCPServer(createMCPContext(refs))
}

const listen = (listener: string, name: string) =>
    handleCliRequest(cliServer(), JSON.stringify({ op: "voice", listener, name, wait: 30 }), { initialized: false })
const leave = (name: string) => handleCliRequest(cliServer(), JSON.stringify({ op: "voice", leave: true, name }), { initialized: false })
const readNote = (n: string) => handleCliRequest(cliServer(), JSON.stringify({ op: "voice", read: n }), { initialized: false })

/** The file said in one hold, clicking `node` as "this" is said. */
async function sayClickingAt(node: string): Promise<void> {
    await sayFile(WAV, 2700, async () => {
        await settle("the word's time", () => magerie.voice.nowMs() >= THIS_MS - 50, { budgetMs: 4000 })
        click(`node-title-${node}`)
    })
}

/** The file in place of the mic, the key held from its start to `endMs`. */
async function sayFile(wav: string, endMs: number, during: () => Promise<void> = async () => {}): Promise<void> {
    const notes = getVoiceState().pieces.length
    expect(startVoiceNote({ wavPath: wav, realtime: true, listening: true })).toBe(true)
    expect(beginHold(0)).toBe(true)
    advanceFrames(1)
    await during()
    await settle("the file played", () => magerie.voice.nowMs() >= endMs, { budgetMs: 6000 })
    endHold()
    await settle("the note goes", () => getVoiceState().pieces.length === notes + 1, { budgetMs: 8000 })
    stopVoiceNote()
    await settle("the mic is off", () => getVoiceState().phase === "ready", { budgetMs: 8000 })
    advanceFrames(2)
}

function clean(): void {
    closeVoicePanel()
    setVoiceHost(null)
    resetVoiceDelivery()
    _dropVoiceNotesForTests()
    dropHome()
}

describeIf(REAL_SPEECH, "voice notes: hold, point, let go", () => {
    afterEach(clean)

    test("the corner button fades in near it; a hold adds no node and goes to the agent picked, who reads the whole note", async () => {
        expect(magerie.fs.exists(WAV)).toBe(true)
        useRealSpeech()
        const { node } = mountBoard()

        // Far from the corner the button is clear; near it, it shows.
        const button = getRect("voice-notes-button")
        expect(button.x).toBeLessThan(40)
        hoverAt(600, 100)
        advanceFrames(2)
        expect(getComputedLayout("voice-notes-button").opacity).toBe(0)
        hoverAt(button.x + button.width + 20, button.y - 20)
        advanceFrames(12)
        expect(getComputedLayout("voice-notes-button").opacity).toBe(1)
        expectElement("voice-notes-button").toBeVisible()

        // Two agents listen; the second is picked.
        const first = listen("sh-1", "Claude Code: other")
        const call = listen("sh-2", "Claude Code: board")
        expect(voiceAgents().map((a) => a.name)).toEqual(["Claude Code: other", "Claude Code: board"])
        // The button itself opens the mic too, which no test may: the panel alone.
        openVoicePanel()
        advanceFrames(2)
        expectElement("voice-notes-panel").toBeVisible()
        expect(getRect("voice-notes-panel").x).toBeLessThan(40)
        pickVoiceAgent("sh-2")

        await sayClickingAt(node)
        expect((await call).body).toBe(POKE)
        const piece = getVoiceState().pieces[0]
        expect([piece.n, piece.to]).toEqual([1, "Claude Code: board"])

        // The panel shows the words, with what "this one" was named in them.
        expect(getText("voice-notes-note-1")).toContain("Make this one (Levels) brighter.")
        expectElement("voice-notes-note-1").toBeInsideOf("voice-notes-flow")
        expectElement("voice-notes-flow").toBeInsideOf("voice-notes-panel")
        expectElement("voice-notes-agent-toggle").toBeInsideOf("voice-notes-panel")
        expect(auditLayout("voice-notes-panel").filter((i) => i.severity === "error")).toHaveLength(0)
        resetVoiceDelivery()
        expect((await first).body).toBe("")

        // The poke's command reads the whole note: the words, the marks, the timed data.
        const read = await readNote("1")
        expect(read.status).toBe(200)
        const [head, ...rest] = read.body.split("\n\n")
        expect(head.startsWith(`Voice note 1, board "Voice test", recorded `)).toBe(true)
        expect(rest[0]).toBe("Make this one[1] brighter.")
        // Each engine times it a little differently: the Mac's 1.02 s, Windows' 0.91; the sound begins at 0.95.
        const at = /\[1\] "this one" at 0:(\d\d\.\d\d):/.exec(rest[1])
        expect(Math.abs(Number(at?.[1]) * 1000 - THIS_MS)).toBeLessThan(300)
        expect(rest[1]).toContain(`clicked levels node "Levels" \`${node}\``)
        expect(rest[1].startsWith("Pointed at, Magerie's guess")).toBe(true)
        // No raw data in the note: the track holds it, as JSON on request.
        expect(read.body).not.toContain("{")
        expect(read.body).toContain("magerie voice --target 4120/w1 --read 1 --track track.json")
        const track = await handleCliRequest(cliServer(), JSON.stringify({ op: "voice", read: "1", track: true }), { initialized: false })
        const data = JSON.parse(track.body)
        expect(data.marks[0].node).toBe(node)
        expect(Math.abs(data.marks[0].t - THIS_MS)).toBeLessThan(300)
        expect(data.words.length).toBeGreaterThan(2)
        expect(data.cursor.some((c: { node?: string }) => c.node === node)).toBe(true)
        // A number this window never had is an error the agent can read.
        const none = await readNote("7")
        expect(none.status).toBe(422)
        expect(none.body).toBe("magerie: no voice note 7 in this window. A note lasts while its board is open.")
    })
}, { platformGated: magerie.platform === "windows" && !REAL_SPEECH })

describeIf(VOICE, "voice notes: agents that come and go", () => {
    afterEach(clean)

    test("an agent that disconnects leaves the list at once; what is said then waits for the next to listen", async () => {
        const mic = voiceEngine()
        freshHome([".claude"])
        mountBoard()
        openVoicePanel()
        expect(startVoiceNote()).toBe(true)
        const call = listen("sh-9", "Aria Mac")
        advanceFrames(1)
        expectElement("voice-notes-agent-toggle").toBeInsideOf("voice-notes-panel")

        // `magerie voice --leave --name`, as the skill's disconnect runs it.
        const left = await leave("Aria Mac")
        expect(left.status).toBe(200)
        expect(left.body).toBe("Disconnected: Aria Mac is off the Voice Notes list.")
        expect((await call).body).toBe("")
        advanceFrames(1)
        expect(voiceAgents()).toEqual([])
        expect(magerie.findElementByTestId("voice-notes-agent-toggle") == null).toBe(true)
        expect(getText("voice-notes-to")).toBe("Tell Claude Code \"connect to Magerie\".")
        expectElement("voice-notes-to").toMeetWCAG("AA")
        expectElement("voice-notes-to").toBeInsideOf("voice-notes-panel")

        mic.say("the left one", 500)
        advanceFrames(2)
        expect(getText("voice-notes-status")).toBe("1 note waits for an agent to listen.")
        expect(auditLayout("voice-notes-panel").filter((i) => i.severity === "error")).toHaveLength(0)
        // Leaving twice, or a name never listed, is not an error.
        const again = await leave("Aria Mac")
        expect(again.status).toBe(200)
        expect(again.body).toBe("Not listed: no agent named Aria Mac was listening.")
        expect((await listen("sh-10", "Builder")).body).toBe(POKE)
    })

    test("the agent picked stays picked: while it works on the note, when it listens again, and when it leaves", async () => {
        const mic = voiceEngine()
        mountBoard()
        openVoicePanel()
        expect(startVoiceNote()).toBe(true)
        const aria = listen("sh-1", "Aria")
        const ui = listen("sh-2", "UI")
        advanceFrames(1)
        // Before any pick, the first listed.
        expect(getVoiceState().agent).toBe("sh-1")
        click("voice-notes-agent-toggle")
        advanceFrames(1)
        click("voice-notes-agent-menu-option-sh-2")
        advanceFrames(1)
        expect(getVoiceState().agent).toBe("sh-2")
        mic.say("the left one", 500)
        expect((await ui).body).toBe(POKE)

        // UI works on the note, off the list: the picker still names UI, not the other.
        advanceFrames(2)
        expect(getVoiceState().agent).toBe("working")
        expect(getVoiceState().picked).toEqual({ name: "UI", state: "working" })
        expect(getText("voice-notes-status")).toBe("UI has your last note. It may be waiting for your OK.")
        expectElement("voice-notes-status").toMeetWCAG("AA")
        expectElement("voice-notes-status").toBeInsideOf("voice-notes-panel")
        click("voice-notes-agent-toggle")
        advanceFrames(1)
        expect(getText("voice-notes-agent-menu-option-working-label")).toBe("UI (has your note)")
        expectElement("voice-notes-agent-menu-option-working").toBeVisible()
        click("voice-notes-agent-toggle")
        advanceFrames(1)

        // A hold while it works waits for UI's next listen, and the other gets nothing.
        mic.say("and the right one", 500)
        advanceFrames(2)
        expect(getText("voice-notes-status")).toBe("UI has your last note. 1 note waits for it.")
        expect((await listen("sh-3", "UI")).body).toBe(pokeFor(2))
        expect((await readNote("2")).body).toContain("and the right one")

        // UI listens again under a new id: still picked, and the next hold is its.
        const again = listen("sh-4", "UI")
        expect([getVoiceState().agent, getVoiceState().picked]).toEqual(["sh-4", null])
        mic.say("now the roof", 500)
        expect((await again).body).toBe(pokeFor(3))

        // UI disconnects: the panel says so, and nobody is picked in its place.
        await leave("UI")
        advanceFrames(2)
        expect(getVoiceState().agent).toBe("")
        expect(getText("voice-notes-status")).toBe("UI is not listening. Pick another.")
        expectElement("voice-notes-status").toMeetWCAG("AA")
        expect(voiceAgents().map((a) => a.name)).toEqual(["Aria"])
        expect(auditLayout("voice-notes-panel").filter((i) => i.severity === "error")).toHaveLength(0)
        resetVoiceDelivery()
        expect((await aria).body).toBe("")
    })

    /** Claude Code's listen: one name in one folder, told apart by its session and Terminal. */
    const claude = (session: string, terminal = "term-1", folder = "home") =>
        handleCliRequest(cliServer(), JSON.stringify({ op: "voice", listener: `sh-${session}`, name: "Claude Code", folder, session, terminal, wait: 30 }), { initialized: false })
    const quit = (session: string) =>
        handleCliRequest(cliServer(), JSON.stringify({ op: "voice", leave: true, listener: `sh-${session}` }), { initialized: false })

    test("Claude Code quit and started again in its Terminal is still the one picked, and gets the note that waited", async () => {
        const mic = voiceEngine()
        mountBoard()
        openVoicePanel()
        expect(startVoiceNote()).toBe(true)
        const first = claude("one")
        mic.say("the left one", 500)
        expect((await first).body).toBe(POKE)
        expect((await readNote("1")).body).toContain("the left one")
        const idle = claude("one")
        await quit("one")
        expect((await idle).body).toBe("")
        mic.say("and the right one", 500)
        advanceFrames(2)
        expect(getText("voice-notes-status")).toBe("Claude Code is not listening. 1 note waits for it.")

        // The new session: the note that waited, not the one it read.
        expect((await claude("two")).body).toBe(pokeFor(2))
        const back = claude("two")
        advanceFrames(2)
        expect([getVoiceState().agent, getVoiceState().picked]).toEqual(["sh-two", null])
        expect(getVoiceState().waiting).toBe(0)
        mic.say("now the roof", 500)
        expect((await back).body).toBe(pokeFor(3))
    })

    test("no other takes the place of the one that left: one that was there before, in another Terminal or folder, or one of two", async () => {
        const mic = voiceEngine()
        mountBoard()
        openVoicePanel()
        expect(startVoiceNote()).toBe(true)
        const calls = [claude("before")]
        const one = claude("one")
        calls.push(claude("before"))
        advanceFrames(1)
        pickVoiceAgent("sh-one")
        await quit("one")
        expect((await one).body).toBe("")
        calls.push(claude("terminal", "term-2"), claude("folder", "term-1", "site"))
        mic.say("the left one", 500)
        advanceFrames(2)
        expect(voiceAgents().length, "liveness: three listen").toBe(3)
        expect([getVoiceState().agent, getVoiceState().picked?.state]).toEqual(["", "gone"])
        expect(getVoiceState().waiting).toBe(1)
        resetVoiceDelivery()
        for (const c of calls) expect((await c).body).toBe("")
    })

    test("an agent listening: no setup offered, the panel has nothing to ask", async () => {
        voiceEngine()
        freshHome([".claude"])
        mountBoard()
        const call = handleCliRequest(cliServer(), JSON.stringify({ op: "voice", listener: "sh-x", name: "Builder", folder: "site", wait: 30 }), { initialized: false })
        openVoicePanel()
        advanceFrames(2)
        expect(magerie.findElementByTestId("voice-notes-to") == null).toBe(true)
        resetVoiceDelivery()
        expect((await call).body).toBe("")
    })
})

describeIf(magerie.platform === "macos" && REAL_SPEECH, "voice notes: a customer's build on a Mac that can run it", () => {
    test("the mic button, near the pointer", () => {
        stubNative(magerie, "isDevBuild", false)
        _setVoiceNotesForCustomersForTests(true)
        mountBoard()
        dropHome()
        const r = getRect("voice-notes-open")!
        hoverAt(r.x + r.width / 2, r.y + r.height / 2)
        advanceFrames(12)
        expect(getComputedLayout("voice-notes-button").opacity).toBe(1)
        expectElement("voice-notes-open").toBeVisible()
    })
}, { platformGated: magerie.platform === "windows" })

describe("voice notes: a customer's build", () => {
    test("no mic button in a version without Voice Notes, though the engine runs", () => {
        stubNative(magerie, "isDevBuild", false)
        _setVoiceNotesForCustomersForTests(false)
        if (magerie.voice) stubNative(magerie.voice, "availability", () => "")
        mountBoard()
        dropHome()
        // Liveness: the board is up.
        expectElement("node-title-levels-1").toBeVisible()
        expect(magerie.findElementByTestId("voice-notes-open") == null).toBe(true)
    })

    test("no mic button where the engine says it cannot run", () => {
        stubNative(magerie, "isDevBuild", false)
        _setVoiceNotesForCustomersForTests(true)
        if (magerie.voice) stubNative(magerie.voice, "availability", () => "Voice Notes needs macOS 26 or later.")
        mountBoard()
        dropHome()
        // Liveness: the board is up.
        expectElement("node-title-levels-1").toBeVisible()
        expect(magerie.findElementByTestId("voice-notes-open") == null).toBe(true)
    })
})

describe("voice notes: no node", () => {
    test("there is no Voice Note node type: a note never goes on the board", () => {
        expect(nodeRegistry.get("voiceNote")).toBeUndefined()
    })
})
