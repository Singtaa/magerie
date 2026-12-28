// Record Mode phase 2 (docs/design/record-mode.md section 9): a take opened
// as a replay. The window loads a scratch clone of the take's board; the
// .mgr is only read, and the window never records, saves or reads as
// edited; the take, not its scratch board, joins the recents.

import React, { useRef, useState } from "react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, stubNative, gesture, advanceFrames, primaryModifier, wallSleep, click, getText, getRect, expectElement, auditLayout, settle } from "./framework"
import { openReplayWindow, replayWindow, replayTakePath, recordAvailable, isTakePath, playReplay, setRecordHost, replayHeld, replayReport, replayCost, RecorderPanel, replayPosition, resumeReplay, scrubReplay, replayLetsEdit } from "../src/record"
import type { ReplayBoardState, RecordUiState } from "../src/record"
import { VOLATILE_PARAM_KEYS, boardNow, forkTake, jobTurn, nextPaintVersion } from "../src/determinism"
import type { TakeFork } from "../src/determinism"
import type { NativeTakeTable, NativeTakeResult, NativeTakeCheckpointRow } from "../src/magerie-record"
import type { GraphHandle } from "../src/magerie"
import { View, TextInput } from "../src/magerie-react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { NodeGraphAction, GraphNode } from "../src/node-graph/types"
import { _resetReplayForTests, _stepReplayCheckForTests, setRecordState, _setTakesFolderForTests, recordAndReplayForTests } from "../src/record/testing"
import { ThemeProvider } from "../src/theme"
import { createDocument, openDocumentAt, useDocumentLifecycle } from "../src/document"
import type { DocumentGraph, UseDocumentLifecycleResult } from "../src/document"
import { getNodeRegistry } from "../src/nodes"

const fs = () => magerie.fs
const rec = () => magerie.record!

/** Stop, then wait for the writer to finish the file: the take's result. */
function stopped(via: "press" | "key" | "call"): NativeTakeResult {
    rec().stop(via)
    return rec()._finishEndingForTests!()!
}

let dir = ""
let seq = 0

/** A saved board with one node, and a take of it: the take's board is the
 *  board at Record. */
function makeTake(): string {
    const board = fs().join(dir, "Intro.mage")
    const created = createDocument(board, "Intro")
    if (!created.ok) throw new Error(created.error.message)
    created.value.updateGraph({
        nodes: [{ id: "n1", type: "noise", x: 120, y: 80, params: { scale: 3 } }],
        connections: [],
    } as unknown as DocumentGraph)
    const saved = created.value.save()
    created.value.close()
    if (!saved.ok) throw new Error(saved.error.message)
    expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: board, saveBeside: fs().join(dir, "Intro take") }).ok).toBe(true)
    magerie.injectHover(300, 300)
    return stopped("call").path
}

function bytesOf(path: string): Uint8Array {
    const r = fs().readFileBuffer(path)
    if (!r.ok) throw new Error(`cannot read ${path}`)
    return new Uint8Array(r.value)
}

describe("Record Mode: a take opens as a replay", () => {
    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-replay"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
    })
    afterEach(() => {
        if (rec().isRecording()) stopped("call")
        _resetReplayForTests()
    })

    test("the window loads the take's start from a scratch clone; the .mgr is never written", async () => {
        const take = makeTake()
        expect(take).toBe(fs().join(dir, "Intro take 1.mgr"))
        expect(isTakePath(take)).toBe(true)
        expect(rec().isTake(take)).toBe(true)
        expect(rec().isTake(fs().join(dir, "Intro.mage"))).toBe(false)
        const before = bytesOf(take)
        const mtime = fs().stat(take)
        if (!mtime.ok) throw new Error("no stat")

        const opened = openReplayWindow(take, fs().join(dir, "replays"))
        if (!opened.ok) throw new Error(opened.error)
        expect(replayTakePath()).toBe(take)
        expect(opened.replay.name).toBe("Intro take 1")
        expect(opened.replay.meta.state).toBe("done")
        expect(opened.replay.scratchPath.startsWith(fs().join(dir, "replays"))).toBe(true)
        expect(fs().exists(opened.replay.scratchPath)).toBe(true)

        // The board is the take's start: the saved board's node.
        const doc = await openDocumentAt(opened.replay.scratchPath, getNodeRegistry())
        if (!doc.ok) throw new Error(doc.error.message)
        try {
            expect(doc.value.document.graph.nodes.map((n) => [n.id, n.type, n.x, n.y])).toEqual([["n1", "noise", 120, 80]])
            // The player edits its copy, never the take.
            doc.value.updateGraph({ nodes: [], connections: [] } as unknown as DocumentGraph)
            expect(doc.value.save().ok).toBe(true)
        } finally {
            doc.value.close()
        }

        // A second open of the same window is refused.
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(false)
        const after = fs().stat(take)
        if (!after.ok) throw new Error("no stat")
        expect(after.value.modifiedAt).toBe(mtime.value.modifiedAt)
        expect(bytesOf(take)).toEqual(before)
    })

    test("a replay window does not record", () => {
        const take = makeTake()
        expect(recordAvailable()).toBe(true)
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        expect(recordAvailable()).toBe(false)
        const started = rec().start({ path: fs().join(dir, "again.mgr") })
        expect(started.ok).toBe(false)
        if (!started.ok) expect(started.error).toBe("a replay window does not record")
        // Back to a board: it records again.
        _resetReplayForTests()
        expect(replayWindow()).toBe(null)
        expect(rec().start({ path: fs().join(dir, "again.mgr") }).ok).toBe(true)
    })

    test("a file that is not a take does not open as one", () => {
        const board = fs().join(dir, "Plain.mage")
        const created = createDocument(board, "Plain")
        if (!created.ok) throw new Error(created.error.message)
        created.value.close()
        const opened = openReplayWindow(board, fs().join(dir, "replays"))
        expect(opened.ok).toBe(false)
        if (!opened.ok) expect(opened.error).toContain("is not a take")
        expect(replayWindow()).toBe(null)
    })

    test("the replay's document never reads as edited, joins the recents as its take, and shows the take's path", async () => {
        const take = makeTake()
        const shown: string[] = []
        const dirty: boolean[] = []
        stubNative(magerie.document!, "setFilePath", (p: string) => { shown.push(p) })
        stubNative(magerie.document!, "setDirty", (d: boolean) => { dirty.push(d) })
        const recents: unknown[] = []
        let life: UseDocumentLifecycleResult | null = null
        function Probe({ replayOf }: { replayOf: () => string | null }) {
            const l = useDocumentLifecycle({
                initialName: "Board",
                readStoredRecents: () => [],
                updateSettingsRef: { current: (p) => { recents.push(p) } },
                replayOf,
            })
            life = l
            return null
        }
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        const scratch = replayWindow()!.scratchPath
        mountTestHarness(<Probe replayOf={replayTakePath} />)
        await flushAll()
        life!.setFilePath(scratch)
        life!.setIsDirty(true)
        life!.addRecentDocument(scratch)
        await flushAll()
        expect(life!.isDirty).toBe(false)
        expect(dirty.every((d) => d === false)).toBe(true)
        expect(dirty.length > 0).toBe(true)
        expect(shown[shown.length - 1]).toBe(take)
        // File > Open Recent opens the replay again: the take, never the
        // scratch board.
        expect(recents.map((p) => (p as { recentDocuments: { path: string }[] }).recentDocuments.map((d) => d.path))).toEqual([[take]])

        // The same hook on a board: dirty, its own path, a recent. The
        // liveness half of the claims above.
        _resetReplayForTests()
        life!.setFilePath(fs().join(dir, "Intro.mage"))
        life!.setIsDirty(true)
        life!.addRecentDocument(fs().join(dir, "Intro.mage"))
        await flushAll()
        expect(life!.isDirty).toBe(true)
        expect(dirty[dirty.length - 1]).toBe(true)
        expect(shown[shown.length - 1]).toBe(fs().join(dir, "Intro.mage"))
        expect(recents.length).toBe(2)
        expect((recents[1] as { recentDocuments: { path: string }[] }).recentDocuments[0].path).toBe(fs().join(dir, "Intro.mage"))
    })
})

