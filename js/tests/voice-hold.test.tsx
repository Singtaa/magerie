// The talk key (docs/design/voice-notes.md section 10.2n), through the OS's own
// key path: held, the words and strokes go to the agent; let go, they go at
// once; everything else is the viewers' and only in the recording; Esc drops a
// hold and reaches nothing else; a tap does what the key always did.

import React, { useState } from "react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { hasPrompt } from "./terminal-shell"
import { View } from "../src/magerie-react"
import { registerUiIcons, TextInput } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import {
    beginHold, cancelHold, findMarks, holdMayBegin, markedText, endHold, endVoiceNotes, setVoiceHost, startVoiceNote, stopVoiceNote, getVoiceState, closeVoicePanel, listenForTalkKey, openVoiceNotes,
    readVoiceNote, resetVoiceDelivery, voicePokesWaiting, waitForVoicePoke, VoiceNotesPanel,
} from "../src/voice"
import { _dropVoiceNotesForTests, _micMayCloseForTests as micMayClose, _partAtHoldForTests as partAtHold, _setVoiceLogForTests, _strokeInForTests as strokeIn, _wordForForTests as wordFor } from "../src/voice/testing"
import { saveSettingsKeys, type AppSettings } from "../src/settings"
import { VoiceNotesBridge } from "../src/app/testing"
import { getRecordState, setRecordHost, stopTake } from "../src/record"
import { _setSavedTakesFolderForTests, _setTakesFolderForTests, setRecordState } from "../src/record/testing"
import {
    describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, auditLayout, settle, advanceFrames, stubNative,
    expectElement, elementExists, getText, pointerSequence, getRect, click,
} from "./framework"
import { boxEdge } from "./test-helpers/switchEdge"

type Row = Record<string, unknown> & { do: string }

const MAC = typeof magerie.voice !== "undefined" && magerie.isDevBuild
const KEY = "Backquote"
const SHIFT = 1

const down = (code = KEY, mods = 0) => { expect(magerie._sendOSKeyForTests(code, mods, "down")).toBe(true) }
const up = (code = KEY, mods = 0) => { expect(magerie._sendOSKeyForTests(code, mods, "up")).toBe(true) }
const held = () => settle("the hold began", () => getVoiceState().held === "talking")
const word = (w: string, t0: number, t1: number) => ({ w, t0, t1 })

function host(name = "Pairs"): NonNullable<Parameters<typeof setVoiceHost>[0]> {
    return {
        getBoard: () => ({ name, target: "4120/w1", windowId: "w1", doc: "0" }), getViewport: () => null, getSelection: () => [], getTool: () => "pointer",
        getGraph: () => ({ nodes: [], connections: [] }), getParams: () => ({}), subscribeEdits: () => () => {},
    }
}

/** An engine the test speaks through, on a clock of its own. */
function scriptedEngine() {
    let t = 0
    let tell: (json: string) => void = () => {}
    let n = 0
    const did: string[] = []
    // Somebody who has used it: the first time is voice-first-words.test.tsx.
    saveSettingsKeys({ voiceNotesTold: true })
    const send = (r: object) => tell(JSON.stringify(r))
    const level = (ms: number, rms: number) => { for (let k = 0; k < ms; k += 100) { t += 100; send({ kind: "level", rms, t }) } }
    stubNative(magerie.voice, "availability", () => "")
    stubNative(magerie.voice, "needsModel", () => false)
    // Never this computer's own: a warning about one would stand where the test looks.
    stubNative(magerie.voice, "mics", () => [])
    stubNative(magerie.voice, "nowMs", () => t)
    stubNative(magerie.voice, "start", (_o, onResult) => { did.push("start"); t = 0; tell = onResult; return true })
    stubNative(magerie.voice, "stop", () => { did.push("stop"); send({ kind: "done" }) })
    stubNative(magerie.voice, "cancel", () => { did.push("cancel") })
    stubNative(magerie.voice, "listen", (on) => { did.push(on ? "listen" : "close"); send({ kind: "mic", open: on, at: t }) })
    // As the engine does: at each cut it says so once the words before it are given out.
    let asked: number[] = []
    const allSaid = () => { const list = asked; asked = []; for (const at of list) send({ kind: "said", at }) }
    stubNative(magerie.voice, "cut", (at) => { asked.push(at) })
    // As the engine does: the words so far grow in one sentence until it is final.
    let open: { from: number; text: string } | null = null
    const speak = (words: string) => {
        const from = t
        const list = words.split(" ").map((w, i) => word(w, from + i * 200, from + i * 200 + 180))
        open = { from: open?.from ?? from, text: `${open?.text ?? ""} ${words}` }
        send({ kind: "volatile", start: open.from, text: open.text })
        level(list.length * 200, 0.1)
        return list
    }
    const final = (list: ReturnType<typeof speak>) => { open = null; send({ kind: "final", seq: n++, text: ` ${list.map((w) => w.w).join(" ")}`, words: list }); allSaid() }
    // A mic that opens and closes when the test says, as a real one does some time after it is asked.
    const slowMic = () => {
        stubNative(magerie.voice, "listen", (on) => { did.push(on ? "listen" : "close") })
        return { opens: () => send({ kind: "mic", open: true, at: t }), closes: () => send({ kind: "mic", open: false, at: t }) }
    }
    return { did, speak, final, slowMic, fail: (message: string) => send({ kind: "error", message }), cut: (at: number, x: number) => send({ kind: "cut", at, t: x }), said: (at: number) => send({ kind: "said", at }), loud: (ms: number) => level(ms, 0.1), dead: (ms: number) => { t += ms }, silent: (ms: number) => level(ms, 0), quiet: (ms: number) => { level(ms, 0.001); if (!open) allSaid() }, say(words: string, quiet = 1300) { const l = speak(words); level(quiet, 0.001); final(l); level(100, 0.001) }, now: () => t }
}

