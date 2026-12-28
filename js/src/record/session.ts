// A take, from the JS side: Record and Stop, the board at the press, the
// notes only JS can name (what took a key, the tool, the view, agent calls,
// pastes), and this window's view, selection and tool for each checkpoint
// (the native recorder asks, after activity: no timer runs). The native
// recorder (src/core/record/TakeRecorder.h) hears the input and the graph
// itself.

import { CMD } from "../commands"
import { newTakeSalt, beginTake, endTake, setBoardClock, setLivePointerDecisionSink, setJobTurnSink, VOLATILE_PARAM_KEYS } from "../determinism"
import { JOB_TURN } from "./replayTurns"
import { loadSettings, takeSettingsSnapshot } from "../settings"
import { setKeyOutcomeSink } from "../keybindings"
import type { KeyOutcome } from "../keybindings"
import { getRecordState, setRecordState } from "./store"
import { replayWindow } from "./replay"
import { recordModeRuns } from "./hidden"
import { setPosterSink } from "../webvideo"
import type { SessionPoster } from "../webvideo"
import { formatElapsed } from "./useRecordState"
import type { NativeTakeResult } from "../magerie"
import type { BoardBake, RecordHost, RecordUiState, RecordVia } from "./types"

/** ms between polls of a take's board bake: a frame. */
const BOARD_POLL_MS = 16

/** The replay bar's root; the recorder keeps presses on it out of the take. */
export const RECORDER_PANEL_TEST_ID = "recorder-panel"

let host: RecordHost | null = null
let lastUi: RecordUiState | null = null

/** Where the recorder runs (hidden.ts): while Record Mode is hidden, on the
 *  Mac only, for Voice Notes. */
export function recordAvailable(): boolean {
    // A replay window never records (record/replay.ts).
    return recordModeRuns() && !replayWindow()
}

/** The host the app set, for the replay (record/replay.ts). */
export function recordHost(): RecordHost | null {
    return host
}

/** The app's view of the board; null when the app goes. */
export function setRecordHost(next: RecordHost | null): void {
    if (!next) {
        dropBoard("the window closed before the board was written")
        dropCarryOn()
    }
    host = next
    magerie.record?.setUiStateProvider(next ? uiStateForCheckpoint : null)
}

let takesFolderOverride: string | null = null

/** Tests: takes go here instead of the support folder; null restores. */
export function _setTakesFolderForTests(dir: string | null): void {
    takesFolderOverride = dir
}

/** The folder takes are written in, and where an untitled board's stay; replay
 *  windows say here which take they show. Made when missing. */
export function takesFolder(): string {
    const dir = takesFolderOverride ?? magerie.fs.join(magerie.fs.appDataDir, "takes")
    if (!magerie.fs.exists(dir)) magerie.fs.mkdir(dir, true)
    return dir
}

let savedTakesOverride: string | null = null

/** Tests: a never-saved board's takes are saved here; null restores. */
export function _setSavedTakesFolderForTests(dir: string | null): void {
    savedTakesOverride = dir
}

/** Where a never-saved board's takes are saved, as `Untitled take 1.mgr`:
 *  Magerie Takes in the person's Movies folder (Videos on Windows), made
 *  when missing. The support folder when there is no such folder. */
export function savedTakesFolder(): string {
    const dir = savedTakesFolderPath()
    if (!dir) return takesFolder()
    const fs = magerie.fs
    if (!fs.exists(dir)) fs.mkdir(dir, true)
    return fs.exists(dir) ? dir : takesFolder()
}

/** Where savedTakesFolder() is, made or not: the export card shows it, and
 *  an export makes it when it writes there (a replay opened, a background
 *  export's child among them, makes no folder). "" with no Movies folder. */
export function savedTakesFolderPath(): string {
    const videos = savedTakesOverride ?? magerie.shell.videosFolder()
    if (!videos) return ""
    return savedTakesOverride ?? magerie.fs.join(videos, "Magerie Takes")
}

function pad(n: number): string {
    return String(n).padStart(2, "0")
}