describe("Record Mode: a take a replay cannot read is refused whole", () => {
    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-replay"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
    })
    afterEach(() => {
        if (rec().isRecording()) stopped("call")
        _resetReplayForTests()
    })

    function writeBytes(path: string, bytes: Uint8Array): string {
        const copy = new Uint8Array(bytes.length)
        copy.set(bytes)
        const w = fs().writeFileBuffer(path, copy.buffer)
        if (!w.ok) throw new Error(w.error.message)
        return path
    }

    /** Refused, and nothing of the replay is left: the window is a board,
     *  it records, and no scratch board or pasted files stay. */
    function expectRefused(path: string, why: RegExp): void {
        const replays = fs().join(dir, "replays")
        const opened = openReplayWindow(path, replays)
        expect(opened.ok).toBe(false)
        if (opened.ok) return
        // The message itself on a miss, not "false".
        expect(why.test(opened.error) ? why.source : opened.error).toBe(why.source)
        expect(replayWindow()).toBe(null)
        expect(recordAvailable()).toBe(true)
        const listed = fs().exists(replays) ? fs().readDir(replays) : null
        expect(listed && listed.ok ? listed.value.map((e) => e.name) : []).toEqual([])
        const started = rec().start({ path: fs().join(dir, `after-${++seq}.mgr`), cloneFrom: fs().join(dir, "Intro.mage") })
        expect(started.ok).toBe(true)
        stopped("call")
    }

    test("a file that is not a take", () => {
        makeTake()
        const notes = fs().join(dir, "notes.mgr")
        expect(fs().writeFile(notes, "a shopping list").ok).toBe(true)
        expectRefused(notes, /^notes\.mgr is not a take$/)
    })

    test("a take cut short (a copy that stopped part way)", () => {
        const whole = bytesOf(makeTake())
        // The whole copy opens: the liveness half.
        const copy = writeBytes(fs().join(dir, "copy.mgr"), whole)
        expect(openReplayWindow(copy, fs().join(dir, "replays-whole")).ok).toBe(true)
        _resetReplayForTests()
        expectRefused(writeBytes(fs().join(dir, "cut.mgr"), whole.slice(0, Math.floor(whole.length / 2))), /^cut\.mgr is cut short \(\d+ of \d+ bytes\)$/)
    })

    test("a take from a newer Magerie names its format", () => {
        const take = makeTake()
        expect(rec()._setTakeMetaForTests!(take, "format", "4")).toBe(true)
        expectRefused(take, /^Intro take 1\.mgr is from a newer Magerie \(take format 4; this one reads 2 to 3\)$/)
    })

    test("a take from an older Magerie names its format", () => {
        const take = makeTake()
        expect(rec()._setTakeMetaForTests!(take, "format", "1")).toBe(true)
        expectRefused(take, /^Intro take 1\.mgr is from an older Magerie \(take format 1; this one reads 2 to 3\)$/)
    })

    test("a take still being recorded (a replay's reads would hold its writer's locks)", () => {
        const take = makeTake()
        expect(rec()._setTakeMetaForTests!(take, "state", "recording")).toBe(true)
        expectRefused(take, /^Intro take 1\.mgr is still being recorded$/)
    })

    test("a row the format cannot read refuses the take, in any row table", () => {
        // The liveness half: the take as written opens.
        const good = makeTake()
        expect(openReplayWindow(good, fs().join(dir, "replays-good")).ok).toBe(true)
        _resetReplayForTests()
        const bad: [NativeTakeTable, string, string][] = [
            ["input", "teleport", JSON.stringify({ t: 1, k: "teleport" })],
            ["deltas", "nodeMoved", "{\"t\":1,\"k\":\"nodeMoved\",\"g\":\"g\",\"node\":"],
            ["checkpoints", "checkpoint", JSON.stringify({ k: "checkpoint" })],
            ["keyframes", "keyframe", JSON.stringify({ t: 1, k: "keyframe", view: null })],
        ]
        for (const [table, kind, json] of bad) {
            const take = writeBytes(fs().join(dir, `bad-${table}.mgr`), bytesOf(good))
            expect(rec()._appendTakeRowForTests!(take, table, kind, json)).toBe(true)
            expectRefused(take, new RegExp(`^bad-${table}\\.mgr is damaged \\(row \\d+ of take_${table} does not read\\)$`))
        }
    })

    test("params a row names and the take lacks refuse the take", () => {
        const take = makeTake()
        const lost = "0123456789abcdef0123456789abcdef"
        expect(rec()._appendTakeRowForTests!(take, "deltas", "nodeAdded", JSON.stringify({ t: 1, k: "nodeAdded", g: "g", node: "x", type: "blur", label: "", x: 0, y: 0, w: -1, h: -1, rot: 0, flags: "", params: lost }))).toBe(true)
        expectRefused(take, new RegExp(`^Intro take 1\\.mgr is damaged \\(params ${lost} are missing\\)$`))
        const rows = rec().rows(take, "deltas")
        expect(rows.ok ? "read" : rows.error).toBe(`the take is damaged (params ${lost} are missing)`)
    })

    test("a take damaged inside, its size whole", () => {
        const whole = bytesOf(makeTake())
        // Every page past the first is noise: the header and the size hold.
        const damaged = whole.slice()
        for (let i = 4096; i < damaged.length; i++) damaged[i] = (i * 2654435761) >>> 24
        expectRefused(writeBytes(fs().join(dir, "noise.mgr"), damaged), /^noise\.mgr (is damaged|is not a take)/)
    })

    test("JS's meta fields cannot overwrite the recorder's own", () => {
        const board = fs().join(dir, "Intro.mage")
        makeTake()
        const started = rec().start({ path: fs().join(dir, "meta.mgr"), cloneFrom: board, metaJson: JSON.stringify({ format: "9", state: "done", boardName: "Intro" }) })
        expect(started.ok).toBe(true)
        const path = stopped("call").path
        const meta = Object.fromEntries((rec().readTable(path, "take_meta") ?? []).map((r) => [String(r.key), String(r.value)]))
        expect([meta.format, meta.boardName]).toEqual(["3", "Intro"])
        expect(openReplayWindow(path, fs().join(dir, "replays")).ok).toBe(true)
    })
})

/** Play the replay's take as fast as the frames go, to its end. A catch-up
 *  gives each press a frame of its own, so a long take takes many frames:
 *  the bound only stops a hang. */
function playToEnd(): void {
    expect(playReplay({ rate: 0 })).toBe(true)
    for (let i = 0; i < 5000 && magerie.record!.playStatus()!.playing; i++) advanceFrames(1)
    expect(magerie.record!.playStatus()!.playing).toBe(false)
}

