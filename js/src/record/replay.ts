// A replay window (docs/design/record-mode.md section 2b, phase 2): a .mgr
// opened in a window of its own. The board is a scratch copy of the take's
// start the player drives; the .mgr is only read. The window never records,
// never saves and never reads as edited.

import { beginTake, endTake, setBoardClock, setLivePointerDecisionSource, setJobTurnSource, startPaintVersions, VOLATILE_PARAM_KEYS } from "../determinism"
import type { LivePointerDecision } from "../determinism"
import { setSettingsOverride } from "../settings"
import { setIdSources } from "../graph-model"
import { LIVE_POINTER, recordHost, startPunchIn, takesFolder } from "./session"
import { startReplayCheck, stopReplayCheck } from "./replayCheck"
import { readTurns, startTurns, stopTurns, turnSource } from "./replayTurns"
import { getRecordState, setRecordState } from "./store"
import { recordModeRuns } from "./hidden"
import { setPosterSource } from "../webvideo"
import type { SessionPoster } from "../webvideo"
import type { NativeTakeRecordings, NativeTakeResult } from "../magerie"
import type { BoardBake, PunchIn, PunchPoint, RecordPaintState, ReplayPosition, ReplayWindow } from "./types"

let current: ReplayWindow | null = null
/** The take's recordings and played path, as last read. */
let recordings: NativeTakeRecordings | null = null

type View = { x: number; y: number; scale: number }
/** What the player needs from the take besides its input (native): the
 *  ids made in creation order, and the view at each checkpoint. */
let script: {
    nodeIds: { t: number; id: string }[]
    wireIds: { t: number; id: string }[]
    views: { t: number; view: View }[]
    /** Live-pointer catch-up's decisions, by stroke id. */
    livePointer: Map<string, LivePointerDecision[]>
    /** Where each job's turns fell. */
    turns: { t: number; job: string; k: number }[]
    /** Each painted node's paint count at Record: its first paintVersion in
     *  the take, less the commit that sent it (the count is the window's and
     *  is never saved, so the board the take starts from holds none). */
    paintCounts: Map<string, number>
} | null = null

function readScript(takePath: string): NonNullable<typeof script> {
    const rec = magerie.record!
    const out: NonNullable<typeof script> = { nodeIds: [], wireIds: [], views: [], livePointer: new Map(), turns: [], paintCounts: new Map() }
    const seen = new Set<string>()
    // openReplay read the take whole already: a refusal here is a file
    // changed under the window, and the window plays without the ids.
    const deltas = rec.rows(takePath, "deltas")
    for (const d of deltas.ok ? deltas.rows : []) {
        if (d.k === "params" && !out.paintCounts.has(d.node) && typeof d.values.paintVersion === "number") out.paintCounts.set(d.node, d.values.paintVersion - 1)
        const id = d.k === "nodeAdded" ? d.node : d.k === "wireAdded" ? d.wire : null
        if (!id || seen.has(id)) continue
        seen.add(id)
        ;(d.k === "nodeAdded" ? out.nodeIds : out.wireIds).push({ t: d.t, id })
    }
    const checkpoints = rec.rows(takePath, "checkpoints")
    for (const c of checkpoints.ok ? checkpoints.rows : []) {
        if (c.view) out.views.push({ t: c.t, view: c.view })
    }
    const ui = rec.rows(takePath, "ui")
    out.turns = readTurns(ui.ok ? ui.rows : [])
    for (const u of ui.ok ? ui.rows : []) {
        if (u.k !== LIVE_POINTER) continue
        const d = u.d as LivePointerDecision | undefined
        if (!d || typeof d.stroke !== "string") continue
        const list = out.livePointer.get(d.stroke)
        if (list) list.push(d)
        else out.livePointer.set(d.stroke, [d])
    }
    return out
}

/** A take's file name: Magerie Replay. */
export function isTakePath(path: string | null | undefined): boolean {
    return !!path && /\.mgr$/i.test(path)
}

/** Replay is where recording is (hidden.ts). */
export function replayAvailable(): boolean {
    return recordModeRuns()
}

function scaleText(n: number): string {
    return String(Math.round(n * 100) / 100)
}

/** This take's window is bigger than the screen holds (TakePlayer::Fit),
 *  so it does not play in this window: the window could not take its size,
 *  and its input would land on another layout. Export still works: a
 *  headless Magerie draws it at its size (TakeExport, in the background). */