/** Voice Notes on, an agent listening, `body` under test. */
function talk(body: React.ReactElement = <View testID="root" style={{ flex: 1 }} />) {
    const engine = scriptedEngine()
    mountTestHarness(body)
    setVoiceHost(host())
    listenForTalkKey(true)
    return engine
}

function clean(): void {
    magerie.injectWindowDeactivate()
    listenForTalkKey(false)
    closeVoicePanel()
    setVoiceHost(null)
    resetVoiceDelivery()
    _dropVoiceNotesForTests()
}

/** The key cap's edge against its row: 3:1, what WCAG 1.4.11 asks of a control's boundary. */
function keyIsSeen(id: string): void {
    const at = boxEdge(id)
    if ("error" in at) throw new Error(at.error)
    expect(at.ratio, `${id}: its edge against the row`).toBeGreaterThanOrEqual(3)
}

describe("a mark belongs to one word", () => {
    const text = (...finals: ReturnType<typeof word>[][]) => {
        const said = finals.map((words) => ({ text: ` ${words.map((w) => w.w).join(" ")}`, words }))
        return markedText(said, findMarks(said.flatMap((f) => f.words), [], Infinity))
    }
    // The engine gave "this" no length (in a real take): both words start at the same ms.
    test("two words that start at the same ms: the token goes in once, after the phrase", () => {
        expect(text([word("pick", 100, 300), word("this", 310, 310), word("one", 310, 860)])).toBe("pick this one[1]")
        expect(text([word("pick", 100, 300), word("that", 310, 310), word("one", 310, 860), word("now", 900, 1100)])).toBe("pick that one[1] now")
        expect(text([word("make", 100, 300), word("this", 310, 310), word("red", 310, 860)])).toBe("make this[1] red")
        expect(text([word("wire", 100, 300), word("this", 310, 310), word("that", 310, 860)])).toBe("wire this[1] that[2]")
    })
    test("a sentence that ends between the two words", () => {
        expect(text([word("pick", 100, 300), word("this", 310, 500)], [word("one", 1500, 1700)])).toBe("pick this[1] one")
        expect(text([word("pick", 100, 300), word("that", 310, 500)], [word("one", 1500, 1700)])).toBe("pick that[1] one")
    })
})

describe("the talk key: whom a word is for", () => {
    const h = { from: 1000, to: 2000, cancelled: false }
    test("a word the key cuts goes whole, one well outside does not, and Esc takes them all", () => {
        expect(wordFor([h], word("make", 800, 1050))).toBe("agent")
        expect(wordFor([h], word("so", 400, 800))).toBe("viewers")
        expect(wordFor([h], word("red", 1950, 2300))).toBe("agent")
        expect(wordFor([h], word("now", 2300, 2500))).toBe("viewers")
        expect(wordFor([{ ...h, cancelled: true }], word("make", 1100, 1300))).toBe("cancelled")
    })
    test("one sentence is parted at both edges, its text with it, also when the text does not match its words", () => {
        const words = [word("So", 200, 400), word("make", 1000, 1200), word("this", 1300, 1500), word("nice", 2400, 2600)]
        expect(partAtHold([{ text: " So, make this. Nice!", words }], h).map((f) => f.text.trim())).toEqual(["So,", "make this.", "Nice!"])
        expect(partAtHold([{ text: " quite other", words }], h).map((f) => f.text.trim())).toEqual(["So", "make this", "nice"])
    })
    test("where the engine ended its sentence at the key, that is the edge, however close the words are", () => {
        const cut = { ...h, cutFrom: 1040, cutTo: 2060 }
        expect(wordFor([cut], word("so", 700, 1040))).toBe("viewers")
        expect(wordFor([cut], word("make", 1060, 1200))).toBe("agent")
        expect(wordFor([cut], word("red", 1800, 2060))).toBe("agent")
        expect(wordFor([cut], word("and", 2070, 2200))).toBe("viewers")
    })
    test("a stroke still on the screen when the key goes down is the hold's", () => {
        expect(strokeIn(h, { t: 100, tEnd: 300 })).toBe(true)
        expect(strokeIn(h, { t: 0, tEnd: 100 })).toBe(false)
        expect(strokeIn(h, { t: 0, tEnd: 100, shownTo: 1200 })).toBe(true)
        expect(strokeIn(h, { t: 1900, tEnd: 2600 })).toBe(true)
        expect(strokeIn(h, { t: 2100, tEnd: 2600 })).toBe(false)
    })
})

function Field({ heard }: { heard: string[] }) {
    const [value, setValue] = useState("")
    return (
        <View testID="root" style={{ flex: 1 }}>
            <TextInput testID="field" value={value} onChangeText={setValue} onKeyDown={(e: { key: string }) => { heard.push(e.key) }} style={{ width: 200, height: 30 }} />
        </View>
    )
}
const typed = () => (magerie.findElementByTestId("field") as unknown as { getText(): string }).getText()