describe("Record Mode: the player feeds a take's input back through the app's doors", () => {
    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-replay"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
    })
    afterEach(() => {
        if (rec().isRecording()) stopped("call")
        _resetReplayForTests()
        magerie.copyToClipboard("")
    })

    function boardFile(): string {
        const board = fs().join(dir, "Pad.mage")
        const created = createDocument(board, "Pad")
        if (!created.ok) throw new Error(created.error.message)
        created.value.close()
        return board
    }

    test("pointer, scroll and keys reach the same handlers, in order, with the same values", () => {
        const log: string[] = []
        let text = ""
        function Pad() {
            const [value, setValue] = useState("")
            text = value
            return (
                <View style={{ flex: 1 }}>
                    <View
                        testID="pad"
                        style={{ position: "absolute", left: 0, top: 0, width: 600, height: 400, backgroundColor: "#202020" }}
                        onPointerDown={(e) => { log.push(`down ${e.x},${e.y}`); e.currentTarget.setPointerCapture?.() }}
                        onPointerMove={(e) => { if (e.buttons) log.push(`drag ${e.x},${e.y}`) }}
                        onPointerUp={(e) => log.push(`up ${e.x},${e.y}`)}
                        onScroll={(e) => { log.push(`scroll ${e.deltaY}`) }}
                    />
                    <View style={{ position: "absolute", left: 0, top: 420, width: 300, height: 30 }}>
                        <TextInput testID="field" value={value} onChangeText={setValue} style={{ width: 300, height: 30 }} />
                    </View>
                </View>
            )
        }
        mountTestHarness(<Pad />)
        flushAll()
        const board = boardFile()
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: board, saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
        gesture().down(100, 120).moveTo(180, 160).up().run()
        magerie.injectScroll(300, 200, 0, 25)
        // A person focuses the field by clicking it: the take hears that.
        expect(magerie.injectClickOnElement("field")).toBe(true)
        flushAll()
        expect(magerie.getFocusedTestId()).toBe("field")
        expect(magerie.injectType("hi")).toBe(true)
        const take = stopped("call").path
        flushAll()
        const recorded = [...log]
        expect(recorded.slice(0, 1)).toEqual(["down 100,120"])
        expect(recorded).toContain("scroll 25")
        expect(text).toBe("hi")

        // Back to the start: an empty log and an empty field.
        log.length = 0
        magerie.setFocusByTestId("field")
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        magerie.setFocusByTestId("pad")
        flushAll()
        expect(text).toBe("")
        log.length = 0

        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        playToEnd()
        flushAll()
        expect(log).toEqual(recorded)
        expect(text).toBe("hi")
        const status = magerie.record!.playStatus()!
        expect(status.dispatched).toBe(status.rows)
    })

    test("a drag the OS cut short is cut short on replay: the lost capture, then a move with nothing held", () => {
        const log: string[] = []
        function Pad() {
            return (
                <View
                    testID="pad"
                    style={{ position: "absolute", left: 0, top: 0, width: 600, height: 400, backgroundColor: "#202020" }}
                    onPointerDown={(e) => { log.push(`down ${e.x},${e.y}`); e.currentTarget.setPointerCapture?.() }}
                    onPointerMove={(e) => { if (e.buttons) log.push(`drag ${e.x},${e.y}`) }}
                    onPointerUp={(e) => log.push(`up ${e.x},${e.y}`)}
                    onLostPointerCapture={() => log.push("lost")}
                />
            )
        }
        mountTestHarness(<Pad />)
        flushAll()
        const board = boardFile()
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: board, saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
        gesture().down(100, 120).moveTo(180, 160).run()
        expect(magerie.injectPointerCaptureLoss()).toBe(true)
        const take = stopped("call").path
        flushAll()
        const recorded = [...log]
        // Liveness: the take's drag lost its capture.
        expect(recorded[0]).toBe("down 100,120")
        expect(recorded[recorded.length - 1]).toBe("lost")
        log.length = 0
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        playToEnd()
        flushAll()
        expect(log).toEqual(recorded)
    })

    test("a replayed paste reads the take's clipboard, not the person's, and the node gets the take's id", () => {
        const added: GraphNode[] = []
        // The app pushes its board to a native graph, which the take hears:
        // the whole graph, one setGraph a change (syncGraphToNativeShadow).
        // This harness pushes the same way.
        const native = magerie.graph.create()!
        const mount = () => {
            added.length = 0
            native.setGraph([], [])
            mountTestHarness(
                <NodeGraphTestWrapper
                    initialGraph={{ nodes: [], connections: [] }}
                    onAction={(a: NodeGraphAction) => {
                        const nodes = a.type === "addNode" ? [a.node] : a.type === "addNodes" ? a.nodes : []
                        if (nodes.length === 0) return
                        added.push(...nodes)
                        native.setGraph(added.map((n) => ({ id: n.id, type: n.type, x: n.x, y: n.y, params: n.params as Record<string, unknown> })), [], { keepView: true })
                    }}
                />,
            )
            advanceFrames(2)
        }
        mount()
        const board = boardFile()
        magerie._setClipboardForTests?.({ text: "a note to self" })
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: board, saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
        magerie.injectKeyboardEvent("down", "v", "KeyV", primaryModifier())
        magerie.injectKeyboardEvent("up", "v", "KeyV", primaryModifier())
        advanceFrames(2)
        const take = stopped("call").path
        expect(added.map((n) => [n.type, (n.params as { text?: string }).text])).toEqual([["text", "a note to self"]])
        const recordedId = added[0].id

        // The person has copied something else since; a fresh board.
        magerie._setClipboardForTests?.({ text: "something else" })
        mount()
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        playToEnd()
        advanceFrames(2)
        expect(added.map((n) => [n.id, n.type, (n.params as { text?: string }).text])).toEqual([[recordedId, "text", "a note to self"]])
        // The person's clipboard is as they left it.
        expect(magerie.getClipboardText()).toBe("something else")
        native.release()
    })

    // Cold review finding 6: a catch-up (rate 0, a scrub) dispatched every
    // row up to the next graph change in one frame, with no layout between,
    // so a press on a control a hover had just shown found nothing there.
    // At real time a slow frame did the same.
    async function hoverThenPress(play: () => Promise<void>): Promise<number> {
        let presses = 0
        function Reveal() {
            const [hover, setHover] = useState(false)
            return (
                <View
                    testID="zone"
                    style={{ position: "absolute", left: 0, top: 0, width: 400, height: 300, backgroundColor: "#202020" }}
                    onPointerEnter={() => setHover(true)}
                    onPointerLeave={() => setHover(false)}
                >
                    {hover && (
                        <View
                            testID="revealed"
                            style={{ position: "absolute", left: 100, top: 100, width: 80, height: 40, backgroundColor: "#4060ff" }}
                            onPointerDown={() => { presses++ }}
                        />
                    )}
                </View>
            )
        }
        mountTestHarness(<View style={{ flex: 1 }}><Reveal /></View>)
        advanceFrames(2)
        magerie.injectHover(600, 500)
        advanceFrames(1)
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: boardFile(), saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
        magerie.injectHover(140, 120)
        advanceFrames(2)
        gesture().down(140, 120).up().run()
        advanceFrames(1)
        magerie.injectHover(600, 500)
        advanceFrames(1)
        const take = stopped("call").path
        expect(presses, "liveness: the take pressed the revealed button").toBe(1)

        presses = 0
        mountTestHarness(<View style={{ flex: 1 }}><Reveal /></View>)
        advanceFrames(2)
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        await play()
        flushAll()
        return presses
    }

    test("a catch-up gives the app a frame before each press: a button a hover shows is pressed on replay", async () => {
        expect(await hoverThenPress(async () => playToEnd())).toBe(1)
    })

    test("at real time a slow frame does too: the hover and the press due at once get a frame each", async () => {
        const presses = await hoverThenPress(async () => {
            expect(playReplay({ rate: 1 })).toBe(true)
            // One slow frame: the main thread busy (no frame runs) until the
            // whole take is due.
            const ticks = rec().playStatus()!.ticks
            const until = Date.now() + rec().playStatus()!.endMs + 200
            while (Date.now() < until) { /* the slow frame */ }
            for (let i = 0; i < 50 && rec().playStatus()!.playing; i++) advanceFrames(1)
            expect(rec().playStatus()!.playing).toBe(false)
            expect(rec().playStatus()!.ticks - ticks > 1, "the rows due at once ran over frames of their own").toBe(true)
        })
        expect(presses).toBe(1)
    })

    // A replay's JS timers ran on wall time, so a catch-up (or a
    // gate's hold) moved them against the input they followed.
    test("a timer the take's input set fires where the take had it: before the next press, even in a catch-up", async () => {
        let armedPresses = 0
        const timers: ReturnType<typeof setTimeout>[] = []
        function Arm() {
            const armed = useRef(false)
            return (
                <View
                    testID="arm"
                    style={{ position: "absolute", left: 0, top: 0, width: 400, height: 300, backgroundColor: "#202020" }}
                    onPointerDown={() => {
                        if (armed.current) armedPresses++
                        timers.push(setTimeout(function armAfterPress() { armed.current = true }, 200))
                    }}
                />
            )
        }
        mountTestHarness(<View style={{ flex: 1 }}><Arm /></View>)
        advanceFrames(2)
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: boardFile(), saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
        gesture().down(140, 120).up().run()
        await wallSleep(400)
        gesture().down(140, 120).up().run()
        advanceFrames(1)
        const take = stopped("call").path
        expect(armedPresses, "liveness: the take's second press found it armed").toBe(1)

        armedPresses = 0
        mountTestHarness(<View style={{ flex: 1 }}><Arm /></View>)
        advanceFrames(2)
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        try {
            playToEnd()
            flushAll()
            expect(armedPresses).toBe(1)
        } finally {
            for (const t of timers) clearTimeout(t)
        }
    })

    // Cold review finding 3: input is in window points, so a replay in a
    // window of another size presses somewhere else.
    test("a replay sizes its window to the take's at Play, and follows a resize the take made", () => {
        const size = () => magerie.getFramebufferSize?.() ?? null
        try {
            magerie.setWindowSize(1000, 700)
            mountTestHarness(<View style={{ flex: 1 }} />)
            advanceFrames(2)
            expect(size(), "liveness: the window takes the size").toEqual({ width: 1000, height: 700 })
            expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: boardFile(), saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
            advanceFrames(2)
            magerie.setWindowSize(1100, 720)
            advanceFrames(2)
            const take = stopped("call").path
            magerie.setWindowSize(1280, 800)
            advanceFrames(2)
            expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
            expect(playReplay({ rate: 1 })).toBe(true)
            expect(size(), "at Play: the take's size at its start").toEqual({ width: 1000, height: 700 })
            rec().pause()
            expect(playReplay({ rate: 0 })).toBe(true)
            for (let i = 0; i < 20 && rec().playStatus()!.playing; i++) advanceFrames(1)
            expect(size(), "after the take's resize").toEqual({ width: 1100, height: 720 })
        } finally {
            magerie.setWindowSize(1280, 800)
        }
    })
})

