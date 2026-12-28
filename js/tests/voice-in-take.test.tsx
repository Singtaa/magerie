// A talk inside a take (docs/design/voice-notes.md, docs/design/record-mode.md),
// windowless: what is heard, each note and the agent's turn are `voice` rows on
// the take's clock; every talk is saved by itself, from its start to Stop, a
// new file each time; another board goes on in a take of its own.

import React from "react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode } from "../src/node-graph"
import {
    setVoiceHost, startVoiceNote, stopVoiceNote, getVoiceState, closeVoicePanel, openVoicePanel, resetVoiceDelivery,
    waitForVoicePoke, readVoiceNote, voicePokesWaiting,
} from "../src/voice"
import { _dropVoiceNotesForTests, _setVoiceNotesForCustomersForTests } from "../src/voice/testing"
import { carryOnTake, getRecordState, recoverTakes, setRecordHost, startTake, stopTake, stopTakeForBoardSwitch, notePaste, saveTalk, talkSaved, turnTalkFile } from "../src/record"
import { _setCustomersTalksRecordedForTests, _setRecordModeHiddenForTests, _setSavedTakesFolderForTests, _setTakesFolderForTests, _setTalkFileMostForTests, _setTalksMostForTests, setRecordState } from "../src/record/testing"
import type { NativeTakeResult } from "../src/magerie-record"
import {
    describeIf, test, expect, beforeEach, afterEach, mountTestHarness, auditLayout, settle, advanceFrames, stubNative,
} from "./framework"
import { voiceEngine } from "./test-helpers/voiceEngine"

type Row = Record<string, unknown> & { do: string }

const rec = () => magerie.record!
let dir = ""
let seq = 0
let boardName = "Pairs"

function mountBoard(): void {
    const node = createGraphNode({ type: "image", id: "pair-1", x: 500, y: 80 })
    node.label = "Well, left"
    mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [node], connections: [] }} />)
    advanceFrames(2)
    setVoiceHost({
        getBoard: () => ({ name: boardName, target: "4120/w1", windowId: "w1", doc: "0" }),
        getViewport: () => null,
        getSelection: () => [],
        getTool: () => "pointer",
        getGraph: () => ({ nodes: [{ id: node.id, type: node.type, label: node.label, x: node.x, y: node.y }], connections: [] }),
        getParams: () => ({ [node.id]: {} }),
        subscribeEdits: () => () => {},
    })
    setRecordHost({
        getBoard: () => ({ filePath: "", name: boardName, dirty: true }),
        bakeBoard: (path) => {
            const store = magerie.blobstore!.create(path)
            store!.writeManifest(JSON.stringify({ name: boardName }))
            store!.close()
            return { poll: () => ({ ok: true as const }) }
        },
        getUiState: () => ({ view: null, selection: [], tool: "pointer", subgraphPath: [] }),
        setView: () => {},
        getBoardState: () => ({ nodes: [], wireIds: [] }),
        snapNode: () => {}, addNode: () => {}, removeNode: () => {}, restartBoard: async () => false,
    } as Parameters<typeof setRecordHost>[0])
}


function voiceRows(path: string): Row[] {
    const read = rec().rows(path, "ui")
    if (!read.ok) throw new Error(`${path}: ${read.error}`)
    return (read.rows as unknown as Row[]).filter((r) => r.k === "voice")
}

async function lastTake(before: NativeTakeResult | null = null): Promise<NativeTakeResult> {
    await settle("the take is saved", () => getRecordState().lastTake !== null && getRecordState().lastTake !== before)
    return getRecordState().lastTake!
}