export function tooBigForScreen(): boolean {
    const fit = current ? magerie.record?.playStatus()?.screen : null
    return !!fit && !fit.fits
}

/** What the replay's face says about the take before it plays: a take a
 *  crash cut short and the next launch finished, a take that ended without
 *  all of itself, or one recorded at another display scale. Empty for a
 *  whole take on a display like its own. */
export function replayNotes(): string[] {
    if (!current) return []
    const meta = current.meta
    const notes: string[] = []
    if (meta.state === "recovered") notes.push("Recovered after a crash.")
    if (meta.state === "incomplete") {
        const why = (meta.error ?? "").trim().replace(/\.$/, "")
        notes.push(why ? `Incomplete. ${why.charAt(0).toUpperCase()}${why.slice(1)}.` : "Incomplete.")
    }
    const recorded = Number(meta.devicePixelRatio)
    const shown = magerie.getDevicePixelRatio()
    if (recorded > 0 && shown > 0 && Math.abs(recorded - shown) > 0.01) {
        notes.push(`Recorded at ${scaleText(recorded)}x, shown at ${scaleText(shown)}x.`)
    }
    if (!parsePaint(meta.paint)) notes.push("The brush wasn't recorded. It plays with the one picked now.")
    if (tooBigForScreen()) {
        // Export says it works only where it does (a headless export here).
        notes.push(magerie.record?.exportStatus?.().backgroundAvailable ? "Too big to play on this screen. Export still works." : "Too big to play on this screen.")
    }
    return notes
}

/** This window's replay, null for a board. */
export function replayWindow(): ReplayWindow | null {
    return current
}

/** The take this window replays (its .mgr path), null for a board. */
export function replayTakePath(): string | null {
    return current?.takePath ?? null
}

function parseSettings(text: string | undefined): Parameters<typeof setSettingsOverride>[0] {
    if (!text) return null
    try {
        const v: unknown = JSON.parse(text)
        return v && typeof v === "object" && !Array.isArray(v) ? (v as Parameters<typeof setSettingsOverride>[0]) : null
    } catch {
        return null
    }
}

function parsePaint(text: string | undefined): RecordPaintState | null {
    if (!text) return null
    try {
        const v: unknown = JSON.parse(text)
        if (!v || typeof v !== "object" || Array.isArray(v)) return null
        const p = v as Partial<RecordPaintState>
        return typeof p.tool === "string" && typeof p.color === "string" && p.tools && typeof p.tools === "object" ? (p as RecordPaintState) : null
    } catch {
        return null
    }
}

function stem(path: string): string {
    const base = magerie.fs.basename(path)
    const ext = magerie.fs.extname(base)
    return ext ? base.slice(0, -ext.length) : base
}

/** Make this window a replay of the take at `takePath`: its board is cloned
 *  into `scratchDir` for the window to load. From then on the window does
 *  not record. */
export function openReplayWindow(takePath: string, scratchDir: string): { ok: true; replay: ReplayWindow } | { ok: false; error: string } {
    const rec = magerie.record
    if (!replayAvailable() || !rec) return { ok: false, error: "Replay is not available here" }
    if (current) return { ok: false, error: "This window replays a take already" }
    const fs = magerie.fs
    if (!fs.exists(scratchDir)) fs.mkdir(scratchDir, true)
    const scratchPath = fs.join(scratchDir, `replay-${Date.now()} ${stem(takePath)}.mage`)
    const opened = rec.openReplay(takePath, scratchPath, takesFolder())
    if (!opened.ok) return { ok: false, error: opened.error }
    current = { takePath, scratchPath, name: stem(takePath), meta: opened.meta, payloadDir: scratchPath + ".payloads" }
    recordings = rec.recordings(takePath)
    // The board's hashes skip what the take's did.
    rec.setVolatileParamKeys(VOLATILE_PARAM_KEYS)
    script = readScript(takePath)
    setPosterSource(takePosters())
    // The window runs on the take's settings; a take from before them runs
    // on the window's own.
    const settings = parseSettings(opened.meta.settings)
    if (settings) setSettingsOverride(settings)
    setRecordState({ error: null, punch: null })
    return { ok: true, replay: current }
}

/** The video posters the take's board showed, by key: the replay's video
 *  nodes draw these and fetch nothing (a poster the take lacks draws the
 *  offline card). */
