// Record Mode punch-in, the replay's face (docs/design/record-mode.md section
// 9, build order slice 4): in a replay, Record from here records a new
// recording from the paused point (state 6); its Stop puts it into the take
// and the face comes back paused there (state 7), with Use the original. The
// scrubber has a tick at the punch-in, and its menu chooses which recording
// plays on from there (state 5). Play then follows the played path: recording
// 1 up to the press, the new one after.

import React from "react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, wallSleep, click, getText, getRect, expectElement, auditLayout } from "./framework"
import { View } from "../src/magerie-react"
import { ContextMenuProvider } from "../src/components"
import { ThemeProvider } from "../src/theme"
import { createDocument } from "../src/document"
import {
    openReplayWindow, setRecordHost, RecorderPanel, replayPosition, scrubReplay, resumeReplay, recordFromHere, punchPoints, chooseRecording,
    getRecordState, replayLetsEdit, replayRecordings, punchMenuRows,
} from "../src/record"
import { _resetReplayForTests, setRecordState, _setTakesFolderForTests } from "../src/record/testing"
import type { NativeTakeResult } from "../src/magerie-record"

const fs = () => magerie.fs
const rec = () => magerie.record!

let dir = ""
let seq = 0
const log: string[] = []
let restarts = 0
/** The board a punch-in's bake writes: the pad's board file, whole. */
let boardFile = ""

function stopped(): NativeTakeResult {
    rec().stop("call")
    return rec()._finishEndingForTests!()!
}

function bytesOf(path: string): Uint8Array {
    const r = fs().readFileBuffer(path)
    if (!r.ok) throw new Error(`cannot read ${path}`)
    return new Uint8Array(r.value)
}

function same(a: Uint8Array, b: Uint8Array): boolean {
    return a.length === b.length && a.every((v, i) => v === b[i])
}

function Pad() {
    return (
        <ThemeProvider>
            <ContextMenuProvider>
                <View style={{ flex: 1 }}>
                    <View
                        testID="pad"
                        style={{ position: "absolute", left: 300, top: 0, width: 600, height: 400, backgroundColor: "#202020" }}
                        onPointerMove={(e) => log.push(`move ${e.x},${e.y}`)}
                    />
                    <RecorderPanel />
                </View>
            </ContextMenuProvider>
        </ThemeProvider>
    )
}

/** Frames until `done` resolves, as the app's frame loop would run. */
async function pump<T>(done: Promise<T>): Promise<T> {
    let settled = false
    void done.finally(() => { settled = true })
    for (let i = 0; i < 600 && !settled; i++) {
        advanceFrames(1)
        await wallSleep(5)
    }
    expect(settled).toBe(true)
    return done
}

/** Frames until `ready()` holds. */
async function until(ready: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 600 && !ready(); i++) {
        advanceFrames(1)
        await wallSleep(5)
    }
    expect(ready() ? what : `not ${what}`).toBe(what)
}

/** Hovers on the pad, about 150 ms apart, at `xs`. */
async function hovers(xs: number[]): Promise<void> {
    for (const x of xs) {
        magerie.injectHover(x, 200)
        await wallSleep(150)
    }
}

/** A take of three hovers on the pad (x 400, 500, 700): its path and the
 *  hovers' times. */
async function hoverTake(): Promise<{ take: string; times: number[] }> {
    magerie.injectHover(10, 10)
    expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: boardFile, saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
    await hovers([400, 500, 700])
    const take = stopped().path
    const read = rec().rows(take, "input")
    const times = (read.ok ? read.rows : []).filter((r) => r.k === "ptr").map((r) => r.t)
    expect(times.length).toBe(3)
    return { take, times }
}

/** The moves the pad heard on the line the takes hover along. */
const moves = () => log.filter((l) => l.startsWith("move ") && l.endsWith(",200"))

/** Play from where the take is to its end. */
async function playToEnd(): Promise<void> {
    log.length = 0
    expect(await pump(resumeReplay())).toBe(true)
    await until(() => !rec().playStatus()!.playing, "played to its end")
}

/** The press, the person's two hovers, Stop, and the face back at the press:
 *  the take's recording 2. */
