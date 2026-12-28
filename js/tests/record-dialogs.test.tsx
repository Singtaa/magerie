// Record Mode: a dialog's answer is in the take (docs/design/record-mode.md,
// H5). A take keeps what each dialog answered (an alert's button, the files
// an open picked with their bytes, the path a save gave), and a replay or an
// export shows no dialog: the app's ask gets the take's answer when the
// take's clock reaches it, every path in the replay's work folder. A replayed
// Save never writes where the take's did, and a replayed Open opens the
// take's copies, never the person's files. The answer shows as a chip
// ("Opened Portrait.png", "Saved as Board 2.mage").

import React from "react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, settle, wallSleep, repoPath, getText, expectElement, auditLayout, expectDialog } from "./framework"
import { View } from "../src/magerie-react"
import { openReplayWindow, playReplay, pauseReplay, RecorderPanel, exportReplay, exportSettings } from "../src/record"
import type { NativeTakeResult, NativeTakeDialogRow } from "../src/magerie-record"
import { _resetReplayForTests, setRecordState, dialogChipsAt, dialogLabel, DIALOG_SHOW_MS } from "../src/record/testing"
import type { TakeDialog } from "../src/record/testing"
import { ThemeProvider } from "../src/theme"
import { createDocument } from "../src/document"

const fs = () => magerie.fs
const rec = () => magerie.record!

let dir = ""
let seq = 0

function stopped(): NativeTakeResult {
    rec().stop("call")
    return rec()._finishEndingForTests!()!
}

function boardFile(): string {
    const board = fs().join(dir, "Pad.mage")
    const created = createDocument(board, "Pad")
    if (!created.ok) throw new Error(created.error.message)
    created.value.close()
    return board
}

function readText(path: string): string | null {
    const r = fs().readFile(path)
    return r.ok ? r.value : null
}

function writeText(path: string, text: string): void {
    const w = fs().writeFile(path, text)
    if (!w.ok) throw new Error(w.error.message)
}

// What the app's handlers got, in order; and the text a save writes.
let answers: string[] = []
let saveText = ""

/** Three buttons, each asking for a dialog on a press: a Save that writes
 *  saveText where its answer says, an Open, and an alert. `asks` off: the
 *  presses ask nothing (a replay whose app asks later, or never). */
function Askers({ asks = true }: { asks?: boolean }) {
    const pad = (left: number) => ({ position: "absolute" as const, left, top: 0, width: 160, height: 100, backgroundColor: "#202020" })
    return (
        <View style={{ flex: 1 }}>
            <View
                testID="ask-save"
                style={pad(0)}
                onPointerDown={() => {
                    if (!asks) return
                    magerie.dialog.showSaveDialog({ title: "Save Board", defaultName: "Board 2.mage" }, (path) => {
                        answers.push(`save ${path}`)
                        if (path) writeText(path, saveText)
                    })
                }}
            />
            <View
                testID="ask-open"
                style={pad(200)}
                onPointerDown={() => {
                    if (asks) magerie.dialog.showOpenDialog({ title: "Open Image" }, (paths) => answers.push(`open ${paths.join(",")}`))
                }}
            />
            <View
                testID="ask-alert"
                style={pad(400)}
                onPointerDown={() => {
                    if (asks) magerie.dialog.showAlert({ title: "Discard changes?", message: "", buttons: ["Cancel", "Discard"], cancelButtonIndex: 0 }, (i) => answers.push(`alert ${i}`))
                }}
            />
        </View>
    )
}

/** A press on `testID`, and the answer its dialog got: a test's
 *  expectation answers on a later turn of the run loop. */
async function press(testID: string): Promise<void> {
    const before = answers.length
    expect(magerie.injectClickOnElement(testID), `liveness: the press hit ${testID}`).toBe(true)
    await settle(`the answer to ${testID}`, () => answers.length > before, { budgetMs: 2000 })
    advanceFrames(2)
    flushAll()
}

function playToEnd(): void {
    expect(playReplay({ rate: 0 })).toBe(true)
    for (let i = 0; i < 2000 && rec().playStatus()!.playing; i++) advanceFrames(1)
    expect(rec().playStatus()!.playing).toBe(false)
    flushAll()
}