function takePosters(): (key: string) => SessionPoster | null {
    const posters = new Map<string, SessionPoster>()
    for (const p of magerie.record?.playPosters() ?? []) {
        const read = p.path ? magerie.fs.readFileBuffer(p.path) : null
        posters.set(p.key, { poster: p.poster, thumbnail: read?.ok ? read.value : null })
    }
    return (key) => posters.get(key) ?? null
}

/** The take's view at `t`: the last checkpoint's at or before it, else the
 *  first's (the view at Record). */
function replayViewAt(t: number): View | null {
    if (!script || script.views.length === 0) return null
    let view = script.views[0].view
    for (const c of script.views) {
        if (c.t > t) break
        view = c.view
    }
    return view
}

/** Play the take from `fromMs` (0) at `rate` (1, real time): the view jumps
 *  to the take's there first, and new nodes and wires get the take's ids
 *  (from its stream, or for a take from before the salt its rows). The take's graph changes gate the clock as it
 *  plays (replayCheck.ts); `now` is that check's wall clock, for tests. False
 *  when this window is not a replay. */
export function playReplay(options?: { fromMs?: number; rate?: number; now?: () => number }): boolean {
    const rec = magerie.record
    if (!current || !script || !rec || tooBigForScreen()) return false
    const from = options?.fromMs ?? 0
    const view = replayViewAt(from)
    if (view) recordHost()?.setView(view)
    // A salted take's board mints the take's ids from its stream, in the
    // order the code mints them (a Subgraph's interior, a node an undo brings
    // back with its own id, mint nothing a queue would hand out). A take from
    // before the salt gets its ids from the rows, in the order it made them.
    if (!current.meta.takeSalt) {
        const nodes = script.nodeIds.filter((n) => n.t >= from).map((n) => n.id)
        const wires = script.wireIds.filter((w) => w.t >= from).map((w) => w.id)
        setIdSources(() => nodes.shift(), () => wires.shift())
    }
    // From the take's start the board mints the take's ids and seeds from the
    // start of its stream; a play from later goes on with the count. A take
    // from before the salt has none: its seeds were random anyway.
    if (from === 0) {
        // The brush in hand at Record, again: a play before this one may
        // have picked another (a take from before it was kept: as it is).
        const paint = parsePaint(current.meta.paint)
        if (paint) recordHost()?.setPaintState?.(paint)
        beginTake(current.meta.takeSalt ?? "")
        // The board is the take's start: so is each node's paint count.
        startPaintVersions(script.paintCounts)
    }
    // The board's clock is the take's: a gate's hold holds it too.
    const epoch = Number(current.meta.boardClockEpochMs ?? 0)
    setBoardClock(() => epoch + rec.playNowMs())
    const decisions = script.livePointer
    setLivePointerDecisionSource((stroke) => decisions.get(stroke) ?? [])
    // A job's turns wait where the take had them, held by the check's gate:
    // with no check (no host), they go on at once.
    startTurns(recordHost() ? script.turns : [], from)
    setJobTurnSource(turnSource)
    // Play first: it lifts the gate, which the check then sets.
    if (!rec.play({ fromMs: from, rate: options?.rate ?? 1 })) return false
    playedOnce = true
    startReplayCheck(current.takePath, from, options?.now, () => !scrubbing)
    return true
}


/** Where the take is: take time, its end, playing or not, held by a gate,
 *  paused by a person's press. Null when this window is not a replay. */
export function replayPosition(): ReplayPosition | null {
    const s = current ? magerie.record?.playStatus() : null
    if (!s) return null
    return { nowMs: s.nowMs, endMs: s.endMs, playing: s.playing, started: playedOnce, scrubbing, pausedByPerson: s.pausedByPerson }
}

let playedOnce = false
let scrubbing = false
const positionListeners = new Set<() => void>()

/** Called when the take's position changes by a call (a scrub ends, a
 *  pause): the face reads it then, not at its next poll. */
export function subscribeReplayPosition(listener: () => void): () => void {
    positionListeners.add(listener)
    return () => { positionListeners.delete(listener) }
}

function positionChanged(): void {
    for (const l of [...positionListeners]) l()
}

/** False while a replay window is paused: the board only looks (pan, zoom,
 *  select), and a change a person makes is refused. A board, a playing take,
 *  a scrub and a punch-in recording edit as usual: those changes are the
 *  take's. */
