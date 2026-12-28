// Voice Notes' join (docs/design/voice-notes.md section 5) on a recorded
// fixture: Example 1, a recorded take (an Image node clicked, a Levels
// node added, a wire dragged Image to Levels) with Apple's transcriber's word
// times for the narration made for it (scripts/voice-notes-spike, the engine's
// finals on ex1.wav). Also the note's text, its Markdown, and delivery.

import { findMarks, markedText, tokensIn, waitForVoicePoke, sendVoicePoke, voiceAgents, resetVoiceDelivery, leaveVoice, moveVoicePokes, queueVoicePoke, voicePokesWaiting } from "../src/voice"
import type { VoiceAct, VoiceFinal } from "../src/voice"
import { _footnoteForTests as footnote } from "../src/voice/testing"
import { describe, test, expect, beforeEach, afterEach } from "./framework"

const IMAGE = { id: "b4d5b86b-e3f3-4d14-9a5f-1f23885d22dd", type: "image", label: "Image" }
const LEVELS = { id: "a22c056e-2744-48f6-a1d3-21ff7f2ae390", type: "levels", label: "Levels" }

const FINALS: VoiceFinal[] = [
    {
        text: "I want this one brighter.",
        words: [
            { w: "I", t0: 8310, t1: 8460 }, { w: "want", t0: 8700, t1: 8820 }, { w: "this", t0: 8820, t1: 8940 },
            { w: "one", t0: 8940, t1: 9060 }, { w: "brighter.", t0: 9060, t1: 9500 },
        ],
    },
    {
        text: " Use this one, and wire it here.",
        words: [
            { w: "Use", t0: 23810, t1: 24120 }, { w: "this", t0: 24120, t1: 24240 }, { w: "one,", t0: 24240, t1: 24600 },
            { w: "and", t0: 25100, t1: 25200 }, { w: "wire", t0: 25200, t1: 25440 }, { w: "it", t0: 25440, t1: 25560 },
            { w: "here.", t0: 25560, t1: 25900 },
        ],
    },
]
const WORDS = FINALS.flatMap((f) => f.words)

const ACTS: VoiceAct[] = [
    { kind: "click", t: 8960, tEnd: 9050, node: IMAGE, point: { x: 559, y: 443 }, tool: "colorPicker" },
    { kind: "add", t: 23990, tEnd: 23990, node: LEVELS },
    { kind: "wire", t: 25240, tEnd: 26000, from: IMAGE, to: LEVELS, point: { x: 682, y: 440 }, tool: "pointer" },
]

describe("voice notes: the join on Example 1", () => {
    test("each pointing word names the act nearest it on either side", () => {
        const marks = findMarks(WORDS, ACTS, Infinity)
        expect(marks.map((m) => m.phrase)).toEqual(["this one", "this one", "here"])
        expect(marks.map((m) => m.names?.id)).toEqual([IMAGE.id, LEVELS.id, LEVELS.id])
        expect(marks.map((m) => m.act?.kind)).toEqual(["click", "add", "wire"])
        expect(marks.map((m) => m.dt)).toEqual([140, -130, 0])
        expect(marks.every((m) => !m.provisional)).toBe(true)
    })

    test("[^2]: the Levels node added 0.13 s before the word, not the wire drag 1.1 s after", () => {
        const both = findMarks(WORDS, ACTS, Infinity)[1]
        expect(both.names?.label).toBe("Levels")
        // The window after the word alone names the wire's start, the Image
        // node: the case that set the both-sides window.
        const afterOnly = findMarks(WORDS, ACTS, Infinity, 1, { beforeMs: 0 })[1]
        expect(afterOnly.act?.kind).toBe("wire")
        expect(afterOnly.names?.label).toBe("Image")
    })

    test("\"here\" names a wire's drop end, \"this\" its start", () => {
        const words = [{ w: "this", t0: 25300, t1: 25400 }, { w: "goes", t0: 25500, t1: 25600 }, { w: "there", t0: 25700, t1: 25800 }]
        const marks = findMarks(words, [ACTS[2]], Infinity)
        expect(marks.map((m) => m.names?.label)).toEqual(["Image", "Levels"])
    })

    test("\"this here\" is one mark; a word with nothing near says so", () => {
        const words = [{ w: "this", t0: 1000, t1: 1100 }, { w: "here", t0: 1100, t1: 1200 }, { w: "that", t0: 60000, t1: 60100 }]
        const marks = findMarks(words, [{ kind: "click", t: 1300, tEnd: 1350, node: IMAGE }], Infinity)
        expect(marks.map((m) => m.phrase)).toEqual(["this here", "that"])
        expect(marks[1].act).toBe(null)
        expect(footnote(marks[1])).toContain("\"that\" at 1:00.00: nothing pointed at")
    })

    test("a tie goes to the act after the word", () => {
        const words = [{ w: "this", t0: 5000, t1: 5100 }]
        const acts: VoiceAct[] = [
            { kind: "click", t: 4500, tEnd: 4500, node: IMAGE },
            { kind: "click", t: 5500, tEnd: 5500, node: LEVELS },
        ]
        expect(findMarks(words, acts, Infinity)[0].names?.label).toBe("Levels")
    })

    test("a mark is provisional until its window has passed, keyed by its word's time", () => {
        const early = findMarks(WORDS, ACTS.slice(0, 2), 25000)
        expect(early.map((m) => m.provisional)).toEqual([false, true, true])
        // The wire comes: the provisional "here" resolves to it, same mark.
        const later = findMarks(WORDS, ACTS, 29000)
        expect(later[2].t).toBe(early[2].t)
        expect(later[2].act?.kind).toBe("wire")
        expect(later.every((m) => !m.provisional)).toBe(true)
    })
})