describeIf(MAC, "the talk key: the key", () => {
    beforeEach(() => {
        registerUiIcons()
        resetVoiceDelivery()
    })
    afterEach(clean)

    test("in a text field a tap types a backtick on the way up, a hold types nothing however long, Shift still types a tilde", async () => {
        const heard: string[] = []
        const engine = talk(<Field heard={heard} />)
        magerie.setFocusByTestId("field")
        startVoiceNote()
        engine.quiet(500)
        down()
        expect(typed()).toBe("")
        up()
        expect(typed()).toBe("`")
        expect(getVoiceState().held).toBe("")
        down(KEY, SHIFT)
        up(KEY, SHIFT)
        expect(typed()).toBe("`~")
        down()
        await held()
        for (let i = 0; i < 5; i++) down()
        up()
        expect(typed()).toBe("`~")
        expect(getVoiceState().held).toBe("")
        // Typed fast, one key over the other: the order holds.
        down()
        down("KeyA")
        up()
        up("KeyA")
        expect(typed()).toBe("`~`a")
        // Voice Notes off: the key is as it always was.
        listenForTalkKey(false)
        down()
        expect(typed()).toBe("`~`a`")
        up()
    })

    test("Esc while it is held cancels and nobody else hears it; the next Esc is anybody's", async () => {
        const heard: string[] = []
        const engine = talk(<Field heard={heard} />)
        magerie.setFocusByTestId("field")
        startVoiceNote()
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        down()
        await held()
        engine.speak("make this red")
        down("Escape")
        down("Escape")
        up("Escape")
        expect(getVoiceState().held).toBe("cancelled")
        expect(heard).toEqual([])
        engine.quiet(300)
        engine.say("and this one too")
        up()
        engine.quiet(5000)
        expect(getVoiceState().pieces).toEqual([])
        expect(voicePokesWaiting("")).toBe(0)
        down("Escape")
        up("Escape")
        expect(heard).toEqual(["Escape"])
        // The next hold starts clean.
        magerie.setFocusByTestId("field")
        down()
        await held()
        const said = engine.speak("make it blue")
        up()
        engine.quiet(1300)
        engine.final(said)
        expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["make it blue"])
    })

    test("G and V while it is held pick the laser and the pointer though a text field has the keyboard, and type only without it", async () => {
        const heard: string[] = []
        const picked: string[] = []
        const engine = talk(<Field heard={heard} />)
        setVoiceHost({ ...host(), setTool: (tool) => { picked.push(tool) } })
        magerie.setFocusByTestId("field")
        startVoiceNote()
        engine.quiet(500)
        down()
        await held()
        down("KeyG")
        // Held on, it repeats: one pick.
        magerie.injectKeyboardEvent("down", "g", "KeyG", 0, false, true)
        up("KeyG")
        down("KeyV")
        up("KeyV")
        expect(picked).toEqual(["laser", "pointer"])
        expect(typed()).toBe("")
        expect(heard).toEqual([])
        // Any other key is the field's.
        down("KeyA")
        up("KeyA")
        up()
        down("KeyG")
        up("KeyG")
        expect(typed()).toBe("ag")
        expect(picked).toEqual(["laser", "pointer"])
    })

    test("G while it is held with the keyboard on the board goes its usual way", async () => {
        const picked: string[] = []
        const heard: string[] = []
        const engine = talk(<View testID="board" focusable onKeyDown={(e: { key: string }) => { heard.push(e.key) }} style={{ flex: 1 }} />)
        setVoiceHost({ ...host(), setTool: (tool) => { picked.push(tool) } })
        magerie.setFocusByTestId("board")
        startVoiceNote()
        engine.quiet(500)
        down()
        await held()
        down("KeyG")
        up("KeyG")
        up()
        expect(heard).toEqual(["g"])
        expect(picked).toEqual([])
    })

    test("the window goes to the back while it is held: the hold ends there, its words go, and no key is stuck", async () => {
        const engine = talk()
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        startVoiceNote()
        down()
        await held()
        const said = engine.speak("make this red")
        magerie.injectWindowDeactivate()
        expect(getVoiceState().held).toBe("")
        // Else Windows takes the next test's down for a repeat.
        up()
        engine.quiet(1300)
        engine.final(said)
        expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["make this red"])
        engine.say("that was for you")
        expect(getVoiceState().pieces.length).toBe(1)
    })
})