async function punchIn(at: number): Promise<void> {
    expect(await pump(scrubReplay(at))).toBe(true)
    click("replay-record-button")
    await flushAll()
    expect(rec().isRecording()).toBe(true)
    await hovers([350, 360])
    click("replay-stop-button")
    rec()._finishEndingForTests!()
    await until(() => getRecordState().punch?.phase !== "recording" && !replayPosition()!.scrubbing, "back at the press")
    await flushAll()
}

describe("Record Mode: Record from here, in a replay window", () => {
    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-from-here"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
        _setTakesFolderForTests(fs().join(dir, "support"))
        log.length = 0
        restarts = 0
        boardFile = fs().join(dir, "Pad.mage")
        const created = createDocument(boardFile, "Pad")
        if (!created.ok) throw new Error(created.error.message)
        created.value.close()
        setRecordHost({
            getBoard: () => ({ filePath: "", name: "Pad", dirty: true }),
            // The pad has no graph: its board at the press is its file.
            bakeBoard: (path) => ({
                poll: () => {
                    const src = bytesOf(boardFile)
                    const copy = new Uint8Array(src.length)
                    copy.set(src)
                    const w = fs().writeFileBuffer(path, copy.buffer)
                    return w.ok ? { ok: true } : { ok: false, error: w.error.message }
                },
            }),
            getUiState: () => ({ view: null, selection: [], tool: "pointer", subgraphPath: [] }),
            setView: () => {},
            getBoardState: () => ({ nodes: [], wireIds: [] }),
            snapNode: () => {},
            addNode: () => {},
            removeNode: () => {},
            restartBoard: async () => {
                restarts++
                log.length = 0
                return true
            },
        })
    })
    afterEach(async () => {
        // A case that ends while recording (a red) stops it here, and the
        // punch-in's end reloads the board at the press: wait that out, so a
        // red leaves no reload running behind it (#1371).
        if (rec().isRecording()) stopped()
        rec()._finishEndingForTests!()
        if (replayPosition()?.scrubbing) await until(() => !replayPosition()!.scrubbing, "the reload at the press settled")
        _resetReplayForTests()
        setRecordHost(null)
        _setTakesFolderForTests(null)
        setRecordState({ lastTake: null, error: null, punch: null })
    })

    test("the face has Record from here, and at the end Record more, laid out in the panel", async () => {
        const { take } = await hoverTake()
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        mountTestHarness(<Pad />)
        await flushAll()
        expectElement("replay-record-button").toBeVisible()
        expectElement("replay-record-button").toBeInsideOf("recorder-panel")
        expectElement("replay-record-button-label").toMeetWCAG("AA")
        expect(getText("replay-record-button-label")).toBe("Record from here")
        expect(auditLayout("recorder-panel").filter((i) => i.severity === "error")).toHaveLength(0)
        // A take with one recording has no tick.
        expect(magerie.findElementByTestId("replay-tick-0") ?? null).toBe(null)

        expect(await pump(scrubReplay(replayPosition()!.endMs))).toBe(true)
        await flushAll()
        expect(getText("replay-record-button-label")).toBe("Record more")
    })

    test("a punch-in records from the paused point, goes into the take as recording 2, and Play follows it", async () => {
        const { take, times } = await hoverTake()
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        mountTestHarness(<Pad />)
        await flushAll()
        const at = (times[1] + times[2]) / 2
        expect(await pump(scrubReplay(at))).toBe(true)
        const pressed = Date.now()
        click("replay-record-button")
        await flushAll()

        // State 6: the recording pill, the board live (a paused replay's
        // board only looks), the clock on the played path.
        expect(rec().isRecording()).toBe(true)
        expect(replayLetsEdit()).toBe(true)
        expectElement("replay-stop-button").toBeVisible()
        expectElement("replay-stop-button").toBeInsideOf("recorder-panel")
        expectElement("replay-punch-from").toMeetWCAG("AA")
        expect(getText("replay-stop-label")).toBe("Stop")
        expect(getText("replay-punch-from")).toBe("from 0:00")
        // The clock reads the paused point plus the time since the press, to
        // 0.01 ms as the take's times do: the scrub lands on `at` to the
        // microsecond, and the press and this line can fall in one
        // millisecond of Date.now() (#1371).
        const now = Date.now()
        const onClock = now - getRecordState().startedAt
        const sincePress = now - pressed
        expect(onClock >= at - 0.01 && onClock <= at + sincePress + 0.01 ? "on the played path" : `${onClock} ms on the clock at ${at}, ${sincePress} ms after the press`).toBe("on the played path")
        expect(magerie.findElementByTestId("replay-play-button") ?? null).toBe(null)
        expect(auditLayout("recorder-panel-container").filter((i) => i.severity === "error")).toHaveLength(0)

        await hovers([350, 360])
        click("replay-stop-button")
        rec()._finishEndingForTests!()
        await until(() => getRecordState().punch?.phase === "added" && !replayPosition()!.scrubbing, "recording 2 added")
        await flushAll()

        // The take holds two recordings; the second plays from the press.
        const info = rec().recordings(take)!
        expect(info.recordings.map((r) => [r.id, r.parent])).toEqual([[1, 0], [2, 1]])
        expect(Math.abs(info.recordings[1].atMs - at) < 0.01).toBe(true)
        expect(info.path.map((s) => s.recording)).toEqual([1, 2])
        // State 7: paused at the press, the line, the tick there.
        const pos = replayPosition()!
        expect([Math.abs(pos.nowMs - at) < 0.2, pos.playing]).toEqual([true, false])
        expect(restarts).toBeGreaterThan(0)
        expect(getText("replay-punch-line-text")).toBe("Recording 2 added at 0:00.")
        expectElement("replay-punch-line").toBeVisible()
        expectElement("replay-punch-line-text").toMeetWCAG("AA")
        expectElement("replay-use-original").toBeVisible()
        expectElement("replay-tick-0").toBeVisible()
        expectElement("replay-tick-0").toBeInsideOf("recorder-panel")
        expect(getRect("replay-punch-line").y + getRect("replay-punch-line").height <= getRect("recorder-panel").y).toBe(true)
        expect(auditLayout("recorder-panel-container").filter((i) => i.severity === "error")).toHaveLength(0)
        // The readable layer says where recording 2 takes over.
        const lines = rec()._timelineForTests!(take)!.lines.map((l) => l.text)
        expect(lines.some((t) => /^Recording 2 starts, recorded \d{1,2} [A-Z][a-z]{2} \d\d:\d\d UTC$/.test(t))).toBe(true)

        // Play from the press: recording 2's hovers, not recording 1's last.
        // Nothing of a replay writes the take.
        const before = bytesOf(take)
        await playToEnd()
        expect(moves()).toEqual(["move 350,200", "move 360,200"])
        expect(await pump(scrubReplay(0))).toBe(true)
        await playToEnd()
        expect(moves()).toEqual(["move 400,200", "move 500,200", "move 350,200", "move 360,200"])
        expect(same(bytesOf(take), before)).toBe(true)
    })

    test("Use the original skips the punch-in; its tick's menu brings it back", async () => {
        const { take, times } = await hoverTake()
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        mountTestHarness(<Pad />)
        await flushAll()
        const at = (times[1] + times[2]) / 2
        await punchIn(at)
        expect(getRecordState().punch?.phase).toBe("added")

        click("replay-use-original")
        // The face's own read of the take, once it is back at the point.
        await until(() => replayRecordings()!.path.length === 1 && !replayPosition()!.scrubbing, "the original in use")
        await flushAll()
        expect(magerie.findElementByTestId("replay-punch-line") ?? null).toBe(null)
        expect(rec().recordings(take)!.recordings.length).toBe(2)
        await playToEnd()
        expect(moves()).toEqual(["move 700,200"])

        // The tick stays, so the punch-in can come back: its menu says which
        // recordings play from there, the one in use checked.
        const point = punchPoints()[0]
        expect([point.inUse, point.parent, point.choices.map((c) => c.id)]).toEqual([1, 1, [2, 1]])
        const rows = punchMenuRows(point)
        expect(rows[0].label).toBe("From 0:00")
        expect(rows.slice(1).map((r) => [r.id, r.checked])).toEqual([[2, false], [1, true]])
        expect(/^Recording 2, 0:00, recorded \d\d:\d\d$/.test(rows[1].label)).toBe(true)
        click("replay-tick-0")
        // The menu measures itself, then shows.
        await flushAll()
        magerie.flushLayout()
        advanceFrames(2)
        expectElement("context-menu").toBeVisible()
        expect(getText("context-menu-item-0-label")).toBe("From 0:00")
        expect(getText("context-menu-item-1-label")).toBe(rows[1].label)
        click("context-menu-item-1")
        await until(() => replayRecordings()!.path.length === 2 && !replayPosition()!.scrubbing, "recording 2 in use again")
        await flushAll()
        expect(punchPoints()[0].inUse).toBe(2)
        expect(Math.abs(replayPosition()!.nowMs - point.pathMs) < 0.2).toBe(true)
        await playToEnd()
        expect(moves()).toEqual(["move 350,200", "move 360,200"])
        // Choosing the one in use changes nothing.
        const unchanged = bytesOf(take)
        expect(await pump(chooseRecording(punchPoints()[0], 2))).toEqual({ ok: true })
        expect(same(bytesOf(take), unchanged)).toBe(true)
    })

    test("the replay's check runs once to the end of the played path: not at the press, once at Play's end", async () => {
        const { take, times } = await hoverTake()
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        mountTestHarness(<Pad />)
        await flushAll()
        const summaries: string[] = []
        const log0 = console.log
        console.log = (...a: unknown[]) => {
            const line = a.map(String).join(" ")
            if (line.startsWith("[replay] player")) summaries.push(line)
            log0(...a)
        }
        try {
            await punchIn((times[1] + times[2]) / 2)
            expect(getRecordState().punch?.phase).toBe("added")
            for (let i = 0; i < 20; i++) { advanceFrames(1); await wallSleep(5) }
            expect(summaries.length).toBe(0)
            await playToEnd()
            for (let i = 0; i < 20; i++) { advanceFrames(1); await wallSleep(5) }
            expect(moves()).toEqual(["move 350,200", "move 360,200"])
            expect(summaries.length).toBe(1)
        } finally {
            console.log = log0
        }
    })

    test("Record more at the end appends a recording; Play goes through both", async () => {
        const { take } = await hoverTake()
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        mountTestHarness(<Pad />)
        await flushAll()
        const end = replayPosition()!.endMs
        await punchIn(end)
        expect(getRecordState().punch?.phase).toBe("added")
        const info = rec().recordings(take)!
        expect(info.path.map((s) => s.recording)).toEqual([1, 2])
        expect(info.endMs > end).toBe(true)
        expect(await pump(scrubReplay(0))).toBe(true)
        await playToEnd()
        expect(moves()).toEqual(["move 400,200", "move 500,200", "move 700,200", "move 350,200", "move 360,200"])
    })

    test("a take changed while recording keeps as it was; the recording is saved on its own beside it", async () => {
        const { take, times } = await hoverTake()
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        mountTestHarness(<Pad />)
        await flushAll()
        expect(await pump(scrubReplay((times[0] + times[1]) / 2))).toBe(true)
        click("replay-record-button")
        await flushAll()
        expect(rec().isRecording()).toBe(true)
        await hovers([350])
        // Another window (or a sync) changes the take meanwhile.
        expect(rec()._setTakeMetaForTests!(take, "note", "changed elsewhere")).toBe(true)
        const changed = bytesOf(take)
        click("replay-stop-button")
        rec()._finishEndingForTests!()
        await until(() => getRecordState().punch?.phase === "onItsOwn" && !replayPosition()!.scrubbing, "saved on its own")
        await flushAll()
        const own = getRecordState().punch!.ownPath!
        expect(fs().basename(own)).toBe("Pad take 1 recording 2.mgr")
        expect(fs().exists(own)).toBe(true)
        expect(same(bytesOf(take), changed)).toBe(true)
        expect(rec().recordings(take)!.recordings.length).toBe(1)
        expect(getText("replay-punch-line-text")).toBe("Pad take 1 changed while recording, so this recording is saved on its own as Pad take 1 recording 2.")
        expectElement("replay-punch-show").toBeVisible()
        expect(getText("replay-punch-show-label")).toBe(magerie.platform === "windows" ? "Show in Explorer" : "Show in Finder")
        expect(magerie.findElementByTestId("replay-use-original") ?? null).toBe(null)
    })

    test("a take moved away while its replay is open refuses Record from here, in the panel's words", async () => {
        const { take } = await hoverTake()
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        mountTestHarness(<Pad />)
        await flushAll()
        expect(fs().rename(take, take + ".moved").ok).toBe(true)
        expect(recordFromHere()).toEqual({ ok: false, error: "This take is no longer where it was opened from." })
        expect(rec().isRecording()).toBe(false)
        click("replay-record-button")
        await flushAll()
        expect(getText("replay-error")).toBe("This take is no longer where it was opened from.")
    })
})
