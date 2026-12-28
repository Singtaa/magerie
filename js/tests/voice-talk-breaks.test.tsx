// Ways a talk by the talk key (docs/design/voice-notes.md section 10.2n) could lose
// a note, send it to the wrong agent, or tell an agent something untrue. No
// window and no microphone: the session and the delivery are the app's own,
// the engine is a script of results on its own clock.

import {
    setVoiceHost, startVoiceNote, stopVoiceNote, getVoiceState, closeVoicePanel, openVoicePanel, resetVoiceDelivery,
    pickVoiceAgent, voiceAgents, readVoiceNote, readVoiceNotes, voicePointerDown, voicePointerMove, waitForVoicePoke, leaveVoice,
    sendLeftVoiceNote, deleteLeftVoiceNote, voiceBoardSaved, voiceBoardRecovered,
} from "../src/voice"
import { _dropVoiceNotesForTests, _forgetVoiceNotesForTests } from "../src/voice/testing"
import { describeIf, test, expect, beforeEach, afterEach, stubNative } from "./framework"
import { voiceEngine } from "./test-helpers/voiceEngine"

interface TestNode { id: string; type: string; label: string; x: number; y: number }

let board: { name: string; file?: string; draft?: boolean; doc?: string; target?: string; level?: string; levelName?: string; nodes: TestNode[]; wires: { id: string; fromNodeId: string; toNodeId: string }[] } = { name: "Pairs", nodes: [], wires: [] }
let edited: ((kind: string) => void) | null = null
/** What Date.now says, ms after the test began. */
let wall = 0

const node = (id: string, label: string): TestNode => ({ id, type: "image", label, x: 0, y: 0 })

function useBoard(): void {
    board = { name: "Pairs", nodes: [node("pair-1", "Well, left"), node("pair-2", "Well, right")], wires: [] }
    setVoiceHost({
        getBoard: () => ({ name: board.name, target: board.target ?? "4120/w1", windowId: "w1", file: board.file, draft: board.draft, doc: board.doc, level: board.level, levelName: board.levelName }),
        getViewport: () => null,
        getSelection: () => [],
        getTool: () => "laser",
        getGraph: () => ({ nodes: board.nodes, connections: board.wires }),
        getParams: () => Object.fromEntries(board.nodes.map((n) => [n.id, { scale: 1 }])),
        subscribeEdits: (listener) => { edited = listener; return () => { edited = null } },
    })
    const base = Date.now()
    wall = 0
    stubNative(Date, "now", () => base + wall)
}

/** The engine; its clock and the wall's run together. */
const engine = () => voiceEngine((ms) => { wall += ms })

let calls = 0
/** One call of an agent's `--listen`, and the line it was answered with so far. */
function listen(name: string, session = ""): { got: () => string | null } {
    let got: string | null = null
    void waitForVoicePoke(`sh-${++calls}`, name, 45_000, "site", session).then((line) => { got = line })
    return { got: () => got }
}

const settled = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

function startTalk(): void {
    openVoicePanel()
    expect(startVoiceNote()).toBe(true)
}