describeIf(MAC, "the talk key: what goes to the agent", () => {
    beforeEach(() => {
        registerUiIcons()
        resetVoiceDelivery()
    })
    afterEach(clean)

    test("one breath for the viewers, the agent and the viewers again: the agent gets its words and no others, once", () => {
        const engine = talk()
        const poke = waitForVoicePoke("sh-1", "Builder", 30000, "site")
        startVoiceNote()
        engine.say("hello everybody and welcome")
        const a = engine.speak("so I will ask it")
        engine.quiet(300)
        expect(beginHold(engine.now())).toBe(true)
        const b = engine.speak("make this one red")
        endHold()
        engine.quiet(300)
        const c = engine.speak("and now we wait")
        expect(getVoiceState().pieces).toEqual([])
        engine.quiet(1300)
        engine.final([...a, ...b, ...c])
        expect(getVoiceState().pieces.map((p) => [p.text, p.to])).toEqual([["make this one red", "Builder"]])
        engine.say("anyway")
        engine.quiet(5000)
        expect(getVoiceState().pieces.length).toBe(1)
        const note = readVoiceNote(1) ?? ""
        expect(note).toContain("make this one[1] red")
        for (const other of ["welcome", "will", "wait"]) expect(note).not.toContain(other)
        return poke.then((line) => expect(line ?? "").toContain("Voice note 1"))
    })

    test("the engine is asked to cut the sound at the key's down and up, and the note goes when it says all before is given out, not at a pause", () => {
        const engine = talk()
        const asked: [number, boolean][] = []
        stubNative(magerie.voice, "cut", (at, before) => { asked.push([at, before]) })
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        startVoiceNote()
        const a = engine.speak("so I will ask it")
        const from = holdMayBegin()
        engine.cut(from, from)
        engine.final(a)
        beginHold(from)
        const b = engine.speak("make this one red")
        endHold()
        const up = engine.now()
        engine.cut(up, up)
        const c = engine.speak("and")
        expect(asked).toEqual([[from, true], [up, false]])
        expect(getVoiceState().pieces).toEqual([])
        engine.final(b)
        expect(getVoiceState().pieces).toEqual([])
        engine.said(up)
        expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["make this one red"])
        engine.final(c)
        engine.quiet(5000)
        expect(getVoiceState().pieces.length).toBe(1)
    })

    test("the panel opens with the mic closed; the key opens it, let go it closes, after a tap and after a hold", async () => {
        const engine = talk()
        // Longer than a tap's close takes to come.
        const turns = async () => { const until = Date.now() + 100; await settle("some turns pass", () => Date.now() > until) }
        startVoiceNote()
        expect(engine.did).toEqual(["start"])
        expect(getVoiceState().hears).toBe(false)
        holdMayBegin()
        expect(engine.did).toEqual(["start", "listen"])
        micMayClose()
        await settle("the mic closed again", () => engine.did.length === 3)
        expect(engine.did[2]).toBe("close")
        expect(getVoiceState().hears).toBe(false)
        // Held: open until it is let go, and on.
        beginHold(holdMayBegin())
        micMayClose()
        await turns()
        engine.speak("make it red")
        endHold()
        await turns()
        expect(engine.did.slice(3)).toEqual(["listen", "close"])
        expect(getVoiceState().hears).toBe(false)
    })

    // The mic opens anew for each hold: earbuds may take a second or two.
    for (const ms of [300, 1000, 2000]) {
        test(`a mic that needs ${ms} ms to open: the line says so until it hears, then the first word is there, at every hold`, () => {
            const engine = talk(<View style={{ width: 900, height: 700 }}><VoiceNotesPanel /></View>)
            const mic = engine.slowMic()
            const lines: string[] = []
            stubNative(console, "log", (line: string) => { lines.push(line) })
            void waitForVoicePoke("sh-1", "Builder", 30000, "site")
            startVoiceNote()
            for (const words of ["make it red", "now blue"]) {
                beginHold(holdMayBegin())
                advanceFrames(2)
                expect(getText("voice-notes-talk-line")).toContain("Opening the mic")
                engine.dead(ms)
                mic.opens()
                advanceFrames(2)
                expect(getText("voice-notes-talk-line")).toContain("Esc cancels")
                const said = engine.speak(words)
                endHold()
                engine.quiet(100)
                mic.closes()
                engine.final(said)
                expect(getVoiceState().hears).toBe(false)
            }
            expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["make it red", "now blue"])
            expect(lines.filter((l) => l.includes(`the mic opened in ${ms} ms`)).length).toBe(2)
        })
    }

    test("let go before a slow mic opened: it still closes, nothing is told, and the next hold is heard", async () => {
        const engine = talk()
        const mic = engine.slowMic()
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        startVoiceNote()
        beginHold(holdMayBegin())
        engine.dead(400)
        endHold()
        expect(engine.did).toEqual(["start", "listen", "close"])
        engine.dead(600)
        mic.opens()
        engine.quiet(100)
        mic.closes()
        await settle("told", () => getVoiceState().nothing)
        expect(getVoiceState().hears).toBe(false)
        beginHold(holdMayBegin())
        mic.opens()
        const said = engine.speak("next")
        endHold()
        engine.final(said)
        expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["next"])
    })

    test("held again before the mic has closed: it stays open, no word is lost and the line never says that it opens", () => {
        const engine = talk(<View style={{ width: 900, height: 700 }}><VoiceNotesPanel /></View>)
        const mic = engine.slowMic()
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        startVoiceNote()
        beginHold(holdMayBegin())
        mic.opens()
        const a = engine.speak("the first")
        endHold()
        expect(engine.did.slice(-1)).toEqual(["close"])
        // Its last word is not out yet: the engine still hears, and the key comes down.
        beginHold(holdMayBegin())
        advanceFrames(2)
        expect(engine.did.slice(-2)).toEqual(["close", "listen"])
        expect(getVoiceState().hears).toBe(true)
        expect(getText("voice-notes-talk-line")).toContain("Esc cancels")
        engine.final(a)
        const b = engine.speak("the second")
        endHold()
        engine.final(b)
        expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["the first", "the second"])
    })

    test("held and let go again and again: each hold is a note of its own, in order, and they wait while the agent works", async () => {
        const engine = talk()
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        startVoiceNote()
        const said: ReturnType<typeof engine.speak> = []
        for (const words of ["the first", "the second", "the third"]) {
            beginHold(engine.now())
            said.push(...engine.speak(words))
            endHold()
            engine.quiet(500)
        }
        engine.quiet(1000)
        engine.final(said)
        expect(getVoiceState().pieces.map((p) => [p.text, p.state])).toEqual([["the first", "sent"], ["the second", "waiting"], ["the third", "waiting"]])
        expect((await waitForVoicePoke("sh-2", "Builder", 30000, "site")) ?? "").toContain("2 and 3")
    })

    test("held with nothing said, it says so and sends nothing", () => {
        const engine = talk(<VoiceNotesPanel />)
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        startVoiceNote()
        beginHold(engine.now())
        engine.quiet(600)
        endHold()
        engine.quiet(500)
        advanceFrames(2)
        expect(getText("voice-notes-status")).toBe("Didn't hear anything")
        expect(getVoiceState().pieces).toEqual([])
    })

    test("the word's sound runs on past the time the engine gave it: the note goes once every word is given out, with no wait", () => {
        const engine = talk()
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        startVoiceNote()
        engine.quiet(2000)
        for (const words of ["next", "the left one"]) {
            const from = holdMayBegin()
            beginHold(from)
            engine.cut(from, from)
            const said = engine.speak(words)
            engine.loud(400)
            engine.quiet(200)
            endHold()
            const up = engine.now()
            engine.quiet(100)
            engine.cut(up, up)
            const before = getVoiceState().pieces.length
            engine.final(said)
            expect(getVoiceState().pieces.length).toBe(before + 1)
            engine.quiet(500)
        }
        expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["next", "the left one"])
    })

    test("a loud hold the engine finds no words in says so at once, and the next goes; one with its key down again before the first is told goes too", async () => {
        const engine = talk(<VoiceNotesPanel />)
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        startVoiceNote()
        beginHold(engine.now())
        engine.loud(1000)
        endHold()
        expect(getVoiceState().nothing).toBe(false)
        engine.quiet(200)
        advanceFrames(2)
        expect(getText("voice-notes-status")).toBe("Didn't hear anything")
        await settle("gone by itself", () => !getVoiceState().nothing)
        beginHold(engine.now())
        engine.final(engine.speak("next"))
        endHold()
        beginHold(engine.now())
        const b = engine.speak("go on")
        engine.said(engine.now() - 400)
        expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["next"])
        endHold()
        engine.quiet(200)
        engine.final(b)
        expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["next", "go on"])
    })

    test("by key a silent microphone, or one that gives no sound at all, is nothing to say; its hold is let go and the next one heard", async () => {
        const engine = talk(<VoiceNotesPanel />)
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        startVoiceNote()
        engine.silent(20_000)
        const real = Date.now
        stubNative(Date, "now", () => real() + 10_000)
        await new Promise((done) => setTimeout(done, 600))
        advanceFrames(2)
        expect(getVoiceState().error).toBe("")
        expect(elementExists("voice-notes-status")).toBe(false)
        beginHold(engine.now())
        engine.dead(1000)
        endHold()
        engine.dead(5000)
        await settle("told", () => getVoiceState().nothing)
        beginHold(engine.now())
        const said = engine.speak("next")
        endHold()
        engine.quiet(200)
        engine.final(said)
        expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["next"])
    })

    test("the laser let go and the hand still, on the board: the note goes with the circle at the key's up, not once the pointer moves", async () => {
        const engine = scriptedEngine()
        const node = createGraphNode({ type: "noise", id: "left-1", x: 200, y: 100 })
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [node], connections: [] }} activeDesignTool="laser-pointer" />)
        setVoiceHost({ ...host()!, getTool: () => "laser" })
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        advanceFrames(2)
        startVoiceNote()
        beginHold(engine.now())
        const said = engine.speak("I pick this one")
        const loop = [[300, 200], [360, 200], [360, 260], [300, 260], [302, 204]]
        pointerSequence(loop.map(([x, y], i) => ({ type: i === 0 ? "down" as const : "move" as const, x, y })))
        pointerSequence([{ type: "up", x: 302, y: 204 }])
        advanceFrames(1)
        endHold()
        engine.final(said)
        engine.said(engine.now())
        expect(getVoiceState().pieces.length).toBe(1)
        expect(readVoiceNote(1)!).toContain("Stroke 1, circle")
    })

    test("Stop while it is held: what was said goes. A hold with nothing on the screen opens the small line, and it stays", async () => {
        const engine = talk()
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        startVoiceNote()
        beginHold(engine.now())
        engine.final(engine.speak("before the stop"))
        stopVoiceNote()
        expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["before the stop"])
        endHold()
        closeVoicePanel()
        // Nothing on the screen: the line opens for the hold, and records on after it.
        engine.did.length = 0
        down()
        expect(engine.did).toEqual([])
        await held()
        expect(engine.did).toEqual(["start"])
        expect(getVoiceState().folded).toBe(true)
        engine.final(engine.speak("a quick one"))
        up()
        engine.said(engine.now())
        engine.quiet(5000)
        expect(getVoiceState().pieces.map((p) => p.text)).toEqual(["a quick one"])
        // The mic goes off with the key; the line stays until it is closed.
        expect(engine.did).toEqual(["start", "close"])
        expect(getVoiceState().phase).toBe("listening")
        expect(getVoiceState().folded).toBe(true)
    })

    test("nothing on the screen, a hold cancelled drops its words and not the line it opened", async () => {
        const engine = talk()
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        down()
        await held()
        engine.final(engine.speak("never mind"))
        down("Escape")
        up("Escape")
        expect(engine.did).toEqual(["start"])
        expect(getVoiceState().held).toBe("cancelled")
        up()
        await settle("the line is back", () => getVoiceState().held === "")
        expect(getVoiceState().phase).toBe("listening")
        expect(getVoiceState().folded).toBe(true)
        expect(getVoiceState().pieces).toEqual([])
        expect(voicePokesWaiting("")).toBe(0)
        expect(readVoiceNote(1)).toBe(null)
    })
})