describe("Record Mode: a replay's graph changes gate the clock, and drift is snapped", () => {
    let wall = 0
    let board: ReplayBoardState = { nodes: [], wireIds: [] }

    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-replay"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
        wall = 0
        board = { nodes: [{ id: "n1", type: "noise", x: 0, y: 0, label: "", params: { scale: 3 } }], wireIds: [] }
        // The replay's board, as the app's host would show and set it.
        setRecordHost({
            getBoard: () => ({ filePath: "", name: "Pad", dirty: false }),
            bakeBoard: () => null,
            getUiState: () => ({ view: null, selection: [], tool: "pointer", subgraphPath: [] }),
            setView: () => {},
            getBoardState: (ids) => ({
                nodes: board.nodes.filter((n) => !ids || ids.includes(n.id)).map((n) => ({ ...n, params: { ...n.params } })),
                wireIds: [...board.wireIds],
            }),
            snapNode: (id, patch) => {
                const n = board.nodes.find((b) => b.id === id)!
                Object.assign(n, { ...patch, params: { ...n.params, ...patch.params } })
            },
            addNode: (node) => { board.nodes.push({ ...node }) },
            removeNode: (id) => { board.nodes = board.nodes.filter((n) => n.id !== id) },
            restartBoard: async () => false,
        })
    })
    afterEach(() => {
        if (rec().isRecording()) stopped("call")
        _resetReplayForTests()
        setRecordHost(null)
    })

    /** A take where Noise n1 moves, is renamed and gets a new scale, and a
     *  second node is added (through a native graph, as the app's board),
     *  and then the pointer moves: input after the changes. */
    async function graphTake(): Promise<string> {
        const board = fs().join(dir, "Pad.mage")
        const created = createDocument(board, "Pad")
        if (!created.ok) throw new Error(created.error.message)
        created.value.close()
        const native = magerie.graph.create()!
        native.setGraph([{ id: "n1", type: "noise", x: 0, y: 0, params: { scale: 3 } }], [])
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: board, saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
        native.moveNode("n1", 200, 100)
        native.setNodeLabel("n1", "Clouds")
        native.setNodeParams("n1", { scale: 5 }, ["scale"])
        native.addNode({ id: "n2", type: "noise", x: 40, y: 300, params: { scale: 1 } })
        await wallSleep(5)
        magerie.injectHover(300, 300)
        advanceFrames(1)
        const take = stopped("call").path
        native.release()
        return take
    }

    /** Frames and checks, as the app's would run, at the test's wall time. */
    function run(): void {
        for (let i = 0; i < 12; i++) {
            advanceFrames(1)
            _stepReplayCheckForTests()
        }
    }

    function play(take: string): void {
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        expect(playReplay({ rate: 0, now: () => wall })).toBe(true)
        run()
    }

    /** The hover after the changes is the take's last input row. */
    function hoverPlayed(): boolean {
        const s = rec().playStatus()!
        return s.next === s.rows
    }

    test("the clock waits at a change the board has not shown, and the wait is slip", async () => {
        play(await graphTake())
        const held = rec().playStatus()!
        expect(replayHeld()).toBe(true)
        // Playing, its clock at the gate, the input after the change not run.
        expect(held.playing).toBe(true)
        expect(held.gateMs >= 0).toBe(true)
        expect(held.nowMs).toBe(held.gateMs)
        expect(hoverPlayed()).toBe(false)

        // The board gets there (a slow pipeline, say) before the hold runs out.
        wall = 3000
        board.nodes[0] = { ...board.nodes[0], x: 200, y: 100, label: "Clouds", params: { scale: 5 } }
        board.nodes.push({ id: "n2", type: "noise", x: 40, y: 300, params: { scale: 1 } })
        run()
        expect(replayHeld()).toBe(false)
        expect(hoverPlayed()).toBe(true)
        expect(rec().playStatus()!.playing).toBe(false)
        const report = replayReport()
        expect(report.map((l) => l.text)).toEqual([`slip: held 3.0 s at ${(report[0].t / 1000).toFixed(1)} s`])
    })

    test("a change the board never shows is snapped to the take's and reported as drift", async () => {
        play(await graphTake())
        expect(replayHeld()).toBe(true)
        wall = 9000
        run()
        // Still inside the hold: nothing snapped, the input still waits.
        expect(board.nodes.map((n) => [n.id, n.x, n.y])).toEqual([["n1", 0, 0]])
        expect(hoverPlayed()).toBe(false)

        // Past the hold: the misses at the gate snap; the ones after them
        // wait a second each, not ten, once the replay has drifted.
        for (wall = 10_100; wall <= 15_100 && rec().playStatus()!.playing; wall += 1100) run()
        expect(rec().playStatus()!.playing).toBe(false)
        expect(hoverPlayed()).toBe(true)
        expect(board.nodes.map((n) => [n.id, n.x, n.y, n.label, n.params.scale])).toEqual([
            ["n1", 200, 100, "Clouds", 5],
            ["n2", 40, 300, "", 1],
        ])
        const texts = replayReport().map((l) => l.text)
        // Named as the take had it when the move came due: the rename after
        // it, a microsecond later or in the same one.
        expect(texts.some((t) => /^drift: (noise n1|"Clouds") at \(0, 0\), take \(200, 100\); snapped$/.test(t))).toBe(true)
        expect(texts).toContain("drift: \"Clouds\" named \"\", take \"Clouds\"; snapped")
        expect(texts).toContain("drift: \"Clouds\" scale differ; snapped")
        expect(texts.some((t) => t.startsWith("drift: noise n2") && t.endsWith("missing; snapped"))).toBe(true)
        expect(texts.some((t) => t.startsWith("slip:"))).toBe(false)
    })

    /** A take of changes to n1 made with no input between them, then a
     *  hover: the changes one input made (as in a real take). */
    async function changesTake(change: (native: GraphHandle) => void): Promise<string> {
        const board = fs().join(dir, "Pad.mage")
        const created = createDocument(board, "Pad")
        if (!created.ok) throw new Error(created.error.message)
        created.value.close()
        const native = magerie.graph.create()!
        native.setGraph([{ id: "n1", type: "noise", x: 0, y: 0, params: { scale: 3 } }], [])
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: board, saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
        change(native)
        await wallSleep(5)
        magerie.injectHover(300, 300)
        advanceFrames(1)
        const take = stopped("call").path
        native.release()
        return take
    }

    test("a param only the engine holds (a stroke's paintVersion) is not waited for: the board's graph never shows it", async () => {
        const take = await changesTake((native) => native.setNodeParams("n1", { paintVersion: 2 }, ["paintVersion"]))
        // Liveness: the take has the change.
        const deltas = rec().rows(take, "deltas")
        expect(deltas.ok && deltas.rows.some((d) => d.k === "params" && d.values.paintVersion === 2)).toBe(true)
        play(take)
        expect(hoverPlayed()).toBe(true)
        expect(replayReport().map((l) => l.text)).toEqual([])
        // The count is the window's and never saved: a replay from the take's
        // start counts n1's commits on from where the take's began (its first
        // paintVersion, 2, less the commit that sent it), so its next sends 2,
        // as the take's did, and the checkpoints' hashes match.
        expect(nextPaintVersion("n1")).toBe(2)
    })

    test("a change a later one overrides before the next input row is met by the board showing the later", async () => {
        // A drag-out's new Image: its layers set, then set again 0.1 ms on.
        const take = await changesTake((native) => {
            native.setNodeParams("n1", { scale: 5 }, ["scale"])
            native.setNodeParams("n1", { scale: 7 }, ["scale"])
        })
        const deltas = rec().rows(take, "deltas")
        expect(deltas.ok && deltas.rows.filter((d) => d.k === "params").map((d) => d.k === "params" && d.values.scale)).toEqual([5, 7])
        // The replay's board went straight to the last (it never showed 5).
        board.nodes[0] = { ...board.nodes[0], params: { scale: 7 } }
        play(take)
        expect(replayHeld()).toBe(false)
        expect(hoverPlayed()).toBe(true)
        expect(replayReport().map((l) => l.text)).toEqual([])
    })
})