describeIf(typeof magerie.voice !== "undefined", "a talk, tried to break", () => {
    beforeEach(() => {
        resetVoiceDelivery()
    })
    afterEach(() => {
        closeVoicePanel()
        setVoiceHost(null)
        resetVoiceDelivery()
        _dropVoiceNotesForTests()
    })

    // Two Claude Code sessions in one folder both listen as "Claude Code: site".
    test("a note for an agent at work never goes to another agent of the same name and folder", async () => {
        const mic = engine()
        useBoard()
        const picked = listen("Claude Code: site", "session-a")
        startTalk()
        mic.say("make the well bigger", 2000)
        await settled()
        expect(picked.got()).toContain("Voice note 1 ")
        mic.say("the rope too", 2000)
        const other = listen("Claude Code: site", "session-b")
        await settled()
        expect(other.got()).toBe(null)
        const back = listen("Claude Code: site", "session-a")
        await settled()
        expect(back.got()).toContain("Voice note 2 ")
    })

    // The shell was killed (no trap runs on a kill, or on Windows): its call still waits in the app.
    test("a note answered into a dead call comes again, though a newer note was handed on since", async () => {
        const mic = engine()
        useBoard()
        listen("Builder")
        startTalk()
        mic.say("make the well bigger", 2000)
        await settled()
        // The agent never saw note 1. It listens again and gets note 2, and reads that.
        const second = listen("Builder")
        mic.say("the rope too", 2000)
        await settled()
        expect(second.got()).toContain("Voice note 2 ")
        expect(readVoiceNote(2)).toContain("the rope too")
        mic.quiet(90_000)
        const third = listen("Builder")
        await settled()
        expect(third.got()).toContain("--read 1")
        // Once more, not for ever.
        mic.quiet(90_000)
        const fourth = listen("Builder")
        await settled()
        expect(fourth.got()).toBe(null)
    })

    test("a note answered into a dead call goes to the agent the person picks instead", async () => {
        const mic = engine()
        useBoard()
        listen("Builder")
        startTalk()
        mic.say("make the well bigger", 2000)
        await settled()
        leaveVoice("", "Builder")
        const painter = listen("Painter")
        await settled()
        pickVoiceAgent(voiceAgents().find((a) => a.name === "Painter")!.id)
        mic.quiet(90_000)
        await settled()
        expect(painter.got()).toContain("--read 1")
    })

    test("going into a subgraph, or opening another board, is not told as nodes removed and added", async () => {
        const mic = engine()
        useBoard()
        startTalk()
        mic.down()
        mic.speak("look at the well")
        board = { name: "Pairs", level: "group-1", levelName: "Roof", nodes: [node("sub-1", "Noise"), node("sub-2", "Blur"), node("sub-3", "Output")], wires: [{ id: "w", fromNodeId: "sub-1", toNodeId: "sub-2" }] }
        mic.speak("now the inside")
        edited?.("params")
        mic.up()
        stopVoiceNote()
        const text = readVoiceNote(1)!
        expect(text).toContain("now the inside")
        expect(text).not.toContain("removed `pair-1`")
        expect(text).not.toContain("added Noise")
        expect(text).not.toContain("wired Noise")
        expect(text).toContain('went into "Roof"')
    })

    test("a node added while the key is held is told once, one added between two holds is not", async () => {
        const mic = engine()
        useBoard()
        startTalk()
        mic.say("make the well bigger", 1000)
        board = { ...board, nodes: [...board.nodes, node("new-1", "Blur")] }
        edited?.("add-node")
        mic.quiet(1000)
        mic.down()
        board = { ...board, nodes: [...board.nodes, node("new-2", "Levels")] }
        edited?.("add-node")
        mic.speak("the rope too")
        mic.up()
        mic.say("and the bucket", 2000)
        const told = (what: string) => [1, 2, 3].filter((n) => readVoiceNote(n)!.includes(what))
        expect(told("added Levels")).toEqual([2])
        expect(told("added Blur")).toEqual([])
    })

    test("a board saved under a new name is the same board; a change made before leaving a level is told", async () => {
        const mic = engine()
        useBoard()
        board.doc = "0"
        startTalk()
        mic.down()
        mic.speak("make the well bigger")
        board = { ...board, file: "/tmp/Pairs.mage", nodes: [...board.nodes, node("new-1", "Blur")] }
        edited?.("add-node")
        mic.up()
        const text = readVoiceNote(1)!
        expect(text).toContain("added Blur")
        expect(text).not.toContain("went ")
    })

    test("notes nobody read wait on their own board, in order, for the person to send or delete", async () => {
        const mic = engine()
        const file = (name: string) => magerie.fs.join(magerie.fs.tempDir, `voice-left-${name}.mage`)
        for (const name of ["a", "b"]) magerie.fs.writeFile(file(name), "x")
        useBoard()
        board.file = file("a")
        const first = listen("Builder")
        startTalk()
        mic.say("the first pair", 2000)
        await settled()
        expect(first.got()).toContain("Voice note 1 ")
        expect(readVoiceNote(1)).toContain("the first pair")
        mic.say("the second pair", 2000)
        mic.say("the third pair", 2000)
        const reopen = (name: string) => {
            setVoiceHost(null)
            resetVoiceDelivery()
            _forgetVoiceNotesForTests()
            useBoard()
            board.file = file(name)
            openVoicePanel()
        }
        const words = () => getVoiceState().left.map((l) => l.words)
        reopen("b")
        expect(words()).toEqual([])
        reopen("a")
        const again = listen("Builder")
        await settled()
        expect(again.got()).toBe(null)
        expect(words()).toEqual(["the second pair", "the third pair"])
        // Send: to the agent picked, under a number of this window's.
        sendLeftVoiceNote(getVoiceState().left[0].dir)
        await settled()
        expect(again.got()).toContain("Voice note 1 ")
        expect(readVoiceNote(1)).toContain("the second pair")
        expect(words()).toEqual(["the third pair"])
        // Delete: its folder goes from the disk.
        const { dir } = getVoiceState().left[0]
        deleteLeftVoiceNote(dir)
        expect(words()).toEqual([])
        expect(magerie.fs.exists(dir)).toBe(false)
        reopen("a")
        expect(words()).toEqual([])
    })

    test("a save under a new name takes the unread notes along; after a crash the recovered draft has them", async () => {
        const mic = engine()
        const at = (name: string) => magerie.fs.join(magerie.fs.tempDir, `voice-saved-${name}.mage`)
        const [draft, back, saved] = [at("draft"), at("back"), at("saved")]
        for (const path of [draft, back, saved]) magerie.fs.writeFile(path, "x")
        const show = (file: string) => {
            setVoiceHost(null)
            resetVoiceDelivery()
            _forgetVoiceNotesForTests()
            useBoard()
            board.doc = "0"
            board.file = file
            board.draft = file !== saved
            openVoicePanel()
            return getVoiceState().left.map((l) => l.words)
        }
        show(draft)
        startTalk()
        mic.say("the first pair", 2000)
        voiceBoardRecovered(back)
        expect(show(draft)).toEqual([])
        expect(show(back)).toEqual(["the first pair"])
        startTalk()
        mic.say("the second pair", 2000)
        voiceBoardSaved(back, saved)
        expect(show(back)).toEqual([])
        expect(show(saved)).toEqual(["the first pair", "the second pair"])
        // Saved once: another board's recovery does not take them.
        voiceBoardRecovered(back)
        expect(show(back)).toEqual([])
    })

    test("a window still open keeps its unread notes: another one on the same file does not list them", async () => {
        const mic = engine()
        const file = magerie.fs.join(magerie.fs.tempDir, "voice-two-windows.mage")
        magerie.fs.writeFile(file, "x")
        useBoard()
        board.file = file
        startTalk()
        mic.say("the first pair", 2000)
        const run = magerie.fs.join(magerie.fs.agentDir, "run")
        magerie.fs.mkdir(run, true)
        magerie.fs.writeFile(magerie.fs.join(run, "4120.info"), "pid=4120\nwindow=w1 port=1 board=Pairs\n")
        const other = () => {
            setVoiceHost(null)
            _forgetVoiceNotesForTests()
            useBoard()
            board.file = file
            board.target = "4120/w2"
            openVoicePanel()
            return getVoiceState().left.map((l) => l.words)
        }
        expect(other()).toEqual([])
        magerie.fs.deleteRecursive(magerie.fs.join(run, "4120.info"))
        expect(other()).toEqual(["the first pair"])
    })

    // An agent's shell shows about 30,000 characters of a command, the middle left out.
    test("what one --read prints for a busy half hour fits an agent's shell", async () => {
        const mic = engine()
        useBoard()
        const first = listen("Builder")
        startTalk()
        mic.say("start", 2000)
        await settled()
        expect(first.got()).toContain("--read 1")
        const thought = "in this pair the left one is closer to the painting because the roof sits lower and this wall has the right brown so keep it"
        for (let i = 0; i < 60; i++) {
            voicePointerDown({ x: 10, y: 10, containerX: 10, containerY: 10, button: 0 })
            voicePointerMove({ x: 90, y: 12, containerX: 90, containerY: 12, buttons: 1 })
            voicePointerMove({ x: 90, y: 12, containerX: 90, containerY: 12, buttons: 0 })
            mic.say(thought, 2500)
        }
        const next = listen("Builder")
        await settled()
        // Each read fits, and ends with the command for the rest: together they are all of it, in order.
        const seen: number[] = []
        let ask = next.got()!.split("--read ")[1]
        let reads = 0
        while (ask && reads++ < 10) {
            const printed = readVoiceNotes(ask.split(",").map(Number))!
            expect(printed.length).toBeLessThan(30_000)
            seen.push(...[...printed.matchAll(/^Voice note (\d+),/gm)].map((m) => Number(m[1])))
            ask = printed.match(/more, in order.*--read ([\d,]+)$/)?.[1] ?? ""
        }
        // Note 1, handed over long ago and never read, comes with them.
        expect(seen).toEqual(Array.from({ length: 61 }, (_, i) => i + 1))
        expect(reads).toBeGreaterThan(1)
    })
})