describeIf(MAC, "the talk key: what the viewers see", () => {
    beforeEach(() => {
        registerUiIcons()
        resetVoiceDelivery()
    })
    afterEach(clean)

    test("the panel teaches the key, turns when it is held, and its line can be held with the mouse", async () => {
        const engine = talk(<VoiceNotesPanel />)
        void waitForVoicePoke("sh-1", "Claude Code: pairs", 30000, "pairs")
        openVoiceNotes()
        advanceFrames(2)
        expect(getVoiceState().phase).toBe("listening")
        for (const gone of ["voice-notes-continuous", "voice-notes-mute", "voice-notes-record", "voice-notes-elapsed"]) expect(elementExists(gone)).toBe(false)
        engine.quiet(300)
        advanceFrames(2)
        expect(getText("voice-notes-title")).toBe("Voice Notes")
        expect(getText("voice-notes-talk-line")).toBe("to talk to Claude Code")
        expectElement("voice-notes-talk-key").toBeInsideOf("voice-notes-talk")
        keyIsSeen("voice-notes-talk-key")
        auditLayout("voice-notes-panel")
        expectElement("voice-notes-talk").toBeInsideOf("voice-notes-panel")
        expectElement("voice-notes-talk-line").toMeetWCAG("AA")
        const r = getRect("voice-notes-talk")
        const at = { x: r.x + r.width / 2, y: r.y + r.height / 2 }
        pointerSequence([{ type: "down", x: at.x, y: at.y }])
        advanceFrames(2)
        expect(getVoiceState().held).toBe("talking")
        expect(getText("voice-notes-title")).toBe("To Claude Code")
        expect(getText("voice-notes-talk-line")).toBe("To Claude Code. Esc cancels.")
        expectElement("voice-notes-talk-line").toMeetWCAG("AA")
        expectElement("voice-notes-title").toMeetWCAG("AA")
        auditLayout("voice-notes-panel")
        // Moved off the line, it is still held; let go anywhere, it ends.
        pointerSequence([{ type: "move", x: at.x + 600, y: at.y - 200 }])
        expect(getVoiceState().held).toBe("talking")
        down("Escape")
        up("Escape")
        advanceFrames(2)
        expect(getText("voice-notes-talk-line")).toBe("Cancelled")
        pointerSequence([{ type: "up", x: at.x + 600, y: at.y - 200 }])
        await settle("Recording again", () => getVoiceState().held === "")
        advanceFrames(2)
        expect(getText("voice-notes-title")).toBe("Voice Notes")
    })

    test("its button opens it and records; its X sends the last words, stops the mic and closes", async () => {
        const engine = talk(<VoiceNotesPanel />)
        void waitForVoicePoke("sh-1", "Claude Code: pairs", 30000, "pairs")
        advanceFrames(2)
        click("voice-notes-open")
        advanceFrames(2)
        expect(engine.did).toEqual(["start"])
        engine.quiet(300)
        beginHold(engine.now())
        engine.final(engine.speak("make it red"))
        advanceFrames(2)
        click("voice-notes-close")
        expect(engine.did).toEqual(["start", "stop"])
        expect(getVoiceState().phase).toBe("off")
        expect(readVoiceNote(1)!).toContain("make it red")
        advanceFrames(2)
        expect(elementExists("voice-notes-panel")).toBe(false)
        expect(elementExists("voice-notes-open")).toBe(true)
    })

    test("closed at every start, also when the last quit left it open: nothing opens or records by itself", async () => {
        const engine = scriptedEngine()
        // As with the mic off.
        stubNative(magerie.voice, "nowMs", () => -1)
        // As an earlier build left the settings.
        saveSettingsKeys({ voiceNotesOpen: true } as Partial<AppSettings>)
        const ref = <T,>(current: T) => ({ current })
        const boardRefs = { filePathRef: ref(null), documentNameRef: ref("Pairs"), subgraphPathRef: ref([]), graphBridgeRef: ref(null), graphRef: ref({ nodes: [], connections: [] }), playbackStore: {} } as unknown as React.ComponentProps<typeof VoiceNotesBridge>["boardRefs"]
        mountTestHarness(<View testID="root" style={{ flex: 1 }}><VoiceNotesBridge boardRefs={boardRefs} activeTool={"pointer" as React.ComponentProps<typeof VoiceNotesBridge>["activeTool"]} pickTool={() => {}} documentSwitchKey={0} /><VoiceNotesPanel /></View>)
        await new Promise((done) => setTimeout(done, 1800))
        advanceFrames(2)
        expect(engine.did).toEqual([])
        expect(getVoiceState().phase).toBe("off")
        expect(elementExists("voice-notes-open")).toBe(true)
    })

    test("minimized it still records and is held to talk; nothing opens it but a press, and it says what is wrong", async () => {
        const engine = talk(<VoiceNotesPanel />)
        openVoiceNotes()
        advanceFrames(2)
        for (const id of ["voice-notes-fold", "voice-notes-close"]) expectElement(id).toBeInsideOf("voice-notes-panel")
        click("voice-notes-fold")
        advanceFrames(2)
        expect(elementExists("voice-notes-panel")).toBe(false)
        expect(engine.did).toEqual(["start"])
        const says = (line: string) => {
            expect(getText("voice-notes-bar-line")).toBe(line)
            expectElement("voice-notes-bar-line").toMeetWCAG("AA")
            expectElement("voice-notes-bar-line").toBeInsideOf("voice-notes-bar")
            expect(auditLayout("voice-notes-bar").filter((i) => i.severity === "error")).toHaveLength(0)
        }
        says("No agent is listening.")
        void waitForVoicePoke("sh-1", "Claude Code: pairs", 30000, "pairs")
        await settle("the agent", () => getVoiceState().agents.length === 1)
        advanceFrames(2)
        says("to talk to Claude Code")
        expectElement("voice-notes-bar-key").toBeInsideOf("voice-notes-bar")
        keyIsSeen("voice-notes-bar-key")
        engine.quiet(300)
        beginHold(engine.now())
        advanceFrames(2)
        says("To Claude Code. Esc cancels.")
        engine.final(engine.speak("make it red"))
        endHold()
        engine.quiet(400)
        await settle("the note", () => (readVoiceNote(1) ?? "").includes("make it red"))
        advanceFrames(2)
        expect(elementExists("voice-notes-panel")).toBe(false)
        beginHold(engine.now())
        cancelHold()
        advanceFrames(2)
        says("Cancelled")
        await settle("the line again", () => getVoiceState().held === "")
        engine.fail("The microphone went away. Close this and open it again.")
        advanceFrames(2)
        says("The microphone went away. Close this and open it again.")
        expect(elementExists("voice-notes-panel")).toBe(false)
        click("voice-notes-unfold")
        advanceFrames(2)
        expectElement("voice-notes-panel").toBeVisible()
        click("voice-notes-close")
        advanceFrames(2)
        expect(elementExists("voice-notes-open")).toBe(true)
    })

    test("the mic refused: the panel stays and says so in a line, and closes", async () => {
        const engine = talk(<VoiceNotesPanel />)
        advanceFrames(2)
        openVoiceNotes()
        engine.fail("Magerie cannot hear the microphone. Turn it on in System Settings, Privacy and Security, Microphone.")
        advanceFrames(2)
        expect(getText("voice-notes-status")).toContain("cannot hear the microphone")
        expectElement("voice-notes-status").toBeInsideOf("voice-notes-panel")
        auditLayout("voice-notes-panel")
        click("voice-notes-close")
        expect(getVoiceState().phase).toBe("off")
    })

    test("the mic refused: the button opens the system's mic page, and starts again once it is allowed", async () => {
        const engine = talk(<VoiceNotesPanel />)
        const opened: string[] = []
        let permission = "denied"
        let focus: (focused: boolean) => void = () => {}
        stubNative(magerie.shell, "openUrl", (url: string) => { opened.push(url) })
        stubNative(magerie.voice, "micPermission", () => permission)
        stubNative(magerie, "onWindowFocusChange", (fn: ((focused: boolean) => void) | null) => { if (fn) focus = fn })
        advanceFrames(2)
        openVoiceNotes()
        engine.fail("Magerie cannot hear the microphone. Turn it on in System Settings, Privacy and Security, Microphone.")
        await settle("the talk is over", () => getVoiceState().phase === "ready")
        advanceFrames(2)
        expectElement("voice-notes-again").toBeVisible()
        expectElement("voice-notes-again").toBeInsideOf("voice-notes-panel")
        expect(getText("voice-notes-again-label")).toBe("Open Settings")
        click("voice-notes-again")
        expect(opened).toEqual([magerie.platform === "windows" ? "ms-settings:privacy-microphone" : "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"])
        expect(getVoiceState().phase).toBe("ready")

        permission = "granted"
        focus(true)
        advanceFrames(2)
        expect(getText("voice-notes-again-label")).toBe("Try again")
        click("voice-notes-again")
        expect(opened.length).toBe(1)
        expect(getVoiceState().phase).toBe("listening")
        advanceFrames(2)
        expect(elementExists("voice-notes-again")).toBe(false)
    })
})