export function replayLetsEdit(): boolean {
    if (!current || scrubbing || magerie.record?.isRecording()) return true
    return magerie.record?.playStatus()?.playing ?? true
}

/** Pause where the take is. */
export function pauseReplay(): void {
    magerie.record?.pause()
    positionChanged()
}

/** Play from where the take is, in real time: the view snaps to the take's
 *  there. At its end, from the start. */
export async function resumeReplay(): Promise<boolean> {
    const rec = magerie.record
    const pos = replayPosition()
    if (!rec || !pos || pos.playing || scrubbing || tooBigForScreen()) return false
    if (!playedOnce) return playReplay({ fromMs: pos.nowMs })
    if (pos.nowMs >= pos.endMs && !(await scrubReplay(0))) return false
    const view = replayViewAt(replayPosition()!.nowMs)
    if (view) recordHost()?.setView(view)
    return rec.resume(1)
}

/** Move the take to `toMs`, paused there: forward, the input up to it runs
 *  as fast as the board takes it (its gates hold); back, the board starts
 *  again from the take's start and runs up to it. Either way the board is
 *  the take's at `toMs`, its pixels and ids included. */
export async function scrubReplay(toMs: number): Promise<boolean> {
    return seekReplay(toMs, false)
}

/** scrubReplay, the board loaded afresh first when `restart` (the take
 *  changed under it: a punch-in, a switch). */
async function seekReplay(toMs: number, restart: boolean): Promise<boolean> {
    const rec = magerie.record
    const pos = replayPosition()
    const host = recordHost()
    if (!rec || !pos || !current || !host || scrubbing || rec.isRecording()) return false
    const to = Math.max(0, Math.min(toMs, pos.endMs))
    scrubbing = true
    try {
        rec.pause()
        if (restart || !playedOnce || to < pos.nowMs) {
            if (playedOnce) {
                if (!(await host.restartBoard())) return false
                // The board the restart loaded mounts over the next frames:
                // the take's first input is for it, not the one it replaced.
                for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 16))
            }
            if (!playReplay({ fromMs: 0, rate: 0 })) return false
        } else if (!rec.resume(0)) {
            return false
        }
        rec.playUntil(to)
        // The catch-up runs on the frame loop; a gate a board never meets
        // snaps within the check's hold, so this ends.
        while (rec.playStatus()?.playing) await new Promise<void>((resolve) => setTimeout(resolve, 16))
        const view = replayViewAt(to)
        if (view) host.setView(view)
        return true
    } finally {
        scrubbing = false
        positionChanged()
    }
}

/** Continue from here: the board as it is now, a new unsaved board in a
 *  window of its own (the take pauses; this window stays its replay). The
 *  window opens once the board's file is written (its layers are read back
 *  off the main thread first). */
export async function continueFromHere(): Promise<{ ok: true } | { ok: false; error: string }> {
    const host = recordHost()
    if (!current || !host) return { ok: false, error: "This window is not a replay" }
    pauseReplay()
    const fs = magerie.fs
    const path = fs.join(fs.dirname(current.scratchPath), `continue-${Date.now()} ${current.name}.mage`)
    const bake = host.bakeBoard(path)
    if (!bake) return { ok: false, error: "The board could not be copied" }
    for (;;) {
        let r: ReturnType<BoardBake["poll"]>
        try {
            r = bake.poll()
        } catch (e) {
            r = { ok: false, error: e instanceof Error ? e.message : String(e) }
        }
        if (r !== "pending") {
            if (r.ok) break
            if (fs.exists(path)) fs.delete(path)
            return { ok: false, error: `The board could not be copied: ${r.error}` }
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 16))
    }
    if (!magerie.window?.openNewAdopting?.(path)) {
        fs.delete(path)
        return { ok: false, error: "No new window opens here" }
    }
    return { ok: true }
}

/** The take's recordings and played path, as last read; null for a board. */
export function replayRecordings(): NativeTakeRecordings | null {
    return current ? recordings : null
}

const SAME_MS = 0.5

/** Where on the played path a punch-in starts, each with the recordings
 *  that can play from there (the scrubber's ticks and their menus). A point
 *  whose punch-ins are all skipped still has its tick: it switches back. */