describe("voice notes: the note's text and Markdown", () => {
    test("tokens follow each phrase, punctuation kept", () => {
        const text = markedText(FINALS, findMarks(WORDS, ACTS, Infinity))
        expect(text).toBe("I want this one[1] brighter. Use this one[2], and wire it here[3].")
        expect(tokensIn(text)).toEqual([1, 2, 3])
    })

    test("a mark's footnote says its words, its time, the act and the ids", () => {
        const lines = findMarks(WORDS, ACTS, Infinity).map(footnote)
        expect(lines[0]).toBe(`"this one" at 0:08.82: clicked image node "Image" \`${IMAGE.id}\`, 0.1 s after the word. Tool: colorPicker. Board point (559, 443).`)
        expect(lines[1]).toBe(`"this one" at 0:24.12: added levels node "Levels" \`${LEVELS.id}\`, 0.1 s before the word.`)
        expect(lines[2]).toContain("dragged a wire from image node \"Image\"")
        expect(lines[2]).toContain("\"here\" is its drop end, while saying it.")
    })
})

/** Note `n` handed on, and the line its agent gets. */
const poke = (n: number) => ({ note: n, at: Date.now(), board: "Flowers", target: "4120/w1" })
const line = (n: number) => `Voice note ${n} on board "Flowers" is ready: magerie voice --target 4120/w1 --read ${n}`