describe("Record Mode: a replay checks its board at each of the take's checkpoints", () => {
    // The replay's board twice over, as the app's host has it: the JS nodes
    // its check reads and the native graph its hashes walk.
    let board: ReplayBoardState = { nodes: [], wireIds: [] }
    let graph: GraphHandle | null = null
    let ui: RecordUiState = { view: { x: 0, y: 0, scale: 1 }, selection: [], tool: "pointer", subgraphPath: [] }
    let boardFile = ""
    // The board's wires as getLiveGraph hands them (liveReach reads them).
    let liveWires: { fromNodeId: string; toNodeId: string }[] = []

    beforeEach(() => {
        boardFile = ""
        dir = fs().join(fs().processCacheDir("record-replay"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
        board = { nodes: [], wireIds: [] }
        ui = { view: { x: 0, y: 0, scale: 1 }, selection: [], tool: "pointer", subgraphPath: [] }
        rec().setVolatileParamKeys(VOLATILE_PARAM_KEYS)
        setRecordHost({
            getBoard: () => ({ filePath: boardFile, name: "Pad", dirty: false }),
            bakeBoard: () => null,
            getUiState: () => ({ ...ui, view: ui.view ? { ...ui.view } : null }),
            setView: () => {},
            getBoardState: (ids) => ({
                nodes: board.nodes.filter((n) => !ids || ids.includes(n.id)).map((n) => ({ ...n, params: { ...n.params } })),
                wireIds: [...board.wireIds],
            }),
            getBoardHashes: (withEntries) => rec().boardHashes(withEntries),
            getLiveGraph: () => ({ nodes: board.nodes, connections: liveWires }),
            snapNode: () => {},
            addNode: () => {},
            removeNode: () => {},
            restartBoard: async () => false,
        })
        liveWires = []
    })
    afterEach(() => {
        if (rec().isRecording()) stopped("call")
        _resetReplayForTests()
        setRecordHost(null)
        _setTakesFolderForTests(null)
        graph?.release()
        graph = null
    })

    /** A node on both boards, or its params changed on both. */
    function put(id: string, type: string, params: Record<string, unknown>): void {
        const n = board.nodes.find((b) => b.id === id)
        if (n) {
            n.params = { ...n.params, ...params }
            graph!.setNodeParams(id, n.params, Object.keys(params))
            return
        }
        board.nodes.push({ id, type, x: 0, y: 0, label: "", params: { ...params } })
        graph!.addNode({ id, type, x: 0, y: 0, params })
    }

    /** A take where Noise n1's scale goes to 5, a checkpoint passes, then
     *  its octaves go to 4. Its graph is gone after: the replay's is new. */
    async function paramTake(): Promise<string> {
        const file = fs().join(dir, "Pad.mage")
        const created = createDocument(file, "Pad")
        if (!created.ok) throw new Error(created.error.message)
        created.value.close()
        graph = magerie.graph.create()!
        put("n1", "noise", { scale: 3, lastBakeAt: 1 })
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: file, saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
        await wallSleep(5)
        put("n1", "noise", { scale: 5 })
        await wallSleep(5)
        rec().note("checkpoint", JSON.stringify(ui))
        await wallSleep(5)
        put("n1", "noise", { octaves: 4 })
        await wallSleep(5)
        const take = stopped("call").path
        graph.release()
        // The replay's board: the take's at Record.
        board = { nodes: [], wireIds: [] }
        graph = magerie.graph.create()!
        put("n1", "noise", { scale: 3, lastBakeAt: 1 })
        return take
    }

    function step(): void {
        advanceFrames(1)
        _stepReplayCheckForTests()
    }

    /** Play until the gate holds at the scale change, which the board then
     *  shows (with `then`), and on to the take's end. */
    function playWith(take: string, then: () => void): void {
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        expect(playReplay({ rate: 0, now: () => 0 })).toBe(true)
        for (let i = 0; i < 20 && !replayHeld(); i++) step()
        expect(replayHeld()).toBe(true)
        then()
        for (let i = 0; i < 40 && (rec().playStatus()!.playing || replayCost().checkpoints < 3); i++) step()
        expect(rec().playStatus()!.playing).toBe(false)
    }

    test("a node a live node's output reaches goes its own way as expected, not drift", async () => {
        const take = await paramTake()
        playWith(take, () => {
            // The take's own changes to n1, so only the new nodes differ.
            put("n1", "noise", { scale: 5, octaves: 4 })
            put("w1", "webpage", { url: "https://example.com" })
            put("n5", "noise", { scale: 2 })
            put("n6", "noise", { scale: 2 })
            liveWires = [{ fromNodeId: "w1", toNodeId: "n5" }]
        })
        const report = replayReport()
        expect(report.filter((l) => l.kind === "expected").map((l) => l.text).sort()).toEqual([
            "expected: noise n5 on the board, not in the take",
            "expected: webpage w1 on the board, not in the take",
        ])
        // Liveness: the same change on a node no live one reaches is drift.
        expect(report.filter((l) => l.kind === "drift").map((l) => l.text)).toEqual(["drift: noise n6 on the board, not in the take"])
    })

    test("a board that matches the take, its volatile keys aside, has no drift, though it showed a change sooner", async () => {
        const take = await paramTake()
        const rows = rec().rows(take, "checkpoints")
        expect(rows.ok && rows.rows.length).toBe(3)
        playWith(take, () => {
            // The bake's time differs (volatile), and the octaves land
            // before the checkpoint the take had them after.
            put("n1", "noise", { scale: 5, lastBakeAt: 2, octaves: 4 })
        })
        expect(replayCost().checkpoints).toBe(3)
        expect(replayReport()).toEqual([])
    })

    test("a board that goes its own way is drift, with which node, which params and the view", async () => {
        const take = await paramTake()
        let at = -1
        playWith(take, () => {
            at = rec().playStatus()!.nowMs
            put("n1", "noise", { scale: 5, octaves: 4, seed: 7 })
            put("n3", "noise", { scale: 1 })
            put("n4", "webpage", { url: "https://example.com" })
            ui = { ...ui, view: { x: 50, y: 0, scale: 1 } }
        })
        expect(replayCost().checkpoints).toBe(3)
        const report = replayReport()
        const texts = report.map((l) => l.text)
        expect(texts).toContain("drift: noise n1 seed differ")
        expect(texts).toContain("drift: noise n3 on the board, not in the take")
        expect(texts).toContain("drift: view at (50, 0) x1.00, take (0, 0) x1.00")
        expect(report.filter((l) => l.kind === "expected").map((l) => l.text)).toEqual(["expected: webpage n4 on the board, not in the take"])
        expect(report.filter((l) => l.kind === "drift")).toHaveLength(3)
        // At the checkpoint that first had them: the one after the change.
        const middle = (rec().rows(take, "checkpoints") as { ok: true; rows: NativeTakeCheckpointRow[] }).rows[1].t
        expect(middle > at).toBe(true)
        for (const l of report) expect(l.t).toBe(middle)
    })

    // The paint drift: a handler that reads the board clock during
    // an input read the running clock, a little past its row at Record and
    // up to a frame past it at Play.
    test("a handler reads the board clock at its input's row time, the same at Record and in the replay", async () => {
        const file = fs().join(dir, "Pad.mage")
        const created = createDocument(file, "Pad")
        if (!created.ok) throw new Error(created.error.message)
        created.value.close()
        boardFile = file
        _setTakesFolderForTests(fs().join(dir, "takes"))
        const read: number[][] = []
        let run: number[] = []
        function Clocked() {
            return (
                <View
                    testID="clocked"
                    style={{ position: "absolute", left: 0, top: 0, width: 400, height: 300, backgroundColor: "#202020" }}
                    onPointerDown={() => run.push(boardNow())}
                    onPointerUp={() => run.push(boardNow())}
                />
            )
        }
        const trip = await recordAndReplayForTests({
            setUp: () => {
                if (run.length) read.push(run)
                run = []
                graph?.release()
                board = { nodes: [], wireIds: [] }
                graph = magerie.graph.create()!
                put("n1", "noise", { scale: 3 })
                mountTestHarness(<View style={{ flex: 1 }}><Clocked /></View>)
                advanceFrames(2)
            },
            act: async () => {
                gesture().down(140, 120).up().run()
                await wallSleep(30)
                gesture().down(200, 150).up().run()
                advanceFrames(1)
            },
            frame: () => advanceFrames(1),
            scratchDir: fs().join(dir, "replays"),
        })
        read.push(run)
        expect(read[0].length, "liveness: the take's handlers read the clock").toBe(4)
        expect(read[1]).toEqual(read[0])
        expect(trip.report).toEqual([])
    })

    test("the round trip helper records a take through the app's flow, replays it and returns the report", async () => {
        const file = fs().join(dir, "Pad.mage")
        const created = createDocument(file, "Pad")
        if (!created.ok) throw new Error(created.error.message)
        created.value.close()
        boardFile = file
        _setTakesFolderForTests(fs().join(dir, "takes"))
        let setUps = 0
        const trip = (extraOnReplay: boolean) => recordAndReplayForTests({
            setUp: () => {
                graph?.release()
                board = { nodes: [], wireIds: [] }
                graph = magerie.graph.create()!
                put("n1", "noise", { scale: 3 })
                // The replay's board has a node the take's never had.
                if (extraOnReplay && ++setUps === 2) put("n9", "noise", { scale: 1 })
            },
            act: async () => {
                for (let i = 0; i < 5; i++) magerie.injectHover(100 + i * 10, 100)
                await wallSleep(5)
            },
            frame: () => advanceFrames(1),
            scratchDir: fs().join(dir, "replays"),
        })

        const same = await trip(false)
        expect(isTakePath(same.take)).toBe(true)
        expect(same.cost.checkpoints >= 2).toBe(true)
        expect(same.report).toEqual([])

        const other = await trip(true)
        expect(other.cost.checkpoints >= 2).toBe(true)
        expect(other.report.map((l) => l.text)).toEqual(["drift: noise n9 on the board, not in the take"])
    })

    /** A take where a press starts a job, the job reaches its turn 0 30 ms
     *  later, and a second press follows 30 ms after that. `onReplay` says
     *  when the replay's job reaches the turn: at its press (ahead of the
     *  take), `n` frames after it (behind), never, or at turn 0 and then at
     *  a turn the take lacks. */
    async function jobTrip(onReplay: "press" | "never" | "extra" | { frames: number }) {
        const file = fs().join(dir, "Pad.mage")
        const created = createDocument(file, "Pad")
        if (!created.ok) throw new Error(created.error.message)
        created.value.close()
        boardFile = file
        _setTakesFolderForTests(fs().join(dir, "takes"))
        let setUps = 0
        let presses = 0
        let fork: TakeFork | null = null
        let frames = 0
        let reached = false
        const went: { presses: number; nextMs: number | null }[] = []
        const waiting: { presses: number; nowMs: number }[] = []
        const reach = (k = 0) => {
            const f = fork!
            const go = () => went.push({ presses, nextMs: rec().playStatus()?.nextMs ?? null })
            const wait = jobTurn(f, k)
            if (wait) void wait.then(go)
            else go()
        }
        function Pad() {
            return (
                <View
                    testID="pad"
                    style={{ position: "absolute", left: 0, top: 0, width: 400, height: 300, backgroundColor: "#202020" }}
                    onPointerDown={() => {
                        presses++
                        if (presses !== 1) return
                        fork = forkTake("bake")
                        if (setUps === 2 && (onReplay === "press" || onReplay === "extra")) {
                            reached = true
                            reach()
                            if (onReplay === "extra") reach(7)
                        }
                    }}
                />
            )
        }
        const trip = await recordAndReplayForTests({
            setUp: () => {
                setUps++
                presses = 0
                fork = null
                frames = 0
                reached = false
                graph?.release()
                board = { nodes: [], wireIds: [] }
                graph = magerie.graph.create()!
                put("n1", "noise", { scale: 3 })
                mountTestHarness(<View style={{ flex: 1 }}><Pad /></View>)
                advanceFrames(2)
            },
            act: async () => {
                gesture().down(140, 120).up().run()
                await wallSleep(30)
                reach()
                await wallSleep(30)
                gesture().down(200, 150).up().run()
                advanceFrames(1)
            },
            frame: () => {
                advanceFrames(1)
                if (setUps !== 2 || !fork || reached || typeof onReplay !== "object") return
                if (++frames < onReplay.frames) {
                    waiting.push({ presses, nowMs: rec().playStatus()?.nowMs ?? 0 })
                    return
                }
                reached = true
                reach()
            },
            scratchDir: fs().join(dir, "replays"),
        })
        const ui = rec().rows(trip.take, "ui")
        const turns = (ui.ok ? ui.rows : []).filter((u) => u.k === "jobTurn")
        const input = rec().rows(trip.take, "input")
        const downs = (input.ok ? input.rows : []).filter((r) => r.k === "ptr" && (r as { e?: string }).e === "down").map((r) => r.t)
        return { trip, went, waiting, turns, downs, presses: () => presses }
    }

    test("a job's turn is in the take where it fell among the rows", async () => {
        const { turns, downs, went } = await jobTrip("press")
        expect(turns.map((u) => (u.d as { k: number }).k)).toEqual([0])
        // The job is named by its fork's salt: the take's, then the purpose.
        expect(/\|bake#\d+$/.test((turns[0].d as { job: string }).job)).toBe(true)
        expect(downs).toHaveLength(2)
        // After the first press, before the second.
        expect(turns[0].t > downs[0] && turns[0].t < downs[1]).toBe(true)
        // Liveness: the job went on at Record, after the first press only.
        expect(went[0].presses).toBe(1)
    })

    test("a replay's job ahead of the take waits at its turn for the rows before it, and goes on before the rows after", async () => {
        const { trip, went, downs } = await jobTrip("press")
        expect(went).toHaveLength(2)
        // It went on with the second press still to come, as at Record.
        expect(went[1]).toEqual({ presses: 1, nextMs: downs[1] })
        expect(trip.report).toEqual([])
    })

    test("a replay's job behind the take holds the rows after its turn until it gets there", async () => {
        const { trip, went, waiting, turns, downs, presses } = await jobTrip({ frames: 40 })
        // 40 frames of 16 ms: without the hold, the second press (30 ms past
        // the turn) would have played long before.
        expect(waiting.length).toBe(39)
        expect(waiting.every((w) => w.presses === 1 && w.nowMs <= turns[0].t)).toBe(true)
        expect(went[1]).toEqual({ presses: 1, nextMs: downs[1] })
        expect(presses()).toBe(2)
        expect(trip.report).toEqual([])
    })

    test("a turn the replay's job never reaches is drift, and the take plays on", async () => {
        const { trip, turns, presses } = await jobTrip("never")
        const job = (turns[0].d as { job: string }).job
        expect(trip.report.map((l) => l.text)).toEqual([`drift: job ${job} turn 0 never came; lifted`])
        expect(presses()).toBe(2)
    })

    test("a turn the take does not have is drift, and goes on at once", async () => {
        const { trip, went, turns } = await jobTrip("extra")
        const job = (turns[0].d as { job: string }).job
        expect(trip.report.map((l) => l.text)).toEqual([`drift: job ${job} turn 7 is not in the take`])
        expect(went.length).toBe(3)
    })
})

describe("Record Mode: what recording and replay cost the main thread", () => {
    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-replay"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
    })
    afterEach(() => {
        if (rec().isRecording()) stopped("call")
        _resetReplayForTests()
    })

    // Budgets, generous for a shared machine: a pointer move costs the
    // recorder a few µs and the player under one (both measured 5 Nov).
    const RECORD_HOOK_US_MEAN = 50
    const PLAYER_US_PER_ROW = 20
    const MOVES = 1500

    test("a long take: the recorder's hooks and the player's own work stay inside their budgets", () => {
        const board = fs().join(dir, "Pad.mage")
        const created = createDocument(board, "Pad")
        if (!created.ok) throw new Error(created.error.message)
        created.value.close()
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: board, saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
        for (let i = 0; i < MOVES; i++) magerie.injectHover(100 + (i % 400), 100 + Math.floor(i / 400) * 10)
        const live = rec().status()!.cost
        expect(live.calls >= MOVES).toBe(true)
        const take = stopped("call").path
        const meta = Object.fromEntries((rec().readTable(take, "take_meta") ?? []).map((r) => [String(r.key), String(r.value)]))
        const recorded = JSON.parse(meta.cost) as { calls: number; mainMs: number; meanUs: number; maxUs: number; maxIn: string }
        console.log(`[cost] record: ${recorded.calls} hooks, ${recorded.mainMs} ms, mean ${recorded.meanUs} us, max ${recorded.maxUs} us in ${recorded.maxIn}`)
        expect(recorded.calls >= MOVES).toBe(true)
        expect(recorded.meanUs < RECORD_HOOK_US_MEAN).toBe(true)

        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        playToEnd()
        const s = rec().playStatus()!
        expect(s.dispatched >= MOVES).toBe(true)
        const perRow = (s.ownUsMean * s.ticks) / s.dispatched
        console.log(`[cost] play: ${s.dispatched} rows in ${s.ticks} ticks, own ${perRow.toFixed(2)} us a row (max tick ${s.ownUsMax} us), handlers ${s.doorsMs} ms, open ${s.loadMs} ms`)
        expect(s.ticks > 0).toBe(true)
        expect(perRow < PLAYER_US_PER_ROW).toBe(true)
        _stepReplayCheckForTests()
        const c = replayCost()
        expect(c.steps > 0).toBe(true)
        expect(c.ticks).toBe(s.ticks)
    })
})

describe("Record Mode: the replay's face plays, pauses, scrubs and continues", () => {
    const log: string[] = []
    let restarts = 0
    let baked: string[] = []
    // Polls a bake answers "pending" before its board lands.
    let bakePending = 0
    let polls = 0

    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-replay"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
        log.length = 0
        restarts = 0
        baked = []
        bakePending = 0
        polls = 0
        setRecordHost({
            getBoard: () => ({ filePath: "", name: "Pad", dirty: false }),
            bakeBoard: (path) => {
                baked.push(path)
                return {
                    poll: () => {
                        if (++polls <= bakePending) return "pending"
                        return fs().writeFile(path, "baked").ok ? { ok: true } : { ok: false, error: "no disk" }
                    },
                }
            },
            getUiState: () => ({ view: null, selection: [], tool: "pointer", subgraphPath: [] }),
            setView: () => {},
            getBoardState: () => ({ nodes: [], wireIds: [] }),
            snapNode: () => {},
            addNode: () => {},
            removeNode: () => {},
            // A scrub back starts the board again: here the pad's log.
            restartBoard: async () => {
                restarts++
                log.length = 0
                return true
            },
        })
    })
    afterEach(() => {
        if (rec().isRecording()) stopped("call")
        _resetReplayForTests()
        setRecordHost(null)
        setRecordState({ lastTake: null, error: null })
    })

    function Pad() {
        return (
            <ThemeProvider>
                <View style={{ flex: 1 }}>
                    <View
                        testID="pad"
                        style={{ position: "absolute", left: 300, top: 0, width: 600, height: 400, backgroundColor: "#202020" }}
                        onPointerDown={(e) => log.push(`down ${e.x},${e.y}`)}
                        onPointerMove={(e) => log.push(`move ${e.x},${e.y}`)}
                    />
                    <RecorderPanel />
                </View>
            </ThemeProvider>
        )
    }

    /** Three hovers on the pad, about 150 ms apart: a take long enough to
     *  pause and scrub inside. */
    async function hoverTake(): Promise<{ take: string; times: number[] }> {
        const board = fs().join(dir, "Pad.mage")
        const created = createDocument(board, "Pad")
        if (!created.ok) throw new Error(created.error.message)
        created.value.close()
        // The pointer at Record is off the pad: the take's first hover there
        // stays out of the pad's log.
        magerie.injectHover(10, 10)
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: board, saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
        for (const x of [400, 500, 700]) {
            magerie.injectHover(x, 200)
            await wallSleep(150)
        }
        const take = stopped("call").path
        const times = parsed(take).filter((r) => r.k === "ptr").map((r) => Number(r.t))
        expect(times.length).toBe(3)
        return { take, times }
    }

    function parsed(take: string): Record<string, unknown>[] {
        const read = rec().rows(take, "input")
        return read.ok ? (read.rows as unknown as Record<string, unknown>[]) : []
    }

    /** Frames until `done` resolves, as the app's frame loop would run. */
    async function pump<T>(done: Promise<T>): Promise<T> {
        let settled = false
        void done.finally(() => { settled = true })
        for (let i = 0; i < 400 && !settled; i++) {
            advanceFrames(1)
            await wallSleep(5)
        }
        expect(settled).toBe(true)
        return done
    }

    test("the face shows Play, the time, the scrubber and Continue, laid out in the panel", async () => {
        const { take } = await hoverTake()
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        mountTestHarness(<Pad />)
        await flushAll()
        for (const id of ["replay-play-button", "replay-time", "replay-scrubber", "replay-continue-button"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("recorder-panel")
        }
        expectElement("replay-time").toMeetWCAG("AA")
        expect(getText("replay-time")).toBe("0:00 / 0:00")
        expect(auditLayout("recorder-panel").filter((i) => i.severity === "error")).toHaveLength(0)
        // No Record on a replay's face: a replay window never records.
        expect(magerie.findElementByTestId("recorder-record-button") ?? null).toBe(null)
    })

    test("a recovered, incomplete or other-scale take says so above the panel; a whole one says nothing", async () => {
        const { take } = await hoverTake()
        // A take made through the app keeps the brush in hand (record-paint-state).
        expect(rec()._setTakeMetaForTests!(take, "paint", JSON.stringify({ tool: "pointer", color: "#7c3aed", tools: {} }))).toBe(true) // eslint-disable-line magerie/no-raw-hex-colors -- the app's launch colour
        expect(openReplayWindow(take, fs().join(dir, "replays-whole")).ok).toBe(true)
        mountTestHarness(<Pad />)
        await flushAll()
        // Liveness: the face is up, with no note.
        expectElement("replay-play-button").toBeVisible()
        expect(magerie.findElementByTestId("replay-note") ?? null).toBe(null)
        _resetReplayForTests()

        const shown = magerie.getDevicePixelRatio()
        expect(rec()._setTakeMetaForTests!(take, "state", "recovered")).toBe(true)
        expect(rec()._setTakeMetaForTests!(take, "devicePixelRatio", String(shown + 1))).toBe(true)
        expect(openReplayWindow(take, fs().join(dir, "replays-recovered")).ok).toBe(true)
        mountTestHarness(<Pad />)
        await flushAll()
        expect(getText("replay-note-text")).toBe(`Recovered after a crash. Recorded at ${shown + 1}x, shown at ${shown}x.`)
        expectElement("replay-note").toBeVisible()
        expectElement("replay-note").toBeInsideOf("recorder-panel-container")
        expectElement("replay-note-text").toMeetWCAG("AA")
        expect(getRect("replay-note").y + getRect("replay-note").height <= getRect("recorder-panel").y).toBe(true)
        expect(auditLayout("recorder-panel-container").filter((i) => i.severity === "error")).toHaveLength(0)
        _resetReplayForTests()

        expect(rec()._setTakeMetaForTests!(take, "state", "incomplete")).toBe(true)
        expect(rec()._setTakeMetaForTests!(take, "error", "a pasted file could not be read: moved-away.png")).toBe(true)
        expect(rec()._setTakeMetaForTests!(take, "devicePixelRatio", String(shown))).toBe(true)
        expect(openReplayWindow(take, fs().join(dir, "replays-incomplete")).ok).toBe(true)
        mountTestHarness(<Pad />)
        await flushAll()
        expect(getText("replay-note-text")).toBe("Incomplete. A pasted file could not be read: moved-away.png.")
    })

    test("Play plays the take in real time; a person's press on the board pauses it and is not the board's", async () => {
        const { take, times } = await hoverTake()
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        mountTestHarness(<Pad />)
        await flushAll()
        log.length = 0
        click("replay-play-button")
        await pump(new Promise<void>((resolve) => {
            const poll = () => (log.length > 0 ? resolve() : magerie.setRealTimeout(poll, 5))
            poll()
        }))
        expect(log[0]).toBe("move 400,200")
        expect(rec().playStatus()!.playing).toBe(true)

        // A person presses on the board: the take pauses there, the press is
        // dropped, and the rest of the take does not play.
        expect(magerie.injectClickOnElement("pad")).toBe(true)
        const paused = rec().playStatus()!
        expect(paused.playing).toBe(false)
        expect(paused.pausedByPerson).toBe(true)
        expect(paused.nowMs < times[2]).toBe(true)
        await wallSleep(400)
        advanceFrames(2)
        expect(log.some((l) => l.startsWith("down"))).toBe(false)
        expect(log.includes("move 700,200")).toBe(false)
        expect(replayLetsEdit()).toBe(false)

        // Play goes on from there, to the end.
        await pump(resumeReplay())
        await pump(new Promise<void>((resolve) => {
            const poll = () => (!rec().playStatus()!.playing ? resolve() : magerie.setRealTimeout(poll, 5))
            poll()
        }))
        expect(log.filter((l) => l.startsWith("move ") && l.endsWith(",200"))).toEqual(["move 400,200", "move 500,200", "move 700,200"])
        expect(replayLetsEdit()).toBe(false)
    })

    test("a scrub forward runs the input up to its time; back, the board starts again and runs up to it", async () => {
        const { take, times } = await hoverTake()
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        mountTestHarness(<Pad />)
        await flushAll()
        log.length = 0
        const between = (times[1] + times[2]) / 2
        expect(await pump(scrubReplay(between))).toBe(true)
        // The status prints take time to a tenth of a ms.
        const near = (a: number, b: number) => Math.abs(a - b) <= 0.1
        let pos = replayPosition()!
        expect([near(pos.nowMs, between), pos.playing]).toEqual([true, false])
        expect(log.filter((l) => l.startsWith("move "))).toEqual(["move 400,200", "move 500,200"])
        // A scrub forward never restarts the board.
        expect(restarts).toBe(0)

        const early = (times[0] + times[1]) / 2
        expect(await pump(scrubReplay(early))).toBe(true)
        pos = replayPosition()!
        expect([near(pos.nowMs, early), pos.playing]).toEqual([true, false])
        expect(restarts).toBe(1)
        expect(log.filter((l) => l.startsWith("move "))).toEqual(["move 400,200"])
        await flushAll()
        expect(getText("replay-time")).toBe("0:00 / 0:00")
    })

    test("Continue from here bakes the board for a new window; with no window to open (a test), it says so and keeps nothing", async () => {
        const { take } = await hoverTake()
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        mountTestHarness(<Pad />)
        await flushAll()
        click("replay-continue-button")
        await flushAll()
        expect(baked.length).toBe(1)
        expect(baked[0].startsWith(fs().join(dir, "replays", "continue-"))).toBe(true)
        expect(fs().exists(baked[0])).toBe(false)
        expect(getText("replay-error")).toBe("No new window opens here")
        expect(magerie.window?.takePendingAdopt?.() ?? null).toBe(null)
    })

    test("Continue from here opens the new window only once the board's file is written", async () => {
        const { take } = await hoverTake()
        // The board lands a few polls after the press, as a board with
        // painted layers does (the bake reads them back off the main thread).
        bakePending = 3
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        let fileAtOpen: boolean | null = null
        stubNative(magerie.window!, "openNewAdopting", (path: string) => {
            fileAtOpen = fs().exists(path)
            return false
        })
        mountTestHarness(<Pad />)
        await flushAll()
        click("replay-continue-button")
        await settle("Continue says how it went", () => fileAtOpen !== null && !!magerie.findElementByTestId("replay-error"), { pump: "wall", budgetMs: 5000 })
        // Liveness: the bake was waited for.
        expect(polls).toBe(4)
        expect(fileAtOpen as boolean | null).toBe(true)
        expect(getText("replay-error")).toBe("No new window opens here")
    })
})