export function punchPoints(): PunchPoint[] {
    const info = replayRecordings()
    if (!info) return []
    const byId = new Map(info.recordings.map((r) => [r.id, r]))
    const out: PunchPoint[] = []
    info.path.forEach((span, i) => {
        const own = byId.get(span.recording)
        if (!own) return
        const end = span.toMs ?? own.endMs
        const children = info.recordings.filter((c) => c.parent === own.id && c.atMs >= span.fromMs - SAME_MS && c.atMs <= end + SAME_MS)
        const ats: number[] = []
        for (const c of children) if (!ats.some((a) => Math.abs(a - c.atMs) < SAME_MS)) ats.push(c.atMs)
        for (const at of ats.sort((a, b) => a - b)) {
            const here = children.filter((c) => Math.abs(c.atMs - at) < SAME_MS)
            const pathMs = at + span.shiftMs
            const next = info.path[i + 1]
            const inUse = next && here.some((c) => c.id === next.recording) ? next.recording : own.id
            const choices = [...here.map((c) => ({ id: c.id, lengthMs: c.endMs, started: c.started })), { id: own.id, lengthMs: Math.max(0, own.endMs - at), started: own.started }]
            out.push({ pathMs, inUse, parent: own.id, choices: choices.sort((a, b) => b.id - a.id) })
        }
    })
    return out
}

/** The recording a point on the played path is in, and that one's own time
 *  there: what a punch-in at `pathMs` goes into. */
function onPath(pathMs: number): { parent: number; atMs: number } | null {
    const info = replayRecordings()
    if (!info || info.path.length === 0) return null
    let span = info.path[0]
    for (const s of info.path) if (s.shiftMs + s.fromMs <= pathMs + 1e-6) span = s
    const own = info.recordings.find((r) => r.id === span.recording)
    const atMs = Math.max(span.fromMs, Math.min(pathMs - span.shiftMs, own?.endMs ?? Infinity))
    return { parent: span.recording, atMs: Math.round(atMs * 1000) / 1000 }
}

function setPunch(punch: PunchIn | null): void {
    setRecordState({ punch })
}

/** The player reads the take again (a punch-in or a switch changed it), and
 *  the board starts over and runs to `pathMs`, paused there. */
async function reloadAt(pathMs: number): Promise<{ ok: true } | { ok: false; error: string }> {
    const rec = magerie.record
    if (!current || !rec) return { ok: false, error: "This window is not a replay" }
    if (!magerie.fs.exists(current.takePath)) return { ok: false, error: "This take is no longer where it was opened from." }
    const reloaded = rec.reloadReplay(current.takePath, current.payloadDir)
    if (!reloaded.ok) return reloaded
    recordings = rec.recordings(current.takePath)
    script = readScript(current.takePath)
    playedOnce = true
    return (await seekReplay(pathMs, true)) ? { ok: true } : { ok: false, error: "The replay could not go back to that point." }
}

function stopReplaying(): void {
    stopReplayCheck()
    stopTurns()
    setJobTurnSource(null)
    setLivePointerDecisionSource(null)
    setIdSources(null, null)
}

/** Record from here (state 6): the take pauses where it is, and from there
 *  the board is live and recorded, as a new recording of the same take; at
 *  its end, Record more. Stop puts it into the take (state 7). */
export function recordFromHere(): { ok: true } | { ok: false; error: string } {
    const rec = magerie.record
    const pos = replayPosition()
    if (!current || !rec || !pos) return { ok: false, error: "This window is not a replay" }
    if (pos.scrubbing || rec.isRecording()) return { ok: false, error: "The replay is busy" }
    if (!magerie.fs.exists(current.takePath)) return { ok: false, error: "This take is no longer where it was opened from." }
    rec.pause()
    const pathMs = replayPosition()?.nowMs ?? pos.nowMs
    const at = onPath(pathMs)
    if (!at) return { ok: false, error: "This take has no recordings to record into" }
    stopReplaying()
    // A take never played is at its start: its stream starts there too.
    if (!playedOnce) beginTake(current.meta.takeSalt ?? "")
    const takePath = current.takePath
    const started = startPunchIn({
        take: takePath,
        parent: at.parent,
        atMs: at.atMs,
        pathMs,
        takeSalt: current.meta.takeSalt ?? "",
        boardClockEpochMs: Number(current.meta.boardClockEpochMs ?? 0),
        ended: (result) => void punchEnded(takePath, pathMs, result),
    })
    if (!started.ok) {
        // The board is the replay's again, where it was.
        void reloadAt(pathMs)
        return started
    }
    setPunch({ atPathMs: pathMs, phase: "recording" })
    return { ok: true }
}