/** Date then time, dashes for colons: sorts by time, and is a legal file name everywhere. */
function stamp(d: Date): string {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`
}

function fileSafe(name: string): string {
    return name.replace(/[\\/:*?"<>|]+/g, "-").trim() || "Untitled"
}

function stem(path: string): string {
    const base = magerie.fs.basename(path)
    const ext = magerie.fs.extname(base)
    return ext ? base.slice(0, -ext.length) : base
}

function rectOf(testId: string): { x: number; y: number; width: number; height: number } | null {
    const r = magerie.findElementByTestId(testId)?.getScreenRect()
    return r && r.width > 0 && r.height > 0 ? r : null
}

let panelLayoutDue: ReturnType<typeof setTimeout> | null = null

/** Tell the recorder where the replay's bar is, so presses on it stay out of a
 *  punch-in. The bar calls it
 *  from onLayout, so a resize moves it by the next frame; Record calls it
 *  too. Read a turn later: inside onLayout the screen rects have not
 *  settled yet. */
export function notePanelLayout(): void {
    if (panelLayoutDue || !magerie.record?.isRecording()) return
    panelLayoutDue = setTimeout(function readPanelRect() {
        panelLayoutDue = null
        if (magerie.record?.isRecording()) updateExcludedRect()
    }, 0)
}

function updateExcludedRect(): void {
    const r = rectOf(RECORDER_PANEL_TEST_ID)
    if (r) magerie.record?.setPanelRect(r.x, r.y, r.width, r.height)
    else magerie.record?.setPanelRect(0, 0, 0, 0)
}

function chordOf(k: KeyOutcome): string {
    const mods = magerie.platform === "windows"
        ? `${k.ctrlKey ? "Ctrl+" : ""}${k.altKey ? "Alt+" : ""}${k.shiftKey ? "Shift+" : ""}`
        : `${k.ctrlKey ? "Ctrl+" : ""}${k.altKey ? "Alt+" : ""}${k.shiftKey ? "Shift+" : ""}${k.metaKey ? "Cmd+" : ""}`
    const key = k.key.length === 1 ? k.key.toUpperCase() : k.key
    return mods + key
}

/** A key a command or a callback took: "key Cmd+D -> members.duplicate". */
function onKeyOutcome(k: KeyOutcome): void {
    const m = /^(command|callback) (\S+)/.exec(k.outcome)
    if (!m) return
    noteTimeline("key", `key ${chordOf(k)} -> ${m[2]}`)
}

function viewMoved(a: RecordUiState["view"], b: RecordUiState["view"]): boolean {
    if (!a || !b) return a !== b
    return Math.abs(a.x - b.x) > 0.5 || Math.abs(a.y - b.y) > 0.5 || Math.abs(a.scale - b.scale) > 1e-4
}

function sameList(a: string[], b: string[]): boolean {
    return a.length === b.length && a.every((v, i) => v === b[i])
}

/** The recorder asks for this at each checkpoint (at most once a second,
 *  after activity: no timer): the state replay compares against, and the
 *  readable lines for the tool, the level and the view since the last. */
function uiStateForCheckpoint(): string {
    const rec = magerie.record
    if (!rec || !host || !rec.isRecording()) return "{}"
    const ui = host.getUiState()
    const prev = lastUi
    // The take's first (at Start): the terminals already running, so their
    // output rows name a node.
    if (!prev) rec.note("ui", JSON.stringify({ k: "terminals", sessions: Object.fromEntries(terminalSessions) }))
    if (prev) {
        if (ui.tool !== prev.tool) noteTimeline("tool", `tool ${ui.tool}`)
        if (!sameList(ui.subgraphPath, prev.subgraphPath)) {
            noteTimeline("level", ui.subgraphPath.length ? `open subgraph ${ui.subgraphPath[ui.subgraphPath.length - 1]}` : "back to the board")
        }
        if (!sameList(ui.selection, prev.selection)) {
            rec.note("ui", JSON.stringify({ k: "selection", ids: ui.selection }))
        }
        if (viewMoved(ui.view, prev.view)) {
            rec.note("ui", JSON.stringify({ k: "view", view: ui.view }))
            rec.note("timeline", JSON.stringify({ kind: "view", text: "view moves", coalesce: "view" }))
        }
    }
    lastUi = ui
    return JSON.stringify({ view: ui.view, selection: ui.selection, tool: ui.tool, subgraphPath: ui.subgraphPath })
}

/** Where Voice Notes' talks are kept (dropOldTalks says how long), each named by its start: made when missing. */
export function talksFolder(): string {
    const dir = magerie.fs.join(takesFolderOverride ?? magerie.fs.appDataDir, "recordings")
    if (!magerie.fs.exists(dir)) magerie.fs.mkdir(dir, true)
    return dir
}

/** Record. False (and the reason in the store) when it cannot start. `quiet`:
 *  a talk's (saveTalk): kept with the talks. */
export function startTake(via: RecordVia = "call", quiet = false): boolean {
    const rec = magerie.record
    if (!recordAvailable() || !rec || !host) {
        setRecordState({ error: "Recording is not available here" })
        return false
    }
    if (rec.isRecording()) return true
    const fs = magerie.fs
    const board = host.getBoard()
    const folder = takesFolder()
    let path = fs.join(folder, `${stamp(new Date())} ${fileSafe(board.name)}.mgr`)
    // A talk's take holds no board, so it starts at once on any (`light`). Else
    // a clean saved board is cloned as it is on disk (natively, into a file
    // of the take's own); anything else is baked into one reserved here.
    let cloneFrom: string | undefined
    let bake: BoardBake | null = null
    if (quiet) {
        const reserved = rec.reserve(path)
        if (!reserved.ok) {
            setRecordState({ error: reserved.error })
            return false
        }
        path = reserved.path
    } else if (board.filePath && !board.dirty && fs.exists(board.filePath)) {
        cloneFrom = board.filePath
    } else {
        const reserved = rec.reserve(path)
        if (!reserved.ok) {
            setRecordState({ error: reserved.error })
            return false
        }
        path = reserved.path
        bake = host.bakeBoard(path)
        if (!bake) {
            rec.release(path)
            setRecordState({ error: "Could not write the board into the take" })
            return false
        }
    }
    // The take's ids and seeds come from its own stream, salted per take, so
    // its replay mints the same ones (js/src/determinism).
    const takeSalt = newTakeSalt()
    // The board's clock in the take is take time from this epoch, so its
    // replay reads the same times (a gate's hold is not a hand held still).
    const boardClockEpochMs = Date.now()
    const paint = host.getPaintState?.() ?? null
    const meta = {
        app: "Magerie",
        version: magerie.version,
        sourceStamp: magerie.sourceStamp,
        platform: magerie.platform,
        devicePixelRatio: magerie.getDevicePixelRatio(),
        boardName: board.name,
        boardPath: board.filePath,
        boardDirty: board.dirty,
        startedBy: quiet ? "voice" : via,
        // Voice Notes' to delete one day (dropOldTalks).
        ...(quiet ? { kept: TALK_KEPT } : {}),
        takeSalt,
        boardClockEpochMs,
        // The settings that change what input does (no identity, paths or
        // secrets), for the replay window to run on.
        settings: JSON.stringify(takeSettingsSnapshot(loadSettings())),
        // The brush in hand: the app's, not the board's.
        ...(paint ? { paint: JSON.stringify(paint) } : {}),
    }
    // A saved board's takes go beside it; a never-saved board's, to the
    // person's takes folder, named after the board.
    const saveBeside = quiet ? fs.join(talksFolder(), `${stamp(new Date(boardClockEpochMs))} take`) : board.filePath
        ? fs.join(fs.dirname(board.filePath), `${stem(board.filePath)} take`)
        : fs.join(savedTakesFolder(), `${fileSafe(board.name)} take`)
    // The take's first checkpoint (at Start) has nothing to compare against.
    lastUi = null
    // The checkpoints' board hashes skip what a replay cannot make the same.
    rec.setVolatileParamKeys(VOLATILE_PARAM_KEYS)
    const started = rec.start({ path, cloneFrom, metaJson: JSON.stringify(meta), saveBeside, boardPending: bake !== null, light: quiet }, (result) => takeEnded(result, bake, quiet))
    if (!started.ok) {
        if (bake || quiet) rec.release(path)
        setRecordState({ error: started.error })
        return false
    }
    beginTake(takeSalt)
    beginSession(boardClockEpochMs, 0, bake)
    setRecordState({ recording: true, quiet, startedAt: Date.now(), error: null })
    return true
}

/** What every take wires once it starts: the board's clock on take time
 *  (`epochMs` + `shiftMs` + the take's own time; to the microsecond, and
 *  while an input is handled its row's time, as the replay's handler reads
 *  it), live-pointer decisions and job turns into the take, the board's
 *  bake landing, keys that took a command, and the panel's rect. */
function beginSession(epochMs: number, shiftMs: number, bake: BoardBake | null): void {
    const rec = magerie.record!
    setBoardClock(() => epochMs + shiftMs + rec.nowMs())
    // What live-pointer catch-up decides is in the take, for its replay to
    // play back in place of its own judgement.
    setLivePointerDecisionSink((d) => rec.note("ui", JSON.stringify({ k: LIVE_POINTER, d })))
    // Where each job's turns fell among the rows, for its replay to wait at.
    setJobTurnSink((job, k) => rec.note("ui", JSON.stringify({ k: JOB_TURN, d: { job, k } })))
    if (bake) landBoard(bake)
    setKeyOutcomeSink(onKeyOutcome)
    // The video posters the board shows: those held now, then each fetched.
    notedPosters.clear()
    setPosterSink(notePoster)
    updateExcludedRect()
}

/** What a punch-in records into (record/replay.ts's Record from here). */
export interface PunchInStart {
    /** The take it goes into at Stop. */
    take: string
    /** The recording it is punched into, and where in that one's own time. */
    parent: number
    atMs: number
    /** Where on the played path it starts: the board's clock goes on from
     *  there, as the replay's would. */
    pathMs: number
    /** The take's own (the replay's ids, seeds and board clock go on). */
    takeSalt: string
    boardClockEpochMs: number
    /** Once the recording is finished: folded into the take, or saved on its
     *  own, or never started (no path). */
    ended: (result: NativeTakeResult) => void
}

/** Record from here, in a replay window: the board as it is now is baked
 *  into a recording of its own in the support folder, which goes into the
 *  take at Stop. The take's id and seed stream goes on from where the
 *  replay has it, so a replay of the played path mints the same. */
export function startPunchIn(p: PunchInStart): { ok: true } | { ok: false; error: string } {
    const rec = magerie.record
    if (!rec || !host || !replayWindow()) return { ok: false, error: "Recording is not available here" }
    if (rec.isRecording()) return { ok: false, error: "A take is recording" }
    const reserved = rec.reserve(magerie.fs.join(takesFolder(), `${stamp(new Date())} ${fileSafe(stem(p.take))} recording.mgr`))
    if (!reserved.ok) return { ok: false, error: reserved.error }
    const path = reserved.path
    const bake = host.bakeBoard(path)
    if (!bake) {
        rec.release(path)
        return { ok: false, error: "Could not write the board into the recording" }
    }
    const meta = {
        app: "Magerie",
        version: magerie.version,
        sourceStamp: magerie.sourceStamp,
        platform: magerie.platform,
        devicePixelRatio: magerie.getDevicePixelRatio(),
        boardName: stem(p.take),
        startedBy: "press",
        takeSalt: p.takeSalt,
        boardClockEpochMs: p.boardClockEpochMs,
        settings: JSON.stringify(takeSettingsSnapshot(loadSettings())),
    }
    lastUi = null
    rec.setVolatileParamKeys(VOLATILE_PARAM_KEYS)
    const started = rec.start(
        { path, metaJson: JSON.stringify(meta), boardPending: true, punchInto: p.take, punchParent: p.parent, punchAtMs: p.atMs },
        (result) => {
            dropBoard("the recording ended before its board was written")
            if (getRecordState().recording && !rec.isRecording()) endSession()
            setRecordState({ recording: false, startedAt: 0 })
            p.ended(result)
        },
    )
    if (!started.ok) {
        rec.release(path)
        return { ok: false, error: started.error }
    }
    beginSession(p.boardClockEpochMs, p.pathMs, bake)
    // The clock shows the time on the played path.
    setRecordState({ recording: true, startedAt: Date.now() - p.pathMs, error: null })
    return { ok: true }
}

function endSession(): void {
    endTake()
    setBoardClock(null)
    setLivePointerDecisionSink(null)
    setJobTurnSink(null)
    if (panelLayoutDue) clearTimeout(panelLayoutDue)
    panelLayoutDue = null
    setKeyOutcomeSink(null)
    setPosterSink(null)
    notedPosters.clear()
    lastUi = null
}

/** A ui row kind: one live-pointer catch-up decision, as `d`. */
export const LIVE_POINTER = "livePointer"

/** The bake under way for the running (or finishing) take's board. */
let boardBake: { bake: BoardBake; timer: ReturnType<typeof setTimeout> | null } | null = null

/** Poll the board's bake each frame, from the next one (the press pays only
 *  the bake's beginning), and hand native the outcome. */
function landBoard(bake: BoardBake): void {
    const owned = { bake, timer: null as ReturnType<typeof setTimeout> | null }
    boardBake = owned
    const step = () => {
        owned.timer = null
        if (boardBake !== owned) return
        let r: ReturnType<BoardBake["poll"]>
        try {
            r = bake.poll()
        } catch (e) {
            r = { ok: false, error: e instanceof Error ? e.message : String(e) }
        }
        if (r === "pending") {
            owned.timer = setTimeout(function pollTakeBoard() { step() }, BOARD_POLL_MS)
            return
        }
        boardBake = null
        magerie.record?.boardReady(r.ok, r.ok ? undefined : r.error)
    }
    owned.timer = setTimeout(function pollTakeBoard() { step() }, 0)
}

/** Tests: a take's board is still being written. */
export function _boardBakePendingForTests(): boolean {
    return boardBake !== null
}

/** The board's bake stops being waited for (its take ended without it, or
 *  the window's host went): native is told, if it still waits. */
function dropBoard(why: string): void {
    const owned = boardBake
    if (!owned) return
    boardBake = null
    if (owned.timer) clearTimeout(owned.timer)
    magerie.record?.boardReady(false, why)
}

/** The take's file is finished (native, after Stop or a failed write). */
function takeEnded(result: NativeTakeResult, bake: BoardBake | null, quiet: boolean): void {
    if (boardBake && boardBake.bake === bake) dropBoard("the take ended before its board was written")
    // A write the disk refused stopped the take natively: this window
    // stops with it.
    if (getRecordState().recording && !magerie.record?.isRecording()) endSession()
    // The board never reached the take's file: there is no take.
    if (!result.path) {
        setRecordState({ recording: false, quiet: false, startedAt: 0, error: `Could not record: ${result.error}` })
        return
    }
    const saved = formatElapsed(Math.floor(result.endMs / 1000))
    // A pasted file lost (moved or changed before the take read it) does not
    // stop the take: it is saved, and says what it lacks.
    const lostOnly = !result.failed && (result.lost?.length ?? 0) > 0
    const error = !result.error ? (result.moveError ?? null)
        : lostOnly ? `Saved. ${result.error.charAt(0).toUpperCase()}${result.error.slice(1)}.`
        : `Take stopped: ${result.error}. Saved up to ${saved}.`
    if (quiet) dropOldTalks()
    else host?.addRecent?.(result.path)
    // The next take may run already.
    const over = magerie.record?.isRecording() ? {} : { recording: false, quiet: false, startedAt: 0 }
    setRecordState({ ...over, lastTake: result, ...(error ? { error } : {}) })
}

/** Stop. The press or key that stops is not in the take. The file is
 *  finished off the main thread; `lastTake` is set when it is. */
export function stopTake(via: RecordVia = "call"): void {
    const rec = magerie.record
    if (!rec || !rec.isRecording()) {
        endSession()
        if (getRecordState().recording) setRecordState({ recording: false, quiet: false, startedAt: 0 })
        return
    }
    // The native Stop asks for the last checkpoint's state.
    rec.stop(via)
    endSession()
    setRecordState({ recording: false, quiet: false, startedAt: 0 })
}

/** At launch: takes a crash cut short are finished from their rows and
 *  saved beside their boards, a talk's with the other talks. */
export function recoverTakes(): Promise<NativeTakeResult[]> {
    const rec = magerie.record
    if (!recordAvailable() || !rec) return Promise.resolve([])
    return new Promise((resolve) => {
        const started = rec.recoverInBackground(takesFolder(), (recovered) => {
            for (const r of recovered) if (magerie.fs.dirname(r.path) !== talksFolder()) host?.addRecent?.(r.path)
            if (recovered.length > 0) setRecordState({ lastTake: recovered[recovered.length - 1] })
            dropOldTalks()
            resolve(recovered)
        })
        if (!started) resolve([])
    })
}

/** Voice Notes' mic is on: its talk is saved in a take of its own, which
 *  shows nothing new; one a person started already has it. */
export function saveTalk(): { started: boolean; error: string } {
    if (!host || !recordAvailable() || magerie.record?.isRecording()) return { started: false, error: "" }
    if (boardBake) {
        // A take's board is still landing in its file: a turn later.
        carryOn = { quiet: true, timer: null }
        carryOnTake()
        return { started: true, error: "" }
    }
    if (startTake("call", true)) return { started: true, error: "" }
    return { started: false, error: getRecordState().error ?? "" }
}

const DAY_MS = 24 * 3600 * 1000
/** How long a talk's recording is kept, and how much of them at most, bytes.
 *  Guesses. Settings says the first (app/VoiceNotesSettingsRow.tsx), the panel both, once (voice/FirstWords.tsx). */
export const TALK_DAYS = 30
export const TALKS_GB = 2
const TALKS_MOST = TALKS_GB * 1e9
let talksMost = TALKS_MOST
/** take_meta's `kept` in a recording that Voice Notes deletes by itself. */
const TALK_KEPT = "for a while"

/** Tests: a smaller limit, bytes; null restores. */
export function _setTalksMostForTests(bytes: number | null): void {
    talksMost = bytes ?? TALKS_MOST
}

/** When a talk's recording began, by the name this app gave it, ms; 0 for any other file. */
function talkStart(name: string): number {
    const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d)-(\d\d)-(\d\d) take \d+\.mgr$/.exec(name)
    if (!m) return 0
    const [y, mo, d, h, mi, s] = m.slice(1).map(Number)
    return new Date(y, mo - 1, d, h, mi, s).getTime()
}

/** Talks' recordings past their days go for good, then the oldest until the
 *  rest fit. Only files that say they are kept for a while: one from before
 *  that, one that cannot be read, and anything a person put here, stays.
 *  Never the newest, nor one still written or that a window shows. At a
 *  talk's end and at launch. */
function dropOldTalks(): void {
    const rec = magerie.record
    const listed = magerie.fs.readDir(talksFolder())
    if (!rec || !listed.ok) return
    const named = listed.value.filter((f) => f.isFile && talkStart(f.name) > 0).sort((a, b) => talkStart(a.name) - talkStart(b.name) || a.modifiedAt - b.modifiedAt)
    const oldest = Date.now() - TALK_DAYS * DAY_MS
    const sum = (of: typeof named) => of.reduce((n, f) => n + f.size, 0)
    // Mostly nothing is due, and no file is opened to find that out.
    if (named.length < 2 || (talkStart(named[0].name) >= oldest && sum(named) <= talksMost)) return
    const mine = named.slice(0, -1).filter((f) => {
        const meta = new Map((rec.readTable(f.path, "take_meta") ?? []).map((r) => [r.key, r.value]))
        return meta.get("startedBy") === "voice" && meta.get("kept") === TALK_KEPT && meta.get("state") !== "recording"
    })
    let size = sum(mine) + named[named.length - 1].size
    for (const f of mine) {
        if (talkStart(f.name) >= oldest && size <= talksMost) return
        if (rec.heldOpen(takesFolder(), f.path)) continue
        if (magerie.fs.delete(f.path).ok) size -= f.size
    }
}

/** The talk ended, and its take with it. */
export function talkSaved(): void {
    if (carryOn?.quiet) dropCarryOn()
    if (getRecordState().quiet) stopTake("call")
}

/** One talk's file, at most, bytes: past it the next is begun. A guess. */
const TALK_FILE_MOST = 500e6
let talkFileMost = TALK_FILE_MOST

/** Tests: a smaller limit, bytes; null restores. */
export function _setTalkFileMostForTests(bytes: number | null): void {
    talkFileMost = bytes ?? TALK_FILE_MOST
}

/** The talk's take goes on in a new file when this one is large. Called where
 *  nothing is being said: what belongs together is in one file. */
export function turnTalkFile(): void {
    const path = getRecordState().quiet && magerie.record?.isRecording() ? magerie.record.status()?.path : ""
    const stat = path ? magerie.fs.stat(path) : null
    if (!stat?.ok || stat.value.size < talkFileMost) return
    stopTake("call")
    startTake("call", true)
}

/** A readable line from JS. `coalesce`: lines with the same key closer than
 *  a second read as one range. */
export function noteTimeline(kind: string, text: string, coalesce?: string): void {
    const rec = magerie.record
    if (!rec || !rec.isRecording()) return
    rec.note("timeline", JSON.stringify(coalesce ? { kind, text, coalesce } : { kind, text }))
}

/** An agent's MCP tool call (mcp/server.ts), as a result to replay. The
 *  ui_* tools are not: they inject input, which the take records as input. */
export function noteAgentCall(tool: string, args: unknown): void {
    const rec = magerie.record
    if (!rec || !rec.isRecording() || tool.startsWith("ui_")) return
    rec.note("ui", JSON.stringify({ k: "agent", tool, args }))
    const summary = summarizeArgs(args)
    noteTimeline("agent", `agent ${tool}${summary ? " " + summary : ""}`)
}

function summarizeArgs(args: unknown): string {
    if (!args || typeof args !== "object") return ""
    const a = args as Record<string, unknown>
    const parts: string[] = []
    for (const key of ["action", "verb", "type", "nodeType", "label", "name"]) {
        if (typeof a[key] === "string") parts.push(String(a[key]))
    }
    const s = parts.join(" ")
    return s.length > 80 ? s.slice(0, 77) + "..." : s
}

/** Ms since the take began, as its rows have it; -1 with none running. */
export function takeNowMs(): number {
    const rec = magerie.record
    return rec && rec.isRecording() ? rec.nowMs() : -1
}

/** A `voice` row (voice/inTake.ts has their shapes): what Voice Notes heard and an agent took. */
export function noteVoice(what: string, data: Record<string, unknown>): void {
    const rec = magerie.record
    if (!rec || !rec.isRecording()) return
    rec.note("ui", JSON.stringify({ k: "voice", do: what, ...data }))
}

/** A paste the board turned into nodes (node-graph/hooks/usePasteNodes.ts):
 *  the files' bytes go into the take, so it replays on another Mac, and the
 *  clipboard as the paste read it (`clipboard`, a `pasteClip` payload), so a
 *  replay's paste reads the same. */
export function notePaste(what: string, files: readonly string[], text?: string, clipboard?: unknown): void {
    const rec = magerie.record
    if (!rec || !rec.isRecording()) return
    const fs = magerie.fs
    for (const path of files) rec.addPayload({ kind: "pasteFile", name: fs.basename(path), path })
    if (text !== undefined) rec.addPayload({ kind: "pasteText", name: what, mime: "text/plain", text })
    const clip = clipboard === undefined ? 0
        : rec.addPayload({ kind: "pasteClip", name: what, mime: "application/json", text: JSON.stringify(clipboard) })
    // A talk's file says a file's name, not where it is.
    const said = getRecordState().quiet ? files.map((f) => fs.basename(f)) : files
    rec.note("ui", JSON.stringify({ k: "paste", what, files: said, chars: text?.length ?? 0, ...(clip ? { clip } : {}) }))
    const names = files.map((f) => fs.basename(f))
    const shown = names.length ? names.slice(0, 3).join(", ") + (names.length > 3 ? `, +${names.length - 3}` : "") : what
    noteTimeline("paste", `paste ${shown}`)
}

/** A board switch stopped a take, and the new board's is still to start. */
let carryOn: { quiet: boolean; timer: ReturnType<typeof setTimeout> | null } | null = null

/** Opening or making another board in this window stops the take first: a
 *  take is one board's. `carryOnTake` starts the new board's. */
export function stopTakeForBoardSwitch(): void {
    if (!magerie.record?.isRecording()) return
    const quiet = getRecordState().quiet
    stopTake("call")
    carryOn = { quiet, timer: null }
}

/** The new board is in: when the switch stopped a take, the next one starts,
 *  so what a person records does not end without a word. */
export function carryOnTake(): void {
    const next = carryOn
    if (!next) return
    if (next.timer) clearTimeout(next.timer)
    // A turn later the graph is the new board's; the old take's board may
    // still be landing in its file.
    next.timer = setTimeout(function startNextTake() {
        if (boardBake) return carryOnTake()
        carryOn = null
        if (host && recordAvailable() && !magerie.record?.isRecording()) startTake("call", next.quiet)
    }, BOARD_POLL_MS)
}

function dropCarryOn(): void {
    if (carryOn?.timer) clearTimeout(carryOn.timer)
    carryOn = null
}

/** The clipboard's image as the paste saved it (`getClipboardImagePath`):
 *  its bytes go into the take. */
export function notePasteImage(path: string): void {
    const rec = magerie.record
    if (!rec || !rec.isRecording()) return
    rec.addPayload({ kind: "pasteImage", name: magerie.fs.basename(path), mime: "image/png", path })
}

/** A Webpage node's render as the take saw it: the PNG it drew, by hash, so
 *  a replay shows the same page without loading it. */
export function noteWebSnapshot(nodeId: string, url: string, path: string, info: Record<string, unknown>): void {
    const rec = magerie.record
    if (!rec || !rec.isRecording()) return
    const payload = rec.addPayload({ kind: "web", name: url, mime: "image/png", path })
    rec.note("ui", JSON.stringify({ k: "web", node: nodeId, url, payload, ...info }))
}

/** A ui row kind: a video poster the board showed (`key`, the oEmbed's
 *  `poster`, its thumbnail's `payload` seq, 0 for none). */
const WEB_POSTER = "webPoster"

// The posters this take holds already, by key.
const notedPosters = new Set<string>()

/** A Webpage node's video poster (YouTube, Vimeo), as the board showed it:
 *  its thumbnail's bytes and its words go into the take, so a replay or an
 *  export draws it with no network. Once a take each. */
function notePoster(key: string, held: SessionPoster): void {
    const rec = magerie.record
    if (!rec || !rec.isRecording() || notedPosters.has(key)) return
    notedPosters.add(key)
    const payload = held.thumbnail ? rec.addPayload({ kind: WEB_POSTER, name: key, mime: thumbnailMime(held.poster.thumbnailUrl), data: held.thumbnail }) : 0
    rec.note("ui", JSON.stringify({ k: WEB_POSTER, key, poster: held.poster, payload }))
}

function thumbnailMime(url: string): string {
    if (/\.png(\?|$)/i.test(url)) return "image/png"
    if (/\.webp(\?|$)/i.test(url)) return "image/webp"
    return "image/jpeg"
}

// Terminal node id -> its session id, kept always (a take that starts later
// names the terminals already running).
const terminalSessions = new Map<string, string>()

/** A Terminal node's shell started ("" when it stopped). The output rows
 *  (`terminal` payloads, written natively) name the session. */
export function noteTerminalSession(nodeId: string, sessionId: string): void {
    if (sessionId) terminalSessions.set(nodeId, sessionId)
    else terminalSessions.delete(nodeId)
    const rec = magerie.record
    if (!rec || !rec.isRecording()) return
    rec.note("ui", JSON.stringify({ k: "terminal", node: nodeId, session: sessionId }))
}