// cat -v and its echo are the Mac's; win32-key-messages.test.tsx has the Windows Terminal.
describeIf(MAC && magerie.platform !== "windows" && typeof magerie.terminal !== "undefined" && magerie.terminal.isAvailable(), "the talk key: with a Terminal at the keyboard", () => {
    beforeEach(() => {
        registerUiIcons()
        resetVoiceDelivery()
    })
    afterEach(clean)

    test("the shell gets a tap's backtick, nothing of a hold, and no Esc; the frame of the Terminal it talks to is lit", { timeout: 60000 }, async () => {
        const engine = scriptedEngine()
        const node = createGraphNode({ type: "terminal", id: "term-1", x: 20, y: 20 })
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [node], connections: [] }} />)
        setVoiceHost(host())
        listenForTalkKey(true)
        advanceFrames(2)
        click("terminal-start-term-1")
        const real = async (label: string, ok: () => boolean) => {
            for (let i = 0; i < 500 && !ok(); i++) { await new Promise<void>((r) => setTimeout(r, 30)); advanceFrames(1) }
            if (!ok()) throw new Error(`waited for ${label}`)
        }
        await real("the session", () => getText("terminal-debug-session-term-1") !== "")
        const id = getText("terminal-debug-session-term-1") as string
        const screen = () => magerie.terminal.debugGetScreenText(id) ?? ""
        await real("the prompt", () => hasPrompt(screen()))
        click("terminal-view-term-1")
        await real("the keyboard", () => magerie.getFocusedTestId() === "terminal-view-term-1")
        // cat -v prints an Esc it reads as ^[.
        for (const code of ["KeyC", "KeyA", "KeyT", "Space", "Minus", "KeyV", "Enter"]) { down(code); up(code) }
        await new Promise<void>((r) => setTimeout(r, 400))
        void waitForVoicePoke("sh-1", "Claude Code: pairs", 60000, "pairs", "", id)
        startVoiceNote()
        engine.quiet(200)
        down()
        await held()
        for (let i = 0; i < 4; i++) down()
        advanceFrames(2)
        expect(getVoiceState().terminal).toBe(id)
        down("Escape")
        up("Escape")
        up()
        down()
        up()
        for (const code of ["KeyX", "Enter"]) { down(code); up(code) }
        await real("the line back", () => screen().includes("`x\n`x") || /`x\s+`x/.test(screen()))
        expect(screen()).not.toContain("^[")
        expect(screen()).not.toContain("``")
        magerie.terminal.killSession(id)
        await settle("Cancelled is gone", () => getVoiceState().held === "")
    })
}, { platformGated: magerie.platform === "windows" })