describe("Record Mode: a take keeps its dialogs' answers, and a replay gives them back", () => {
    let portrait = ""
    let saved = ""

    beforeEach(() => {
        dir = fs().join(fs().processCacheDir("record-dialogs"), `case-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
        answers = []
        portrait = fs().join(dir, "Portrait.png")
        saved = fs().join(dir, "Board 2.mage")
        writeText(portrait, "the portrait at Record")
    })
    afterEach(() => {
        if (rec().isRecording()) stopped()
        rec()._dialogWaitForTests?.(-1)
        _resetReplayForTests()
    })

    /** A take that presses Save (answered `saved`), Open (Portrait.png) and
     *  the alert (Discard), each dialog answered as a person would. */
    async function recordTake(): Promise<string> {
        mountTestHarness(<Askers />)
        advanceFrames(2)
        saveText = "the take's save"
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: boardFile(), saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
        expectDialog({ kind: "save", title: "Save Board", answer: saved })
        await press("ask-save")
        expectDialog({ kind: "open", title: "Open Image", answer: [portrait] })
        await press("ask-open")
        expectDialog({ kind: "alert", title: "Discard", answer: 1 })
        await press("ask-alert")
        const take = stopped().path
        expect(answers, "liveness: each dialog was answered at Record").toEqual([`save ${saved}`, `open ${portrait}`, "alert 1"])
        return take
    }

    test("the take's rows hold each answer, an open's file with its bytes", async () => {
        const take = await recordTake()
        const rows = rec().rows(take, "input")
        if (!rows.ok) throw new Error(rows.error)
        const dialogs = rows.rows.filter((r) => r.k === "dialog") as NativeTakeDialogRow[]
        expect(dialogs.map((d) => [d.kind, d.path ?? "", (d.files ?? []).map((f) => f.path), d.button ?? -1, d.label ?? ""])).toEqual([
            ["save", saved, [], -1, ""],
            ["open", "", [portrait], -1, ""],
            ["alert", "", [], 1, "Discard"],
        ])
        expect(dialogs[1].files![0].size).toBe("the portrait at Record".length)
        const payloads = rec().readTable(take, "take_payloads") ?? []
        expect(payloads.filter((p) => p.kind === "dialogFile").map((p) => p.name)).toEqual(["Portrait.png"])
        // The readable layer says them.
        const lines = rec()._timelineForTests!(take)!.lines.filter((l) => l.kind === "dialog").map((l) => l.text)
        expect(lines).toEqual(["saved as Board 2.mage", "opened Portrait.png", "alert: Discard"])
    })

    test("a replay shows no dialog: each ask gets the take's answer, an open the take's copy of the file", async () => {
        const take = await recordTake()
        // Since the take, the person's portrait changed.
        writeText(portrait, "the person's portrait now")
        answers = []
        mountTestHarness(<Askers />)
        advanceFrames(2)
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        // No expectDialog: a dialog raised here fails the test.
        playToEnd()
        expect(answers.map((a) => a.split(" ")[0])).toEqual(["save", "open", "alert"])
        expect(answers[2]).toBe("alert 1")
        const opened = answers[1].slice("open ".length)
        expect(opened.startsWith(fs().join(dir, "replays"))).toBe(true)
        expect(opened.endsWith("/Portrait.png")).toBe(true)
        expect(readText(opened)).toBe("the portrait at Record")
        expect(readText(portrait)).toBe("the person's portrait now")
        const s = rec().playStatus()!.dialogs
        expect([s.answered, s.missed, s.cancelled, s.waiting]).toEqual([3, 0, 0, 0])
    })

    test("a replayed Save never writes where the take's did: the file there is unchanged, the replay's is in its work folder", async () => {
        const take = await recordTake()
        expect(readText(saved), "liveness: the take's save wrote the file").toBe("the take's save")
        // The person's own board at that path since.
        writeText(saved, "the person's board")
        answers = []
        mountTestHarness(<Askers />)
        advanceFrames(2)
        saveText = "the replay's save"
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        playToEnd()
        const path = answers[0].slice("save ".length)
        expect(path.startsWith(fs().join(dir, "replays"))).toBe(true)
        expect(path.endsWith("/Board 2.mage")).toBe(true)
        expect(readText(path)).toBe("the replay's save")
        expect(readText(saved)).toBe("the person's board")
    })

    test("an ask that comes after the take's answer: the take's clock waits at the answer until the app asks", async () => {
        const take = await recordTake()
        answers = []
        mountTestHarness(<Askers asks={false} />)
        advanceFrames(2)
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        expect(playReplay({ rate: 0 })).toBe(true)
        let s = rec().playStatus()!
        for (let i = 0; i < 200 && s.dialogs.holdMs < 0; i++) {
            advanceFrames(1)
            s = rec().playStatus()!
        }
        // Held at the save's answer: the clock and the rows wait there.
        expect(s.dialogs.holdMs).toBeGreaterThan(0)
        advanceFrames(5)
        s = rec().playStatus()!
        expect(s.playing).toBe(true)
        expect(s.nowMs).toBe(s.dialogs.holdMs)
        expect(s.nextMs).toBe(s.dialogs.holdMs)
        // The app asks late: it gets the take's answer, and the take goes on.
        saveText = "late"
        magerie.dialog.showSaveDialog({ title: "Save Board" }, (path) => answers.push(`save ${path}`))
        advanceFrames(2)
        flushAll()
        s = rec().playStatus()!
        expect(answers.length).toBe(1)
        expect(answers[0].startsWith(`save ${fs().join(dir, "replays")}`)).toBe(true)
        expect(s.dialogs.answered).toBe(1)
        expect(s.nowMs).toBeGreaterThan(s.dialogs.holdMs)
    })

    test("an answer the app never asks for is given up after the wait; an ask the take never answers is cancelled at the end", async () => {
        const take = await recordTake()
        answers = []
        mountTestHarness(<Askers asks={false} />)
        advanceFrames(2)
        rec()._dialogWaitForTests!(30)
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        expect(playReplay({ rate: 0 })).toBe(true)
        // An ask the take has no answer for (it saved, opened and alerted;
        // it never sampled a colour).
        magerie.dialog.showEyedropper((r) => answers.push(`eyedropper ${r.color}`))
        for (let i = 0; i < 2000 && rec().playStatus()!.playing; i++) {
            advanceFrames(1)
            await new Promise<void>((resolve) => setTimeout(resolve, 2))
        }
        flushAll()
        const s = rec().playStatus()!
        expect(s.playing).toBe(false)
        const d = s.dialogs
        expect([d.answered, d.missed, d.cancelled, d.waiting]).toEqual([0, 3, 1, 0])
        expect(answers).toEqual(["eyedropper "])
    })
})

describe("Record Mode: a take from before dialogs were kept", () => {
    afterEach(() => {
        _resetReplayForTests()
    })

    test("plays as it always did: a dialog it asks for shows, and the take does not wait for an answer", async () => {
        dir = fs().join(fs().processCacheDir("record-dialogs"), `old-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
        const take = fs().join(dir, "Board take 1.mgr")
        const r = fs().readFileBuffer(repoPath("js/tests/fixtures/record/format2-move-undo.mgr"))
        if (!r.ok) throw new Error("cannot read the fixture")
        expect(fs().writeFileBuffer(take, r.value).ok).toBe(true)
        const opened = openReplayWindow(take, fs().join(dir, "replays"))
        if (!opened.ok) throw new Error(opened.error)
        expect("dialogs" in opened.replay.meta).toBe(false)
        expect(playReplay({ rate: 0 })).toBe(true)
        expect(rec().playStatus()!.playing, "liveness: the take plays").toBe(true)
        // The dialog shows (here, the test's expectation meets it).
        const got: { path: string | null } = { path: null }
        expectDialog({ kind: "save", title: "Save Board", answer: fs().join(dir, "mine.mage") })
        magerie.dialog.showSaveDialog({ title: "Save Board" }, (p) => { got.path = p })
        await settle("the dialog's answer", () => got.path !== null, { budgetMs: 2000 })
        expect(got.path).toBe(fs().join(dir, "mine.mage"))
        expect(rec().playStatus()!.dialogs.waiting).toBe(0)
    })
})

describe("Record Mode: a dialog's answer is a chip", () => {
    test("each answer in words; an alert's button as it reads", () => {
        expect(dialogLabel([0, "open", "Portrait.png", 0, ""])).toBe("Opened Portrait.png")
        expect(dialogLabel([0, "open", "Portrait.png", 2, ""])).toBe("Opened Portrait.png and 2 more")
        expect(dialogLabel([0, "save", "Board 2.mage", 0, ""])).toBe("Saved as Board 2.mage")
        expect(dialogLabel([0, "alert", "", 0, "Discard"])).toBe("Discard")
        expect(dialogLabel([0, "eyedropper", "#336699", 0, ""])).toBe("Picked #336699") // eslint-disable-line magerie/no-raw-hex-colors -- a sampled colour, as text
        expect(dialogLabel([0, "open", "", 0, ""])).toBe("Cancelled")
        expect(dialogLabel([0, "alert", "", -1, ""])).toBe(null)
    })

    test("a chip shows from its answer for 2.5 s of take time and fades over its last 0.3 s", () => {
        const dialogs: TakeDialog[] = [[100, "save", "Board 2.mage", 0, ""], [400, "open", "Portrait.png", 0, ""]]
        const at = (ms: number) => dialogChipsAt(dialogs, ms).map((c) => `${c.label} ${c.opacity.toFixed(2)}`)
        expect(at(50)).toEqual([])
        expect(at(100)).toEqual(["Saved as Board 2.mage 1.00"])
        expect(at(500)).toEqual(["Saved as Board 2.mage 1.00", "Opened Portrait.png 1.00"])
        expect(at(100 + DIALOG_SHOW_MS - 150)).toEqual(["Saved as Board 2.mage 0.50", "Opened Portrait.png 1.00"])
        expect(at(400 + DIALOG_SHOW_MS)).toEqual([])
    })

    test("the replay's face shows the chip as the take answers, readable, inside the window", async () => {
        dir = fs().join(fs().processCacheDir("record-dialogs"), `chip-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
        answers = []
        const saved = fs().join(dir, "Board 2.mage")
        mountTestHarness(<Askers />)
        advanceFrames(2)
        saveText = "the take's save"
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: boardFile(), saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
        expectDialog({ kind: "save", title: "Save Board", answer: saved })
        await press("ask-save")
        // The take runs on past the answer (its time is the wall's), so the
        // chip shows before its end.
        await wallSleep(300)
        advanceFrames(2)
        const take = stopped().path
        try {
            // The face reads the replay at its mount.
            expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
            mountTestHarness(
                <ThemeProvider>
                    <View style={{ width: 1280, height: 800 }}>
                        <Askers />
                        <RecorderPanel />
                    </View>
                </ThemeProvider>,
            )
            advanceFrames(2)
            expect(playReplay({ rate: 0 })).toBe(true)
            for (let i = 0; i < 200 && rec().playStatus()!.dialogs.answered === 0; i++) advanceFrames(1)
            expect(rec().playStatus()!.dialogs.answered).toBe(1)
            // The face's own pause: it reads the take's position at once (a
            // native pause alone waits for the face's next poll).
            pauseReplay()
            advanceFrames(3)
            flushAll()
            const st = rec().playStatus()!
            const face = magerie.findElementByTestId("replay-time") ? getText("replay-time") : "none"
            expect(!!magerie.findElementByTestId("replay-dialog-chips"), JSON.stringify({ now: st.nowMs, end: st.endMs, playing: st.playing, dialogs: rec().playDialogs(), face })).toBe(true)
            expectElement("replay-dialog-chips").toBeVisible()
            expect(getText("replay-dialog-chip-0-text")).toBe("Saved as Board 2.mage")
            expectElement("replay-dialog-chip-0").toBeInsideOf("replay-dialog-chips")
            expectElement("replay-dialog-chip-0-text").toMeetWCAG("AA")
            expect(auditLayout("replay-dialog-chips").filter((i) => i.severity === "error")).toEqual([])
        } finally {
            _resetReplayForTests()
        }
    })
})

describe("Record Mode: an export answers the take's dialogs too", () => {
    afterEach(() => {
        rec().exportStop()
        rec()._fakeExportCaptureForTests!(false)
        _resetReplayForTests()
        setRecordState({ lastTake: null, error: null, exportRun: null })
    })

    test("its frames show the answer's chip, and its Save writes in the work folder, never where the take's did", async () => {
        dir = fs().join(fs().processCacheDir("record-dialogs"), `export-${Date.now()}-${++seq}`)
        fs().mkdir(dir, true)
        answers = []
        const saved = fs().join(dir, "Board 2.mage")
        mountTestHarness(<Askers />)
        advanceFrames(2)
        saveText = "the take's save"
        expect(rec().start({ path: fs().join(dir, "writing.mgr"), cloneFrom: boardFile(), saveBeside: fs().join(dir, "Pad take") }).ok).toBe(true)
        expectDialog({ kind: "save", title: "Save Board", answer: saved })
        await press("ask-save")
        // The take goes on past its answer, so the export's frames reach it.
        await wallSleep(300)
        advanceFrames(2)
        const take = stopped().path
        writeText(saved, "the person's board")
        answers = []
        saveText = "the export's save"

        rec()._fakeExportCaptureForTests!(true)
        expect(openReplayWindow(take, fs().join(dir, "replays")).ok).toBe(true)
        mountTestHarness(
            <ThemeProvider>
                <View style={{ width: 1280, height: 800 }}>
                    <Askers />
                    <RecorderPanel />
                </View>
            </ThemeProvider>,
        )
        advanceFrames(3)
        const done = exportReplay({ ...exportSettings(), keys: true, folder: dir })
        let settled = false
        void done.finally(() => { settled = true })
        const chips: string[] = []
        for (let i = 0; i < 600 && !settled; i++) {
            advanceFrames(1)
            await wallSleep(4)
            if (magerie.findElementByTestId("replay-dialog-chip-0-text")) {
                const text = getText("replay-dialog-chip-0-text")
                if (chips[chips.length - 1] !== text) chips.push(text)
            }
        }
        expect(settled).toBe(true)
        const result = await done
        if (!result.ok) throw new Error(result.error)
        expect(result.endedBy).toBe("end")
        expect(answers.length, "liveness: the export's play asked for the save").toBe(1)
        expect(chips).toEqual(["Saved as Board 2.mage"])
        const path = answers[0].slice("save ".length)
        expect(path.startsWith(fs().join(dir, "replays"))).toBe(true)
        expect(readText(path)).toBe("the export's save")
        expect(readText(saved)).toBe("the person's board")
    })
})