/** Stop's outcome (state 7): the face comes back, paused where the
 *  recording started, with what became of it. */
async function punchEnded(takePath: string, pathMs: number, result: NativeTakeResult): Promise<void> {
    if (!current || current.takePath !== takePath) return
    let punch: PunchIn
    if (!result.path) {
        punch = { atPathMs: pathMs, phase: "failed", error: result.error ?? "it did not start" }
    } else if (result.foldedInto) {
        punch = { atPathMs: pathMs, phase: "added", recording: result.recording }
    } else {
        const changed = /changed while recording/.test(result.foldError ?? "")
        punch = changed
            ? { atPathMs: pathMs, phase: "onItsOwn", recording: result.recording, ownPath: result.path }
            : { atPathMs: pathMs, phase: "failed", recording: result.recording, ownPath: result.path, error: result.foldError ?? result.error ?? "the fold failed" }
        recordHost()?.addRecent?.(result.path)
    }
    const back = await reloadAt(pathMs)
    setPunch(punch)
    if (!back.ok) setRecordState({ error: back.error })
}

/** Choose which recording plays from `point` (state 5's menu, and Use the
 *  original): the take's edits say so, by one atomic replace, and the board
 *  runs to the point again, paused there. */
export function chooseRecording(point: PunchPoint, id: number): Promise<{ ok: true } | { ok: false; error: string }> {
    const rec = magerie.record
    const info = replayRecordings()
    if (!current || !rec || !info) return Promise.resolve({ ok: false, error: "This window is not a replay" })
    if (id === point.inUse) return Promise.resolve({ ok: true })
    const rows: string[] = []
    for (const c of point.choices) {
        if (c.id === point.parent) continue
        // The newer wins at one point: the chosen one plays when every newer
        // one there is skipped; the original, when every one there is.
        if (c.id === id) rows.push(JSON.stringify({ recording: c.id, use: true }))
        else if (id === point.parent || c.id > id) rows.push(JSON.stringify({ recording: c.id, use: false }))
    }
    const takePath = current.takePath
    return new Promise((resolve) => {
        const started = rec.editTake(takePath, info.identity, rows, (error) => {
            if (error) {
                const gone = !magerie.fs.exists(takePath)
                resolve({ ok: false, error: gone ? "This take is no longer where it was opened from." : `Could not switch: ${error}.` })
                return
            }
            void reloadAt(point.pathMs).then(resolve)
        })
        if (!started) resolve({ ok: false, error: "This window cannot change the take" })
    })
}

/** For a scrub back: the take's board at Record, cloned afresh for the
 *  window to load. The previous scratch board goes with the next purge. */
export function freshReplayBoard(): { ok: true; path: string } | { ok: false; error: string } {
    const rec = magerie.record
    if (!current || !rec) return { ok: false, error: "This window is not a replay" }
    const fs = magerie.fs
    const path = fs.join(fs.dirname(current.scratchPath), `replay-${Date.now()} ${current.name}.mage`)
    const cloned = rec.cloneBoard(current.takePath, path)
    if (!cloned.ok) return cloned
    current = { ...current, scratchPath: path }
    return { ok: true, path }
}

/** This window is a board again: the player and the check stop, ids are the
 *  board's own, and it may record. `discard` deletes the scratch board and its
 *  pasted files too (an open that failed after the clone). */
export function closeReplayWindow(options?: { discard?: boolean }): void {
    stopReplayCheck()
    const was = current
    current = null
    recordings = null
    script = null
    if (getRecordState().punch) setRecordState({ punch: null })
    playedOnce = false
    scrubbing = false
    setIdSources(null, null)
    endTake()
    setBoardClock(null)
    setLivePointerDecisionSource(null)
    setJobTurnSource(null)
    stopTurns()
    setSettingsOverride(null)
    setPosterSource(null)
    magerie.record?.closeReplay()
    if (was && options?.discard) {
        const fs = magerie.fs
        if (fs.exists(was.scratchPath)) fs.delete(was.scratchPath)
        if (fs.exists(was.scratchPath + ".payloads")) fs.deleteRecursive(was.scratchPath + ".payloads")
    }
}

/** Tests: this window is a board again. */
export function _resetReplayForTests(): void {
    closeReplayWindow()
}