describeIf(MAC && typeof magerie.record !== "undefined", "the talk key: in the recording", () => {
    let dir = ""
    beforeEach(() => {
        dir = magerie.fs.join(magerie.fs.processCacheDir("voice-hold"), `case-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        _setTakesFolderForTests(dir)
        _setSavedTakesFolderForTests(dir)
        setRecordState({ lastTake: null, error: null })
        resetVoiceDelivery()
    })
    afterEach(() => {
        clean()
        if (magerie.record!.isRecording()) stopTake("call")
        magerie.record!._finishEndingForTests?.()
        setRecordHost(null)
        _setTakesFolderForTests(null)
        _setSavedTakesFolderForTests(null)
    })

    test("each word says whom it was for, the key and Esc are rows of their own, and a hold with the panel closed is recorded", async () => {
        const engine = scriptedEngine()
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [], connections: [] }} />)
        advanceFrames(2)
        setVoiceHost(host())
        setRecordHost({
            getBoard: () => ({ filePath: "", name: "Pairs", dirty: true }),
            bakeBoard: (path: string) => {
                const store = magerie.blobstore!.create(path)
                store!.writeManifest(JSON.stringify({ name: "Pairs" }))
                store!.close()
                return { poll: () => ({ ok: true as const }) }
            },
            getUiState: () => ({ view: null, selection: [], tool: "pointer", subgraphPath: [] }), setView: () => {}, getBoardState: () => ({ nodes: [], wireIds: [] }),
            snapNode: () => {}, addNode: () => {}, removeNode: () => {}, restartBoard: async () => false,
        } as unknown as Parameters<typeof setRecordHost>[0])
        void waitForVoicePoke("sh-1", "Builder", 30000, "site")
        startVoiceNote()
        expect(magerie.record!.isRecording()).toBe(true)
        const a = engine.speak("hello you")
        engine.quiet(300)
        beginHold(engine.now())
        const b = engine.speak("make it red")
        endHold()
        engine.quiet(1300)
        engine.final([...a, ...b])
        beginHold(engine.now())
        engine.final(engine.speak("no wait"))
        cancelHold()
        engine.final(engine.speak("forget it"))
        endHold()
        engine.quiet(5000)
        stopVoiceNote()
        await settle("the take is saved", () => getRecordState().lastTake !== null)
        const read = magerie.record!.rows(getRecordState().lastTake!.path, "ui")
        if (!read.ok) throw new Error(read.error)
        const rows = (read.rows as unknown as Row[]).filter((r) => r.k === "voice")
        const of = (what: string) => rows.filter((r) => r.do === what)
        expect(rows[0].do).toBe("on")
        expect(of("key").map((r) => r.down)).toEqual([true, false, true, false])
        expect(of("key").every((r) => typeof r.at === "number")).toBe(true)
        expect(of("cancel").length).toBe(1)
        // The last row of each sentence is the one that counts.
        const last = new Map(of("heard").map((r) => [r.seq, (r.words as { w: string; to: string }[]).map((w) => `${w.w} ${w.to}`)]))
        expect([...last.values()]).toEqual([
            ["hello viewers", "you viewers", "make agent", "it agent", "red agent"],
            ["no cancelled", "wait cancelled"], ["forget cancelled", "it cancelled"],
        ])
        expect(of("note").map((r) => r.text)).toEqual(["make it red"])
        setRecordState({ lastTake: null })
        // The panel is closed: a hold opens the small line, and the board is recorded.
        closeVoicePanel()
        beginHold(-1)
        expect(getVoiceState().phase).toBe("listening")
        expect(magerie.record!.isRecording()).toBe(true)
        endHold()
    })
})

describeIf(MAC, "a note that goes wrong stops nothing", () => {
    const LOG = "/tmp/_scratch-voice-log"
    beforeEach(() => { _setVoiceLogForTests(LOG); void waitForVoicePoke("sh-1", "Builder", 30000, "site") })
    afterEach(() => {
        clean()
        _setVoiceLogForTests(null)
        magerie.fs.deleteRecursive(LOG)
    })
    const texts = () => getVoiceState().pieces.map((p) => p.spans.map((s) => s.text).join(""))
    /** The next hold, by the OS's own key: it goes, and the key is free after it. */
    const nextGoes = async (engine: ReturnType<typeof scriptedEngine>, before: string[]) => {
        down()
        await held()
        engine.quiet(400)
        engine.final(engine.speak("and make it red"))
        up()
        expect(getVoiceState().held).toBe("")
        engine.quiet(5000)
        expect(texts()).toEqual([...before, "and make it red"])
    }

    for (const [what, words] of [
        ["one start for both words", (t: number) => [[word("pick", t, t + 200), word("this", t + 210, t + 210), word("one", t + 210, t + 700)]]],
        ["a pause between them", (t: number) => [[word("pick", t, t + 200), word("this", t + 210, t + 400)], [word("one", t + 500, t + 700)]]],
        ["the hold ends after \"this\"", (t: number) => [[word("pick", t, t + 200), word("this", t + 210, t + 700)]]],
    ] as const) {
        test(`"this one", ${what}: the note goes, and so does the next`, async () => {
            const engine = talk()
            openVoiceNotes()
            down()
            await held()
            const from = engine.now()
            engine.speak("pick this one")
            for (const list of words(from)) engine.final([...list])
            await advanceFrames(20)
            up()
            expect(getVoiceState().held).toBe("")
            engine.quiet(5000)
            const said = words(from).flat().map((w) => w.w).join(" ")
            expect(texts()).toEqual([said])
            await nextGoes(engine, [said])
        })
    }

    test("whatever throws while the note is made: its plain words go, the key is free, the next goes, the X closes", async () => {
        const engine = talk()
        const said: string[] = []
        stubNative(console, "error", (...a: unknown[]) => { said.push(a.join(" ")) })
        const good = host()!
        let fails = false
        const wrong = <T,>(run: () => T) => () => { if (fails) throw new Error("made to fail"); return run() }
        // Read at each join, each note and each picture.
        setVoiceHost({ ...good, getGraph: wrong(good.getGraph), getParams: wrong(good.getParams), getViewport: wrong(good.getViewport) })
        openVoiceNotes()
        fails = true
        expect(getVoiceState().phase).toBe("listening")
        down()
        await held()
        engine.final(engine.speak("pick this one"))
        up()
        expect(getVoiceState().held).toBe("")
        engine.quiet(5000)
        expect(texts()).toEqual(["pick this one"])
        expect(readVoiceNote(getVoiceState().pieces[0].n)).toContain("pick this one")
        await nextGoes(engine, ["pick this one"])
        const log = magerie.fs.readFile(`${LOG}/voice-notes.log`)
        expect(log.ok && log.value.includes("made to fail")).toBe(true)
        expect(log.ok && log.value.includes("pick")).toBe(false)
        expect(said.every((s) => s.startsWith("[voice]"))).toBe(true)
        endVoiceNotes()
        expect(getVoiceState().phase).toBe("off")
    })

    test("a hold left open does not keep the next one waiting", async () => {
        const engine = talk()
        openVoiceNotes()
        beginHold(holdMayBegin())
        engine.final(engine.speak("make it blue"))
        engine.quiet(400)
        await nextGoes(engine, ["make it blue"])
    })
})