describe("voice notes: pokes through `magerie voice`", () => {
    beforeEach(() => resetVoiceDelivery())
    afterEach(() => resetVoiceDelivery())

    test("a waiting call is listed by its name; Send pokes it and its call ends", async () => {
        expect(voiceAgents()).toEqual([])
        const pending = waitForVoicePoke("sh-1", "Claude Code: board", 60000)
        expect(voiceAgents()).toEqual([{ id: "sh-1", name: "Claude Code: board", key: "Claude Code: board\n", terminal: "" }])
        expect(sendVoicePoke("sh-1", poke(1))).toBe("sent")
        expect(await pending).toBe(line(1))
        // Its `magerie voice` exits with the poke: not listed until it runs again.
        expect(voiceAgents()).toEqual([])
    })

    test("a --listen loop between two calls is still listed, and a poke sent then waits for its next call", async () => {
        expect(await waitForVoicePoke("sh-2", "Shell: x", 0)).toBe(null)
        expect(voiceAgents().map((a) => a.id)).toEqual(["sh-2"])
        expect(voiceAgents(Date.now() + 6000)).toEqual([])
        resetVoiceDelivery()
        expect(await waitForVoicePoke("sh-2", "Shell: x", 0)).toBe(null)
        expect(sendVoicePoke("sh-2", poke(2))).toBe("sent")
        expect(await waitForVoicePoke("sh-2", "Shell: x", 60000)).toBe(line(2))
    })

    test("Send goes to the agent picked, not the first; two of one name are told apart", async () => {
        const a = waitForVoicePoke("a", "Claude Code: board", 60000)
        const b = waitForVoicePoke("b", "Claude Code: board", 60000)
        expect(voiceAgents().map((x) => x.name)).toEqual(["Claude Code: board", "Claude Code: board (2)"])
        expect(sendVoicePoke("b", poke(3))).toBe("sent")
        expect(await b).toBe(line(3))
        resetVoiceDelivery()
        expect(await a).toBe(null)
    })

    test("a listener that leaves is gone at once: its waiting call ends empty, Send to it says so", async () => {
        const call = waitForVoicePoke("sh-4", "Aria Mac", 60000)
        expect(voiceAgents().map((a) => a.name)).toEqual(["Aria Mac"])
        expect(leaveVoice("sh-4", "")).toBe(1)
        expect(await call).toBe(null)
        expect(voiceAgents()).toEqual([])
        expect(sendVoicePoke("sh-4", poke(4))).toBe("gone")
    })

    test("a call that arrives after its listener left ends at once: not listed, and the note waits for the agent's next listen (#1485)", async () => {
        const call = waitForVoicePoke("sh-41", "Aria Mac", 60000)
        leaveVoice("sh-41", "")
        expect(await call).toBe(null)
        queueVoicePoke("Aria Mac\n", poke(6))
        expect(await waitForVoicePoke("sh-41", "Aria Mac", 60000)).toBe(null)
        expect(voiceAgents()).toEqual([])
        expect(voicePokesWaiting("Aria Mac\n")).toBe(1)
        expect(await waitForVoicePoke("sh-42", "Aria Mac", 60000)).toBe(line(6))
    })

    test("leave by name drops every listener of that name, between calls too; the others stay", async () => {
        const a = waitForVoicePoke("sh-5", "Aria Mac", 60000)
        expect(await waitForVoicePoke("sh-6", "Aria Mac", 0)).toBe(null)
        const other = waitForVoicePoke("sh-7", "Bree Mac", 60000)
        expect(voiceAgents().map((x) => x.name)).toEqual(["Aria Mac", "Aria Mac (2)", "Bree Mac"])
        expect(leaveVoice("", "Aria Mac")).toBe(2)
        expect(await a).toBe(null)
        expect(voiceAgents().map((x) => x.name)).toEqual(["Bree Mac"])
        expect(leaveVoice("", "nobody")).toBe(0)
        resetVoiceDelivery()
        expect(await other).toBe(null)
    })

    test("a listener that left and connects again is listed again, under its name", async () => {
        expect(await waitForVoicePoke("sh-8", "Aria Mac", 0)).toBe(null)
        leaveVoice("sh-8", "")
        expect(voiceAgents()).toEqual([])
        const again = waitForVoicePoke("sh-9", "Aria Mac", 60000)
        expect(voiceAgents()).toEqual([{ id: "sh-9", name: "Aria Mac", key: "Aria Mac\n", terminal: "" }])
        expect(sendVoicePoke("sh-9", poke(5))).toBe("sent")
        expect(await again).toBe(line(5))
    })

    test("two of one name are told apart by folder, then by number; leave by name stays in its folder", async () => {
        const a = waitForVoicePoke("f1", "Builder", 60000, "site")
        const b = waitForVoicePoke("f2", "Builder", 60000, "app")
        const c = waitForVoicePoke("f3", "Builder", 60000, "app")
        const solo = waitForVoicePoke("f4", "Codex: app", 60000, "app")
        expect(voiceAgents().map((x) => x.name)).toEqual(["Builder (site)", "Builder (app)", "Builder (app) (2)", "Codex: app"])
        expect(leaveVoice("", "Builder", "app")).toBe(2)
        expect(await b).toBe(null)
        expect(await c).toBe(null)
        expect(voiceAgents().map((x) => x.name)).toEqual(["Builder", "Codex: app"])
        resetVoiceDelivery()
        expect(await a).toBe(null)
        expect(await solo).toBe(null)
    })

    test("notes sent while the agent works wait in order and come together, in one line, when it listens again", async () => {
        const first = waitForVoicePoke("w1", "Builder", 60000, "site")
        expect(sendVoicePoke("w1", poke(1))).toBe("sent")
        expect(await first).toBe(line(1))
        // It works on note 1: nothing is listed, nothing interrupts it.
        expect(voiceAgents()).toEqual([])
        for (const n of [2, 3, 4]) queueVoicePoke("Builder\nsite", poke(n))
        expect(voicePokesWaiting("Builder\nsite")).toBe(3)
        expect(await waitForVoicePoke("w2", "Builder", 60000, "site"))
            .toBe('Voice notes 2, 3 and 4 on board "Flowers" are ready, in order: magerie voice --target 4120/w1 --read 2,3,4')
        expect(voicePokesWaiting("Builder\nsite")).toBe(0)
        // Taken once.
        expect(await waitForVoicePoke("w3", "Builder", 0, "site")).toBe(null)
    })

    test("what waits for an agent that left goes to another, at once when that one listens", async () => {
        queueVoicePoke("Gone\nsite", poke(7))
        queueVoicePoke("Gone\nsite", poke(8))
        const other = waitForVoicePoke("o1", "Codex: app", 60000, "app")
        moveVoicePokes("Gone\nsite", "Codex: app\napp")
        expect(await other).toBe('Voice notes 7 and 8 on board "Flowers" are ready, in order: magerie voice --target 4120/w1 --read 7,8')
        expect(voicePokesWaiting("Gone\nsite")).toBe(0)
    })

    test("an agent that is gone gets nothing: Send says so", async () => {
        expect(sendVoicePoke("nobody", poke(6))).toBe("gone")
        expect(await waitForVoicePoke("s3", "Shell: y", 20)).toBe(null)
        expect(sendVoicePoke("s3", poke(6))).toBe("sent")
    })
})