describeIf(typeof magerie.voice !== "undefined" && magerie.isDevBuild && typeof magerie.record !== "undefined", "a talk in a take", () => {
    beforeEach(() => {
        dir = magerie.fs.join(magerie.fs.processCacheDir("voice-in-take"), `case-${Date.now()}-${++seq}`)
        magerie.fs.mkdir(dir, true)
        _setTakesFolderForTests(dir)
        _setSavedTakesFolderForTests(dir)
        setRecordState({ lastTake: null, error: null })
        resetVoiceDelivery()
        boardName = "Pairs"
    })
    afterEach(() => {
        closeVoicePanel()
        _setRecordModeHiddenForTests(false)
        _setCustomersTalksRecordedForTests(false)
        if (rec().isRecording()) stopTake("call")
        rec()._finishEndingForTests?.()
        setVoiceHost(null)
        setRecordHost(null)
        resetVoiceDelivery()
        _dropVoiceNotesForTests()
        _setTakesFolderForTests(null)
        _setSavedTakesFolderForTests(null)
        _setTalksMostForTests(null)
        _setTalkFileMostForTests(null)
    })

    test("words, notes, the mic's level and the agent's turn are in the take, on its clock", async () => {
        const engine = voiceEngine()
        mountBoard()
        const poke = waitForVoicePoke("sh-1", "Builder", 30000, "site")
        openVoicePanel()
        expect(startVoiceNote()).toBe(true)
        // Another take that starts with the mic already on still says so.
        stopTake("call")
        const before = await lastTake()
        expect(startTake("call")).toBe(true)
        engine.say("Make this one red please now", 4000)
        expect((await poke) ?? "").toContain("Voice note 1")
        readVoiceNote(1)
        void waitForVoicePoke("sh-2", "Builder", 30000, "site")
        stopVoiceNote()
        stopTake("call")
        const rows = voiceRows((await lastTake(before)).path)
        const of = (what: string) => rows.filter((r) => r.do === what)
        expect(rows[0].do).toBe("on")
        const heard = of("heard")[0], note = of("note")[0]
        const words = heard.words as { w: string; t0: number; t1: number }[]
        expect(words.map((w) => w.w).join(" ")).toBe("Make this one red please now")
        expect(note.note).toBe(1)
        // The note's own words and the heard ones lie at the same moments.
        const mine = note.words as { w: string; t0: number }[]
        expect(mine.length).toBe(words.length)
        // The scripted clock leaps, so each row's zero differs; the spacing does not.
        expect(Math.round(mine[5].t0 - mine[0].t0)).toBe(1000)
        expect(Math.round(words[5].t0 - words[0].t0)).toBe(1000)
        expect(Math.round(mine[0].t0 - (note.start as number)) >= 0).toBe(true)
        expect(of("sent").map((r) => [r.note, r.to])).toEqual([[1, "Builder"]])
        expect(of("taken").map((r) => [r.agent, r.notes])).toEqual([["Builder", [1]]])
        expect(of("read").map((r) => r.notes)).toEqual([[1]])
        expect(of("listen").map((r) => r.agent)).toEqual(["Builder"])
        expect((of("level")[0].v as number[][]).length).toBe(10)
        expect(rows.findIndex((r) => r.do === "taken") < rows.findIndex((r) => r.do === "listen")).toBe(true)
        expect(rows[rows.length - 1].do).toBe("off")
    })

    test("every talk is saved: from the mic on to Stop, a file each time, with nothing new to see; what was said to the viewers is not sent to an agent that comes later", async () => {
        const engine = voiceEngine()
        mountBoard()
        openVoicePanel()
        expect(rec().isRecording()).toBe(false)
        expect(startVoiceNote()).toBe(true)
        advanceFrames(2)
        expect(rec().isRecording()).toBe(true)
        expect(getVoiceState().error).toBe("")
        auditLayout("voice-notes-panel")
        engine.speak("Here is what we test today")
        engine.quiet(4000)
        expect(getVoiceState().pieces).toEqual([])
        expect(voicePokesWaiting("")).toBe(0)
        const poke = waitForVoicePoke("sh-1", "Builder", 30000, "site")
        engine.say("Now please open the next test", 4000)
        expect((await poke) ?? "").toContain("Voice note 1 ")
        stopVoiceNote()
        expect(rec().isRecording()).toBe(false)
        const first = await lastTake()
        expect(magerie.fs.dirname(first.path)).toBe(magerie.fs.join(dir, "recordings"))
        expect(/^\d{4}-\d\d-\d\d \d\d-\d\d-\d\d take 1\.mgr$/.test(magerie.fs.basename(first.path))).toBe(true)
        expect(voiceRows(first.path).filter((r) => r.do === "note").map((r) => r.note)).toEqual([1])
        expect(voiceRows(first.path).filter((r) => r.do === "heard").length).toBe(2)

        expect(startVoiceNote()).toBe(true)
        engine.say("And it goes on from here", 4000)
        stopVoiceNote()
        const second = await lastTake(first)
        expect(second.path === first.path).toBe(false)
        expect(magerie.fs.exists(first.path)).toBe(true)
        expect(voiceRows(second.path).filter((r) => r.do === "note").length).toBe(1)
    })

    test("a customer's Mac with recordings off: the same note, and no recordings folder", async () => {
        // The Mac's rule, on either machine.
        stubNative(magerie, "platform", "macos")
        const engine = voiceEngine()
        mountBoard()
        stubNative(magerie, "isDevBuild", false)
        _setVoiceNotesForCustomersForTests(true)
        _setRecordModeHiddenForTests(true)
        const talk = async (recorded: boolean) => {
            _setCustomersTalksRecordedForTests(recorded)
            const poke = waitForVoicePoke("sh-1", "Builder", 30000, "site")
            openVoicePanel()
            expect(startVoiceNote()).toBe(true)
            expect(rec().isRecording()).toBe(recorded)
            engine.say("Make this one red please now", 4000)
            const n = Number(/Voice note (\d+)/.exec((await poke) ?? "")?.[1])
            const said = readVoiceNote(n) ?? ""
            expect(getVoiceState().error).toBe("")
            closeVoicePanel()
            return said.replace(/\d+/g, "#")
        }
        const without = await talk(false)
        expect(without).toContain("red please now")
        expect(magerie.fs.exists(magerie.fs.join(dir, "recordings"))).toBe(false)
        // Liveness: switched on, the same talk is recorded, and its note is no other.
        expect(await talk(true)).toBe(without)
        await lastTake()
        expect(magerie.fs.exists(magerie.fs.join(dir, "recordings"))).toBe(true)
    })

    test("closing the panel while it records ends its file whole", async () => {
        const engine = voiceEngine()
        mountBoard()
        openVoicePanel()
        expect(startVoiceNote()).toBe(true)
        engine.down()
        engine.speak("Closed in the middle")
        closeVoicePanel()
        expect(rec().isRecording()).toBe(false)
        const rows = voiceRows((await lastTake()).path)
        expect(rows.filter((r) => r.do === "heard").length).toBe(1)
        expect(rows.filter((r) => r.do === "note").map((r) => r.text)).toEqual(["Closed in the middle"])
    })

    test("a second note right after the first: both files are whole", async () => {
        const engine = voiceEngine()
        mountBoard()
        openVoicePanel()
        expect(startVoiceNote()).toBe(true)
        engine.say("The first one", 500)
        stopVoiceNote()
        // Before the first take's board has landed in its file.
        expect(startVoiceNote()).toBe(true)
        await settle("the second take runs", () => rec().isRecording())
        const first = await lastTake()
        engine.say("The second one", 500)
        stopVoiceNote()
        const second = await lastTake(first)
        expect(first.error ?? "").toBe("")
        expect(second.error ?? "").toBe("")
        expect([first, second].map((t) => voiceRows(t.path).filter((r) => r.do === "note").map((r) => r.text))).toEqual([["The first one"], ["The second one"]])
    })

    test("talks go after 30 days, or when they are too many: never the newest, one a window shows, one from before this, or a stranger's file", async () => {
        const engine = voiceEngine()
        mountBoard()
        openVoicePanel()
        const folder = magerie.fs.join(dir, "recordings")
        const talk = async () => {
            const before = getRecordState().lastTake
            startVoiceNote()
            engine.say("Just a quick note", 500)
            stopVoiceNote()
            return lastTake(before)
        }
        const there = () => { const r = magerie.fs.readDir(folder); return r.ok ? r.value.filter((f) => f.isFile).map((f) => f.name).sort() : [] }
        const made = (await talk()).path
        // The same talk as if made on other days.
        const day = (n: number) => { const d = new Date(Date.now() - n * 24 * 3600 * 1000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} 12-00-00` }
        const put = (name: string) => { expect(magerie.fs.copy(made, magerie.fs.join(folder, name)).ok).toBe(true); return name }
        const old = put(`${day(40)} take 1.mgr`), shown = put(`${day(39)} take 1.mgr`), before = put(`${day(38)} take 1.mgr`)
        // As the talks made before a talk's file had no board: those a window still opens.
        expect(rec()._setTakeMetaForTests!(magerie.fs.join(folder, shown), "board", "")).toBe(true)
        const own = put(`${day(37)} my film.mgr`), recent = put(`${day(20)} take 1.mgr`), newer = put(`${day(10)} take 1.mgr`)
        expect(rec()._setTakeMetaForTests!(magerie.fs.join(folder, before), "kept", "")).toBe(true)
        const broken = `${day(36)} take 1.mgr`
        expect(magerie.fs.writeFile(magerie.fs.join(folder, broken), "not a take").ok).toBe(true)
        const written = put(`${day(35)} take 1.mgr`)
        expect(rec()._setTakeMetaForTests!(magerie.fs.join(folder, written), "state", "recording")).toBe(true)
        // A window shows one: at a launch the others go.
        const held = (name: string) => rec().heldOpen(dir, magerie.fs.join(folder, name))
        expect(held(shown)).toBe(false)
        expect(rec().openReplay(magerie.fs.join(folder, shown), magerie.fs.join(dir, "scratch.mage"), dir).ok).toBe(true)
        expect([held(shown), held(old)]).toEqual([true, false])
        await recoverTakes()
        const base = magerie.fs.basename
        expect(there()).toEqual([shown, before, own, broken, written, recent, newer, base(made)].sort())
        rec().closeReplay()
        // Its lock file is left, as a crash leaves one: that holds nothing, and goes.
        const locks = () => { const r = magerie.fs.readDir(dir); return r.ok ? r.value.filter((f) => /^open-.*\.lock$/.test(f.name)).length : -1 }
        expect(locks()).toBe(1)
        expect(held(shown)).toBe(false)
        expect(locks()).toBe(0)
        // The window is closed, and the next talk's end takes that one too.
        const second = (await talk()).path
        expect(there()).toEqual([before, own, broken, written, recent, newer, base(made), base(second)].sort())
        // Too many: the oldest first, until the rest fit.
        const size = magerie.fs.stat(second)
        _setTalksMostForTests(size.ok ? size.value.size * 3.5 : 0)
        const third = (await talk()).path
        expect(there()).toEqual([before, own, broken, written, base(made), base(second), base(third)].sort())
        _setTalksMostForTests(1)
        const fourth = (await talk()).path
        expect(there()).toEqual([before, own, broken, written, base(fourth)].sort())
    })

    test("a take a person started goes on through a talk and past its Stop", () => {
        const engine = voiceEngine()
        mountBoard()
        expect(startTake("call")).toBe(true)
        openVoicePanel()
        expect(startVoiceNote()).toBe(true)
        engine.say("Just a quick note", 1000)
        stopVoiceNote()
        expect(rec().isRecording()).toBe(true)
    })

    test("another board: its take is saved, and the talk goes on in one of the new board's", async () => {
        const engine = voiceEngine()
        mountBoard()
        openVoicePanel()
        expect(startVoiceNote()).toBe(true)
        engine.say("This is the first board", 4000)
        stopTakeForBoardSwitch()
        boardName = "Second"
        carryOnTake()
        await settle("the next take runs", () => rec().isRecording())
        const first = await lastTake()
        // The first one's end does not take the second one's place on screen.
        expect(getRecordState().recording).toBe(true)
        engine.say("And this is the second one", 4000)
        stopVoiceNote()
        const second = await lastTake(first)
        expect(rec().readTable(second.path, "take_meta")!.find((r) => r.key === "boardName")?.value).toBe("Second")
        const rows = voiceRows(second.path)
        expect(rows[0].do).toBe("on")
        expect(rows.filter((r) => r.do === "note").length).toBe(1)
    })

    const table = (path: string, name: string) => rec().readTable(path, name)!
    const talksIn = () => { const r = magerie.fs.readDir(magerie.fs.join(dir, "recordings")); return r.ok ? r.value.map((f) => f.name).filter((n) => n.endsWith(".mgr")).sort() : [] }
    async function talk(during: () => void = () => {}): Promise<NativeTakeResult> {
        const before = getRecordState().lastTake
        expect(saveTalk().started).toBe(true)
        during()
        talkSaved()
        return lastTake(before)
    }

    test("a talk's file has no board in it: the nodes are in its first keyframe, a file is a name, a size and a hash, and Replay says why not", async () => {
        mountBoard()
        const pasted = magerie.fs.join(dir, "secret plans.txt")
        magerie.fs.writeFile(pasted, "nobody reads this in the take")
        const t = await talk(() => {
            // No board to wait for: it records at once.
            expect(rec().isRecording()).toBe(true)
            notePaste("files", [pasted], undefined, { files: [pasted] })
        })
        expect(t.error ?? "").toBe("")
        expect(table(t.path, "take_meta").find((r) => r.key === "board")?.value).toBe("none")
        expect(rec().readTable(t.path, "manifest")).toBe(null)
        const paste = table(t.path, "take_payloads").find((r) => r.kind === "pasteFile")!
        expect([paste.name, paste.size, String(paste.hash).length]).toEqual(["secret plans.txt", 29, 64])
        expect(table(t.path, "take_chunks").length).toBe(0)
        const ui = rec().rows(t.path, "ui")
        expect(ui.ok && ui.rows.filter((r) => r.k === "paste").map((r) => r.files)).toEqual([["secret plans.txt"]])
        const opened = rec().openReplay(t.path, magerie.fs.join(dir, "scratch.mage"))
        expect(opened.ok ? "" : opened.error).toBe("This recording has no board in it.")
        expect(magerie.fs.exists(magerie.fs.join(dir, "scratch.mage"))).toBe(false)
        // A person's own take still holds its board.
        const before = getRecordState().lastTake
        expect(startTake("call")).toBe(true)
        stopTake("call")
        expect(table((await lastTake(before)).path, "take_meta").some((r) => r.key === "board")).toBe(false)
    })

    test("a large file ends and the next one goes on, on a clock of its own", async () => {
        mountBoard()
        expect(saveTalk().started).toBe(true)
        turnTalkFile()
        const first = rec().status()!.path
        _setTalkFileMostForTests(1)
        await settle("its tables are written", () => { const s = magerie.fs.stat(first); return s.ok && s.value.size > 1 })
        turnTalkFile()
        expect(rec().isRecording()).toBe(true)
        expect(rec().status()!.path === first).toBe(false)
        const one = await lastTake()
        talkSaved()
        const two = await lastTake(one)
        expect([one, two].map((t) => t.error ?? "")).toEqual(["", ""])
        expect(talksIn().length).toBe(2)
        // A person's own take is never cut.
        expect(startTake("call")).toBe(true)
        const own = rec().status()!.path
        turnTalkFile()
        expect(rec().status()!.path).toBe(own)
    })

    test("no switch, no carry on: a board opened with no take running starts none", async () => {
        mountBoard()
        stopTakeForBoardSwitch()
        carryOnTake()
        await settle("some turns pass", (() => { let n = 0; return () => ++n > 10 })())
        expect(rec().isRecording()).toBe(false)
    })
})
