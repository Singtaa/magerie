// A voice note as it is made (docs/design/voice-notes.md sections 8 and 10):
// the speech engine's results, the board acts, the join, the panel's state.
// While the panel or its small line is on the screen the board is recorded,
// and each hold of the talk key (section 10.2n, holds.ts) is a note: what was
// said and drawn while it was down, cut out of the running recording
// (pieces.ts), kept in the app, off the board (notes.ts), and handed to the
// agent picked with the line that reads it. One per JS runtime (one window,
// one board: so one pick per board). The audio is never stored.

import { keepVoiceSkill, removeVoiceSkill, voiceSkillStatus, VOICE_LISTEN_LINE } from "./agentSkill"
import { createActCapture, isLaserAct } from "./capture"
import { changeLines } from "./changes"
import {
    moveVoicePokes, queueVoicePoke, sendVoicePoke, subscribeVoiceDelivery, voiceAgents, voiceAgentTerminal, voiceAgentRestarted, voiceAgentWorking,
    takeOldVoicePokes, voicePokesWaiting, voicePokeWaits,
} from "./delivery"
import { markSpeechUsed, setSpeechUse, speechModelDir, subscribeVoiceGate, voiceUnavailable } from "./gate"
import { tried } from "./guard"
import { findMarks, markedText, tokensIn } from "./join"
import { createAnswerWatch } from "./hung"
import { BEFORE, countWords, liveSince, onlyFillers, partAtHold, SHOWN, strokeIn, wordFor, wordIn } from "./holds"
import { micLevel, micOff, micOn, noteMade, strokesShown, voiceDid, voiceMoment, wordsHeard, wordsSorted } from "./inTake"
import { holdLine, micInUse, micSilence } from "./mics"
import { voiceNames } from "./names"
import {
    clearVoiceNotes, deleteLeftNote, dropClosedNotes, offeredNote, dropSaying, hasVoiceNote, keepSaying, deliverVoiceNote, docOf, keepUntilRead, leftNotes, takeLeftNote, voiceNoteBoard, voiceNoteUnread, watchVoiceNotes,
} from "./notes"
import { noteSections, saveVoiceNote } from "./noteWrite"
import { flowSpans } from "./flow"
import { pieceActs, pieceMarks, pieceShots, pieceTrack, pieceWords } from "./pieces"
import { strokeMarks, strokesDone, strokesSince, strokesText } from "./strokes"
import { createTrackRecorder } from "./track"
import { isTextInputFocused } from "../keybindings"
import { loadSettings, saveSettingsKeys } from "../settings"
import { getRecordState, replayWindow, saveTalk, subscribeRecordState, talkSaved, turnTalkFile } from "../record"
import type { ActCapture, RecordedVoiceNote, TrackRecorder, TrackRecording, VoiceAct, VoiceBoard, VoiceFinal, VoiceFlowSpan, VoiceHold, VoiceHost, VoiceLeftNote, VoiceMark, VoicePiece, VoicePoke, VoiceShot, VoiceState, VoiceStrokeSpan, VoiceWho, VoiceWord, WindowTake } from "./types"

/** A board the person went from while talking: up to when, its graph then, and
 *  what had changed on it. */
interface LeftBoard { board: VoiceBoard; until: number; graph: ReturnType<VoiceHost["getGraph"]>; changes: string[] }

/** How often the marks are joined again while one may still change, ms. */
const REJOIN_MS = 250
/** A piece starting this soon after the one before it goes on from it, ms. */
const GOES_ON = 8000
/** With nothing said, what the pointer did this long ago is let go, ms. */
const IDLE_KEPT = 60_000
/** What a mark looks back over: kept past a cut, ms. */
const LOOK_BACK = 2000
/** Pieces the panel keeps to scroll back through: hours of talk. */
const PIECES = 2000

/** A hold not told yet: the board's params at its start, and whether the engine has
 *  given out every word up to its end, the loudest sound in it (RMS). `window`:
 *  it is over another app's window (window.ts), whose acts and track are its own. */
interface Hold extends VoiceHold { params: Record<string, Record<string, unknown>>; allSaid?: boolean; loudest: number; window?: WindowTake }

/** Words come a little after the key is up.
 *  This many words more may be the hold's, until they have times. */
const LIVE_LAG = 3
/** "Cancelled" shows this long, ms. */
const CANCELLED_SHOWN = 1500
/** The mic stays open this long after a hold, ms: opening it takes a moment, so
 *  only the first hold of a run waits for it (docs/design/voice-train.md). */
export const MIC_STAYS = 20_000
/** "Didn't hear anything" shows this long, ms, after a hold with no words. */
const NOTHING_SHOWN = 1500
/** How often the mics are asked about while the panel is open, ms. */
const MICS_ASKED_MS = 1000
/** A hold shorter than this says nothing of its mic, which was only opening, ms. */
const SILENCE_TOLD = 700
/** What was said this recently may be a hold's whose key is only just down, ms. */
const JUST_SAID = 1000

let host: VoiceHost | null = null
let state: VoiceState = {
    held: "", heldLive: "", getting: false, offline: false, nothing: false, lost: "", mics: [], mic: null, silent: "", micHeard: null, hears: false, terminal: "",
    phase: "off", unavailable: "", text: "", live: "", marks: [], error: "",
    agents: [], agent: "", picked: null, folded: false, firstTime: false, pieces: [], left: [], waiting: 0,
    skill: { agents: [] }, skillError: "", listenCopied: false,
}
const watchers = new Set<() => void>()
/** The mic's level, 0 to 1, with watchers of its own: it changes about 10
 *  times a second, and only the mic's dot shows it. */
let level = 0
const levelWatchers = new Set<() => void>()
/** The agent the person picked, or a note last went to (its key and its name as
 *  listed): a `--listen` that runs again comes back under a new id and the
 *  same key, and stays picked. Only the person's pick changes it, or the same
 *  agent started again, which has a new key (voiceAgentRestarted). */
let pickedKey = ""
let pickedName = ""
/** state.agent while the agent picked works on its last note. */
const WORKING = "working"

// This recording's own: its finals and words, its acts and its track, the
// params at its start, the pictures of what its marks named.
let finals: VoiceFinal[] = []
let words: VoiceWord[] = []
let capture: ActCapture | null = null
let recorder: TrackRecorder | null = null
const markShots = new Map<number, VoiceShot>()
let rejoinTimer: ReturnType<typeof setInterval> | null = null
let paramsAtStart: Record<string, Record<string, unknown>> = {}
/** The params after the last edit, and what changed on a level the person has since left. */
let paramsNow: Record<string, Record<string, unknown>> = {}
let changedElsewhere: string[] = []
/** The boards left while recording whose words are not all in yet, oldest
 *  first, and when the last one before them was left. */
let boardsLeft: LeftBoard[] = []
let boardSince = 0
/** When the words being said began, ms. */
let liveFrom = 0
/** The mic was asked to open, and when it may close: this long after the last
 *  hold ended (Date.now()). */
let micWanted = false
let micTimer: ReturnType<typeof setTimeout> | null = null
let lastHeld = 0
/** The recording under way: up to when its last note told what changed and
 *  holds the strokes, that note's number and when it ended. */
let talk: { told: number; last: number; lastEnd: number } | null = null
/** The holds no note has told yet, oldest first, and all of this recording's. */
let holds: Hold[] = []
let allHolds: VoiceHold[] = []
/** Where the engine cut the sound for a key's down that is no hold yet. */
let cutsEarly: { at: number; t: number }[] = []
/** How many of the words being said were said before the key went down, and by its up. */
let liveSkip = 0
let liveMost = Infinity
/** Strokes of the recording up to here are told, in a note or as the viewers', ms. */
let strokesTold = -1
/** When strokes stood on the screen with Alt held, ms. */
let strokesHeld: { from: number; to: number }[] = []
let cancelledTimer: ReturnType<typeof setTimeout> | null = null
let nothingTimer: ReturnType<typeof setTimeout> | null = null
let micsTimer: ReturnType<typeof setInterval> | null = null
/** The mic the engine says it opened, by name. */
let usingMic = ""
/** Whether the engine still answers, and how this talk was asked for: a new one in its place is the same. */
let answers = createAnswerWatch()
type TalkOptions = Parameters<typeof startVoiceNote>[0]
let asked: TalkOptions = {}
/** This talk took the place of one that hung, and has not answered yet. */
let startedAgain = false
/** The key went down while the mic was still closing, or the speech model on its way: it opens for it then. */
let holdNext = false

function set(patch: Partial<VoiceState>): void {
    state = { ...state, ...patch }
    for (const w of [...watchers]) w()
}

/** The mics as they are now: one plugged in, muted, or made the default meanwhile. */
function lookAtMics(): void {
    const mics = magerie.voice?.mics() ?? []
    if (JSON.stringify(mics) !== JSON.stringify(state.mics)) set({ mics, silent: "" })
}

/** The mic the person picks, kept for every talk from here on; "" the system's default. */
export function pickVoiceMic(id: string): void {
    const m = state.mics.find((x) => x.id === id)
    if (id !== "" && !m) return
    const mic = m ? { id: m.id, name: m.name } : null
    saveSettingsKeys({ voiceMic: mic ?? undefined })
    set({ mic, silent: "" })
    if (recordingNow()) magerie.voice.setMic(id)
}

function setLevel(next: number): void {
    if (next === level) return
    level = next
    for (const w of [...levelWatchers]) w()
}

/** The agents now, and the one that gets the notes: the one picked, never
 *  another in its place: the pick sticks. The first listed only before any
 *  pick. */
function agentsPatch(): Pick<VoiceState, "agents" | "agent" | "picked" | "terminal" | "waiting" | "pieces"> {
    let same = true
    const pieces = state.pieces.map((p) => {
        // A read note stays read, and one that says the same is the same row.
        const now = p.state === "read" ? p.state : pieceState(p.n)
        if (now === p.state) return p
        same = false
        return { ...p, state: now }
    })
    return { ...listedPatch(), waiting: voicePokesWaiting(pickedKey), pieces: same ? state.pieces : pieces }
}

function pieceState(n: number): VoicePiece["state"] {
    return voicePokeWaits(n) ? "waiting" : voiceNoteUnread(n) ? "sent" : "read"
}

function listedPatch(): Pick<VoiceState, "agents" | "agent" | "picked" | "terminal"> {
    const listed = whoListens()
    return { ...listed, terminal: listed.agents.find((a) => a.id === listed.agent)?.terminal ?? (pickedKey ? voiceAgentTerminal(pickedKey) : "") }
}

function whoListens(): Pick<VoiceState, "agents" | "agent" | "picked"> {
    const agents = voiceAgents()
    if (pickedKey) {
        const back = agents.find((a) => a.key === pickedKey)
        if (back) {
            pickedName = back.name
            return { agents, agent: back.id, picked: null }
        }
        const working = voiceAgentWorking(pickedKey)
        return { agents, agent: working ? WORKING : "", picked: { name: pickedName, state: working ? "working" : "gone" } }
    }
    const first = agents.find((a) => a.id === state.agent) ?? agents[0]
    return { agents, agent: first?.id ?? "", picked: null }
}

watchVoiceNotes(() => set(agentsPatch()), () => host?.getBoard() ?? null)

/** A note goes by itself to the first agent that comes this soon after it, ms; an
 *  older one is offered: the person may have moved on. A guess. */
const STILL_MEANT_MS = 60_000
/** Stopped, and the engine gives nothing out for this long: its last words are not waited for. They come in
 *  about 0.1 s; without this a transcriber that hangs keeps the panel from closing or recording again. */
const LAST_WORDS_MS = 10_000
/** This window's notes that no agent came for in time, offered with those from before. */
let offered: VoiceLeftNote[] = []

/** The notes offered for the person to send or delete: a closed window's left unread on
 *  this board, and this window's own. */
function leftPatch(): Pick<VoiceState, "left"> {
    const b = host?.getBoard()
    return { left: b ? [...leftNotes(b), ...offered] : [] }
}

/** Send, on a note left from before: to the agent picked, as any note. */
export function sendLeftVoiceNote(dir: string): void {
    const note = state.left.find((l) => l.dir === dir)
    if (!note || !host) return
    set({ left: state.left.filter((l) => l !== note) })
    const own = offered.includes(note)
    offered = offered.filter((l) => l !== note)
    handOn(own ? note.n : takeLeftNote(note, host.getBoard()), note.words, [{ text: note.words, as: "words" }])
}

/** Delete, on a note left from before. */
export function deleteLeftVoiceNote(dir: string): void {
    const note = state.left.find((l) => l.dir === dir)
    if (!note) return
    deleteLeftNote(note)
    offered = offered.filter((l) => l !== note)
    set({ left: state.left.filter((l) => l !== note) })
}

/** The board's laser (G) or pointer (V) while the key is held, though a
 *  Terminal or a text field has the keyboard; false: the key goes its usual way,
 *  to the board or an editor. */
export function pickBoardTool(key: string): boolean {
    const tool = ({ g: "laser", v: "pointer" } as const)[key.toLowerCase()]
    if (!tool || !host?.setTool || !isTextInputFocused()) return false
    host.setTool(tool)
    return true
}

/** Another board is open, or this one has another file (app/VoiceNotesBridge.tsx). */
export function voiceBoardChanged(): void {
    const b = host?.getBoard()
    if (b) dropClosedNotes(b)
    // One offered, and read since, may be among them.
    offered = offered.filter((l) => hasVoiceNote(l.n))
    if (state.phase !== "off") set(leftPatch())
}

/** Out of the talk, and up with the notes from before. */
function offer(notes: readonly number[]): void {
    if (notes.length === 0) return
    offered = [...offered, ...notes.map(offeredNote).filter((l): l is VoiceLeftNote => l !== null)]
    set({ pieces: state.pieces.filter((p) => !notes.includes(p.n)), ...leftPatch() })
}

subscribeVoiceDelivery(() => {
    // Pieces made before any agent was here go to the first that comes.
    const first = pickedKey === "" && voicePokesWaiting("") > 0 ? voiceAgents()[0] : undefined
    if (first) {
        offer(takeOldVoicePokes(Date.now() - STILL_MEANT_MS))
        pickedKey = first.key
        pickedName = first.name
        moveVoicePokes("", first.key)
    }
    const again = pickedKey === "" ? undefined : voiceAgentRestarted(pickedKey)
    if (again) {
        const before = pickedKey
        pickedKey = again.key
        pickedName = again.name
        moveVoicePokes(before, again.key)
    }
    set(agentsPatch())
})

export function getVoiceState(): VoiceState {
    return state
}

export function subscribeVoiceState(watcher: () => void): () => void {
    watchers.add(watcher)
    return () => { watchers.delete(watcher) }
}

export function getVoiceLevel(): number {
    return level
}

export function subscribeVoiceLevel(watcher: () => void): () => void {
    levelWatchers.add(watcher)
    return () => { levelWatchers.delete(watcher) }
}

export function setVoiceHost(next: VoiceHost | null): void {
    if (!next) {
        closeVoicePanel()
        // The board is gone: so is its pick.
        pickedKey = ""
        pickedName = ""
        offered = []
    }
    host = next
    if (next) clearVoiceNotes()
}

function recordingNow(): boolean {
    return state.phase === "listening" || state.phase === "stopping"
}

/** The speech addon went (Windows): the panel closes as its X closes it, and what
 *  was said to the agent goes. */
subscribeVoiceGate(() => {
    if (state.phase !== "off" && voiceUnavailable()) endVoiceNotes()
})

/** The addon's files are free once the recording is over. */
setSpeechUse({
    now: recordingNow,
    over: () => new Promise((resolve) => {
        if (!recordingNow()) return resolve()
        const stop = subscribeVoiceState(() => {
            if (recordingNow()) return
            stop()
            resolve()
        })
    }),
})

function now(): number {
    return magerie.voice?.nowMs() ?? -1
}

/** The marks of `spoken`: a word names only what was done on the board it was said on. */
function marksOf(spoken: readonly VoiceWord[], acts: readonly VoiceAct[], t: number): VoiceMark[] {
    const marks: VoiceMark[] = []
    let from = boardSince
    for (const to of [...boardsLeft.map((was) => was.until), Infinity]) {
        const first = from === boardSince
        marks.push(...findMarks(spoken.filter((w) => (first || w.t0 >= from) && w.t0 < to), acts.filter((a) => a.tEnd >= from && a.t < to), t, marks.length + 1))
        from = to
    }
    return marks
}

/** Joins the words to the acts again: a mark is provisional until its window
 *  has passed. */
function rejoin(): void {
    // Only what the panel shows: the key and the notes go on without it.
    tried("joining the words to the pointing", rejoinHeld, undefined)
}

/** The words for the agent that no note has yet, and their marks. */
function rejoinHeld(): void {
    const mine = holds.filter((h) => !h.cancelled).map((h) => ({ h, said: saidIn(h) }))
    const acts = capture?.snapshot() ?? []
    const marks = mine.flatMap(({ h, said }) => marksOf(said.flatMap((f) => f.words), actsFor(h, acts), now())).map((m, i) => ({ ...m, n: i + 1 }))
    for (const m of marks) shootMark(m)
    set({ marks, text: markedText(mine.flatMap((x) => x.said), marks), heldLive: liveHeld(state.live) })
}

/** Of the words being said, those for the agent: after the key was let go they are the viewers'. */
function liveHeld(live: string): string {
    const last = holds[holds.length - 1]
    return !last || last.cancelled || live === "" || liveFrom >= last.to ? ""
        : liveSince(live, liveSkip).split(" ").slice(0, Math.max(0, liveMost)).join(" ")
}

/** The finals said while `h` was held, a word at its edge whole. */
function saidIn(h: VoiceHold): VoiceFinal[] {
    return partAtHold(finals, h).filter((f) => f.words.length > 0 && wordIn(h, f.words[0]))
}

/** `acts` without the strokes drawn for the viewers, or for another hold; a
 *  hold over another app's window has its own alone. */
function actsFor(h: Hold, acts: readonly VoiceAct[]): VoiceAct[] {
    return h.window ? h.window.acts() : acts.filter((a) => !isLaserAct(a.kind) || strokeOf(h, shown(a)))
}

/** The stroke on the board is this hold's: of two it showed in, the first has it. */
function strokeOf(h: VoiceHold, s: VoiceStrokeSpan): boolean {
    return allHolds.find((x) => !x.cancelled && onBoardIn(x, s))?.from === h.from
}

/** A stroke on the board falls to the hold; to one over another app's window none does. */
function onBoardIn(h: VoiceHold, s: VoiceStrokeSpan): boolean {
    return !h.overWindow && strokeIn(h, s)
}

/** Every hold not told yet goes without a note; `why`: for whoever talked over a window. */
function dropHolds(why = ""): void {
    for (const h of holds) letGo(h, why)
    holds = []
}

/** The hold is done with its window, if it was over one: note `how` has it, or why there is none. */
function letGo(h: Hold, how: number | string): void {
    tried("ending a talk over a window", () => h.window?.over(how), undefined)
    h.window = undefined
}

/** The stroke, with when it left the screen if Alt kept it there. */
function shown(s: { t: number; tEnd: number }): VoiceStrokeSpan {
    const held = strokesHeld.find((x) => s.tEnd >= x.from - JUST_SAID / 10 && s.tEnd <= x.to)
    return { t: s.t, tEnd: s.tEnd, ...(held ? { shownTo: held.to + SHOWN } : {}) }
}

function whoFor(w: VoiceWord): VoiceWho {
    return wordFor(allHolds, w)
}

/** A settled mark that names a node and is no laser stroke (a stroke took
 *  its own picture at its release): a picture of that node now, once. */
function shootMark(m: VoiceMark): void {
    tried("a mark's picture", () => shoot(m), undefined)
}

function shoot(m: VoiceMark): void {
    if (m.provisional || !m.names || !recorder || markShots.has(m.t)) return
    // Its board is not the one shown now.
    if (boardsLeft.some((was) => m.t < was.until)) return
    const kind = m.act?.kind
    if (isLaserAct(kind)) return
    const shot = recorder.shotOf(m.names.id, m.act?.point, m.act?.place)
    if (shot) markShots.set(m.t, shot)
}

function onResult(json: string): void {
    let r: { kind: string; seq?: number; text?: string; words?: VoiceWord[]; rms?: number; name?: string; open?: boolean; at?: number; t?: number; start?: number; naming?: boolean; ready?: boolean; offline?: boolean; message?: string }
    try { r = JSON.parse(json) } catch { return }
    if (state.phase === "stopping") awaitLastWords()
    switch (r.kind) {
        case "volatile": {
            liveFrom = r.start ?? now()
            // Silence can come as a lone full stop: no words.
            const live = /[\p{L}\p{N}]/u.test(r.text ?? "") ? (r.text ?? "").trim() : ""
            answers.heard(now())
            set({ live, heldLive: liveHeld(live) })
            break
        }
        case "final": {
            const text = r.text ?? ""
            const timed = timedWords(r.words)
            answers.heard(now())
            if (text.trim() && timed.length) {
                finals.push({ text, words: timed, seq: r.seq, naming: r.naming })
                wordsHeard(finals[finals.length - 1], whoFor)
                words.push(...timed)
                // What is being said next starts afresh.
                liveSkip = 0
            }
            set({ live: "" })
            rejoin()
            break
        }
        case "revise": {
            // A final again, with a name the person listed in place of what was heard
            // ("magiri" is "Magerie"): the marks join again on its words.
            const i = finals.findIndex((f) => f.seq !== undefined && f.seq === r.seq)
            if (!r.text?.trim()) break
            const named = { text: r.text, words: timedWords(r.words), seq: r.seq }
            // The recording has every word, also those let go of here.
            if (r.seq !== undefined && named.words.length > 0) wordsHeard(named, whoFor)
            if (i < 0) break
            finals[i] = named
            words = finals.flatMap((f) => f.words)
            rejoin()
            break
        }
        case "cut":
            cutAt(r.at ?? 0, r.t ?? 0)
            break
        case "mic":
            voiceMoment("mic", r.at ?? now(), { open: r.open === true })
            setLevel(0)
            set({ hears: r.open === true })
            break
        case "said":
            // Every word up to that key's down or up is here, named.
            answers.heard(now())
            startedAgain = false
            for (const h of holds) if (h.to <= (r.at ?? 0) + 0.5) h.allSaid = true
            break
        case "level":
            if (!state.hears) set({ hears: true })
            micLevel(r.t ?? now(), r.rms ?? 0)
            heardAt(r.t ?? now(), r.rms ?? 0)
            setLevel(Math.min(1, (r.rms ?? 0) * 8))
            break
        case "model":
            if (r.ready) modelHere()
            else modelComing(r.offline === true)
            break
        case "using":
            usingMic = r.name ?? ""
            lookAtMics()
            break
        case "error":
            console.log(`[voice] the talk ended: ${r.message ?? ""}`)
            // Not again by itself while the key is still down.
            if (state.getting) holdNext = false
            set({ error: r.message ?? "The transcriber stopped." })
            // A talk that cannot hear must not look as if it did: what was said goes, and it ends.
            stopVoiceNote()
            break
        case "done":
            finishRecording()
            endSaving()
            return
    }
    if (state.phase === "listening") settleHolds()
}

/** Sound of this loudness in the 100 ms before `t`: the loudest of each hold it is in. */
function heardAt(t: number, rms: number): void {
    for (const h of holds) if (t > h.from && t - 100 < h.to && rms > h.loudest) h.loudest = rms
}

/** The words that hold a letter or a digit, timed. */
function timedWords(list: VoiceWord[] | undefined): VoiceWord[] {
    return (list ?? []).filter((w) => /[\p{L}\p{N}]/u.test(w.w))
}

function boardOf(b: VoiceBoard): Pick<RecordedVoiceNote, "board" | "target" | "doc" | "file" | "draft"> {
    return { board: b.name, target: b.target, doc: docOf(b), file: b.file, draft: b.draft }
}

/** Lets go of the first `count` finals: a note took them, or they said nothing. */
function keepFrom(count: number): void {
    finals = finals.slice(count)
    words = finals.flatMap((f) => f.words)
    markShots.clear()
    rejoin()
}

/** The holds whose words have all come go, each as a note; what was said
 *  between them is let go of here (the recording has it). `atOnce`: the
 *  recording ends, so what came is all there is. */
function settleHolds(atOnce = false): void {
    answers.look(holds, now())
    while (talk && holds.length > 0) {
        const h = holds[0]
        if (atOnce && h.to === Infinity) h.to = now()
        // One that hangs is the tick's (startAgain): here the engine may be in its last call.
        if (!atOnce && (capture?.pressing() || answers.words(h, now()) !== "here" || (!h.cancelled && h.window?.busy()))) break
        // Told or not, it is over: the notes after it do not wait for it.
        tried("a note", () => tellHold(h), undefined)
        letGo(h, "")
        holds = holds.slice(1)
    }
    if (!talk) return
    const next = holds[0]?.from ?? now() - JUST_SAID
    let count = 0
    while (count < finals.length && !finals[count].words.some((w) => w.t1 > next - BEFORE)) count++
    if (count > 0) keepFrom(count)
    if (holds.length > 0 || boardsLeft.length === 0) return
    boardSince = boardsLeft[boardsLeft.length - 1].until
    boardsLeft = []
}

/** An act and a stroke still under way end here. */
function settlePointing(): void {
    tried("ending the acts", () => { capture?.settle(true); capture?.follow() }, undefined)
    tried("ending the strokes", () => recorder?.soFar(true), undefined)
}

/** The acts so far, those of hold `h` alone. */
function actsNow(h?: Hold): VoiceAct[] {
    return tried("the acts", () => {
        const acts = capture?.snapshot() ?? []
        return h ? actsFor(h, acts) : acts
    }, [])
}

/** What a hold had becomes a note, or is dropped when Esc ended it. `hung`: the
 *  engine never gave all its words, and strokes alone are not what was meant. */
function tellHold(h: Hold, hung = false): void {
    if (!talk || !capture || !recorder) return
    settlePointing()
    h.window?.stop()
    finals = partAtHold(finals, h)
    const first = finals.findIndex((f) => wordIn(h, f.words[0]))
    if (first < 0) finals = finals.filter((f) => f.words[0].t0 >= h.to)
    else if (first > 0) finals = finals.slice(first)
    words = finals.flatMap((f) => f.words)
    let count = 0
    while (count < finals.length && wordIn(h, finals[count].words[0])) count++
    const mine = finals.slice(0, count)
    const spoken = mine.flatMap((f) => f.words)
    const acts = actsNow(h)
    const strokes = acts.filter((a) => isLaserAct(a.kind))
    const said = !onlyFillers(mine)
    console.log(holdLine(h.to - h.from, usingMic, h.loudest, spoken.length))
    // Words are a sound, however soft.
    if (spoken.length > 0) set({ silent: "", lost: "", micHeard: micInUse(state.mics, state.mic) ?? state.micHeard })
    if (h.cancelled || (!said && (hung || strokes.length === 0))) {
        keepFrom(count)
        if (!h.cancelled && !hung) heardNothing(h)
        letGo(h, h.cancelled ? "Cancelled." : hung ? "The words didn't come. Say it again." : state.error || state.silent || "Didn't hear anything.")
        return
    }
    let marks = tried("a note's marks", () => (said ? marksOf(spoken, acts, Infinity) : strokeMarks(strokes)), [])
    for (const m of marks) shootMark(m)
    const marked = tried("a note's text", () => (said ? markedText(mine, marks) : strokesText(marks)), null)
    // Its plain words: no token in them, so no mark either.
    if (marked === null) marks = []
    const text = marked ?? mine.map((f) => f.text.trim()).join(" ")
    const did = marks.map((m) => m.act).filter((a): a is VoiceAct => !!a && a.kind !== "hover")
    const end = Math.max(...spoken.map((w) => w.t1), ...strokes.map((a) => a.tEnd))
    paramsAtStart = h.params
    // The board it was said on, when the person has gone on to another since.
    const was = boardsLeft.find((b) => h.to <= b.until)
    keepPiece({
        count, spoken, marks, text, shown: said ? text : strokesDone(marks),
        from: Math.max(0, Math.floor(Math.min(h.from, ...spoken.map((w) => w.t0), ...did.map((a) => a.t), ...strokes.map((a) => a.t)))),
        to: Math.max(h.to, end), end,
        follows: talk.last > 0 && h.from - talk.lastEnd < GOES_ON, hold: h,
    }, was)
}

/** A hold with no words: said for a moment, as "Cancelled" is. */
function heardNothing(h: Hold): void {
    if (nothingTimer) clearTimeout(nothingTimer)
    nothingTimer = setTimeout(() => {
        nothingTimer = null
        set({ nothing: false })
    }, NOTHING_SHOWN)
    set({ nothing: true, silent: h.to - h.from < SILENCE_TOLD ? "" : micSilence(state.mics, state.mic, h.loudest) })
}

/** The strokes no note took, into the recording once no key can take them. */
function tellStrokes(atOnce = false): void {
    if (!capture || !recorder || !capture.snapshot().some((a) => isLaserAct(a.kind) && a.t > strokesTold)) return
    const theirs = []
    for (const s of recorder.soFar().laser) {
        if (s.t <= strokesTold) continue
        const span = shown(s)
        if (!atOnce && ((span.shownTo ?? s.tEnd + SHOWN) + JUST_SAID > now() || holds.some((h) => onBoardIn(h, span)))) break
        if (!allHolds.some((h) => !h.cancelled && onBoardIn(h, span))) theirs.push(s)
        strokesTold = s.tEnd
    }
    strokesShown(theirs)
}

/** The talk key is held, and what is said goes to the agent in this Terminal session. */
export function voiceHeldTo(session: string): boolean {
    return state.held === "talking" && session !== "" && state.terminal === session
}

/** Voice Notes hears the talk key now. */
export function canHold(): boolean {
    return host !== null && voiceNotesOn() && replayWindow() === null && voiceUnavailable() === ""
}

/** Apple's speech model is not on this Mac yet. A hold under way was not heard:
 *  it begins when the model is here, if the key is still down. */
function modelComing(offline: boolean): void {
    if (state.getting) {
        set({ offline })
        return
    }
    const last = holds[holds.length - 1]
    // One over a window began with a press, not with a key that is still down: the person presses again.
    holdNext = last?.to === Infinity && !last.cancelled && !last.window
    if (last?.to === Infinity) voiceMoment("key", now(), { down: false })
    dropHolds(offline ? "The speech model could not be got: no network." : "Getting the speech model. Try again in a moment.")
    allHolds = []
    if (micTimer) clearTimeout(micTimer)
    micTimer = null
    if (micWanted) magerie.voice.listen(false)
    micWanted = false
    set({ getting: true, offline, nothing: false, held: holdNext ? "waiting" : "" })
}

function modelHere(): void {
    const held = holdNext
    holdNext = false
    set({ getting: false, offline: false, held: "" })
    if (held) beginHold(holdMayBegin())
}

/** The talk key goes down, perhaps to be held: the moment on the sound's
 *  clock, ms, for beginHold; -1 while the mic is off. The engine hears what
 *  comes from here on afresh, apart from what was said before. */
export function holdMayBegin(): number {
    if (state.phase !== "listening" || state.getting) return -1
    const at = now()
    // The mic closed: nothing is being said that could end here.
    if (state.hears) magerie.voice.cut(at, true)
    openMic()
    return at
}

/** The mic opens as the key goes down: a word said while a tap is told from a
 *  hold would be lost. */
function openMic(): void {
    if (micTimer) clearTimeout(micTimer)
    micTimer = null
    if (micWanted) return
    micWanted = true
    magerie.voice.listen(true)
}

/** The key is up: the mic closes once the last hold is MIC_STAYS ago, at once
 *  after a tap with no hold before it. */
export function micMayClose(): void {
    if (!micWanted || state.phase !== "listening" || holds[holds.length - 1]?.to === Infinity) return
    if (micTimer) clearTimeout(micTimer)
    micTimer = setTimeout(() => {
        micTimer = null
        micWanted = false
        magerie.voice.listen(false)
    }, Math.max(0, lastHeld + MIC_STAYS - Date.now()))
}

/** The engine cut the sound at `t`, for the key's down or up at `at`. */
function cutAt(at: number, t: number): void {
    const is = (x: number) => Math.abs(x - at) < 0.5
    const down = allHolds.find((h) => is(h.from))
    const up = allHolds.find((h) => is(h.to))
    if (down) down.cutFrom = t
    else if (up) up.cutTo = t
    else cutsEarly = [...cutsEarly.slice(-9), { at, t }]
    if (down || up) wordsSorted(whoFor)
}

/** The talk key is held, since `at` (holdMayBegin). With nothing on
 *  the screen the small line opens and records. false: it cannot be heard.
 *  `over`: a talk over another app's window (window.ts), its take made once
 *  the hold is sure to begin, for this board (its `magerie --target` id): it
 *  never waits for a recording to end or for the speech model. */
export function beginHold(at: number, over?: (target: string) => WindowTake): boolean {
    if (!canHold() || !host) return false
    if (over && (state.phase === "stopping" || state.getting)) return false
    if (state.phase === "stopping") {
        holdNext = true
        return true
    }
    if (state.getting) {
        holdNext = true
        set({ held: "waiting" })
        return true
    }
    let from = at < 0 ? now() : at
    if (state.phase !== "listening") {
        // Nothing on the screen: the small line opens, and stays until it is closed.
        // The first time the panel, which says that the board is recorded.
        if (state.phase === "off") {
            openVoicePanel()
            set({ folded: !state.firstTime })
        }
        if (!startVoiceNote({ listening: true })) return false
        from = 0
    }
    if (cancelledTimer) clearTimeout(cancelledTimer)
    if (nothingTimer) clearTimeout(nothingTimer)
    cancelledTimer = nothingTimer = null
    tried("following the edits", () => capture?.follow(), undefined)
    if (holds.length === 0) changedElsewhere = []
    // One hold at a time: the last ends here when nothing said so.
    const left = holds[holds.length - 1]
    if (left?.to === Infinity) {
        left.to = Math.max(left.from, from)
        left.window?.stop()
    }
    const h: Hold = { from, to: Infinity, cancelled: false, loudest: 0, params: tried("the params", () => host!.getParams(), {}), cutFrom: cutsEarly.find((c) => Math.abs(c.at - from) < 0.5)?.t }
    allHolds.push(h)
    if (over) {
        const target = host.getBoard().target
        h.overWindow = true
        h.window = tried("a talk over a window", () => over(target), undefined)
    }
    holds.push(h)
    liveSkip = liveFrom >= from - BEFORE ? 0 : countWords(state.live)
    liveMost = Infinity
    voiceMoment("key", from, { down: true })
    wordsSorted(whoFor)
    set({ held: "talking", nothing: false, lost: "" })
    rejoin()
    return true
}

/** A hold is open, or begins when the last recording has ended. */
export function holdIsOpen(): boolean {
    return holdNext || holds[holds.length - 1]?.to === Infinity
}

/** The key is up: what was said goes as soon as its words are here. */
export function endHold(): void {
    holdNext = false
    const h = holds[holds.length - 1]
    if (!h || h.to !== Infinity || state.phase !== "listening") {
        if (state.held === "talking" || state.held === "waiting") set({ held: "" })
        return
    }
    h.to = now()
    h.window?.stop()
    liveMost = Math.max(0, countWords(state.live) - liveSkip) + LIVE_LAG
    voiceMoment("key", h.to, { down: false })
    wordsSorted(whoFor)
    if (state.held === "talking") set({ held: "" })
    lastHeld = Date.now()
    micMayClose()
    magerie.voice.cut(h.to, false)
    settleHolds()
}

/** Esc while the key is held: nothing of this hold goes to the agent, also
 *  what is said until the key is up. */
export function cancelHold(): void {
    holdNext = false
    if (state.held === "waiting") set({ held: "" })
    const h = holds[holds.length - 1]
    if (!h || h.to !== Infinity || h.cancelled) return
    h.cancelled = true
    voiceMoment("cancel", now())
    wordsSorted(whoFor)
    if (cancelledTimer) clearTimeout(cancelledTimer)
    cancelledTimer = setTimeout(() => {
        cancelledTimer = null
        if (state.held !== "cancelled") return
        set({ held: "" })
    }, CANCELLED_SHOWN)
    set({ held: "cancelled", text: "", heldLive: "", marks: [] })
}

/** Alt keeps the laser's strokes on the screen, or lets them go (LaserPointerOverlay). */
export function voiceStrokesHeld(on: boolean): void {
    const last = strokesHeld[strokesHeld.length - 1]
    if (on && last?.to !== Infinity) strokesHeld.push({ from: now(), to: Infinity })
    else if (!on && last?.to === Infinity) last.to = now()
}

interface PieceParts {
    /** The finals it takes, their words, their marks. */
    count: number
    spoken: VoiceWord[]
    marks: VoiceMark[]
    /** The note's text, and the panel's. */
    text: string
    shown: string
    /** What it holds of the talk's clock, and where its words or strokes end. */
    from: number
    to: number
    end: number
    /** It goes on from the piece before it. */
    follows: boolean
    /** The hold it is of: a stroke drawn for the viewers is not in it. */
    hold: Hold
}

/** One piece saved as a note, let go of here, and handed to the agent picked. */
function keepPiece(p: PieceParts, was?: LeftBoard): void {
    if (!talk || !host || !capture || !recorder) return
    const { from, to } = p
    const h = p.hold
    const none: TrackRecording = { nodes: {}, cursor: [], laser: [], media: [] }
    const track = tried("a note's track", () => {
        if (h.window) return pieceTrack(h.window.track(), from, to)
        const all = recorder!.soFar()
        return pieceTrack({ ...all, laser: all.laser.filter((s) => strokeOf(h, shown(s))) }, from, to)
    }, none)
    const acts = actsNow(h)
    const params = was ? paramsAtStart : tried("the params", () => host!.getParams(), paramsAtStart)
    const told = talk.told
    // A change on the board meanwhile is told also when the talk was over a window.
    const onBoard = h.window ? actsNow() : acts
    const mineActs = pieceActs(acts, from, to)
    const b = was?.board ?? host.getBoard()
    const made: RecordedVoiceNote = {
        ...boardOf(b), recordedAt: new Date().toISOString(), durationMs: to - from, text: p.text,
        words: pieceWords(p.spoken, from), marks: pieceMarks(p.marks, from),
        changes: [...(was?.changes ?? changedElsewhere), ...tried("a note's changes", () => changeLines(pieceActs(onBoard.filter((a) => a.t > told), from, to), paramsAtStart, params, was?.graph ?? host!.getGraph()), [])], acts: mineActs,
        recording: track, markShots: pieceShots(markShots, from),
        talk: p.follows ? { after: talk.last } : {},
        ...(h.window ? { window: h.window.recorded(from) } : {}),
    }
    const n = saveVoiceNote(made)
    tried("a note's row in the recording", () => noteMade(n, from, made), undefined)
    if (!was) {
        paramsAtStart = paramsNow = params
        changedElsewhere = []
    }
    talk = { told: to, last: n, lastEnd: p.end }
    capture.forget(p.end - LOOK_BACK)
    recorder.forget(p.end - LOOK_BACK)
    keepFrom(p.count)
    forgetSaid()
    handOn(n, p.shown.replace(/\[\d+\]/g, ""), flowSpans(p.shown, p.marks))
    letGo(h, n)
}

/** A piece to the agent picked: now when it listens, else into its box. */
function handOn(n: number, text: string, spans: VoiceFlowSpan[]): void {
    deliverVoiceNote(n)
    keepUntilRead(n)
    const poke = pokeOf(n)
    const a = state.agents.find((x) => x.id === state.agent)
    if (a) {
        pickedKey = a.key
        pickedName = a.name
    }
    voiceDid("sent", { note: n, to: pickedName })
    if (!a || sendVoicePoke(a.id, poke) === "gone") queueVoicePoke(pickedKey, poke)
    const piece = { n, text, spans, to: pickedName, state: pieceState(n) }
    set({ pieces: [...state.pieces, piece].slice(-PIECES), ...listedPatch(), waiting: voicePokesWaiting(pickedKey) })
}

let saidKept = ""

/** A note holds them: off the disk, and the same words again are new ones. */
function forgetSaid(): void {
    saidKept = ""
    dropSaying()
}

/** The words and strokes not in a note yet, on disk at each tick that has new ones. */
function keepSaid(waiting: readonly VoiceAct[]): void {
    if (!host || !talk) return
    const said = [state.text, state.heldLive].filter(Boolean).join(" ")
    const marks = marksInText()
    const drawn = strokeMarks(waiting.filter((a) => !marks.some((m) => m.act?.t === a.t)), Math.max(0, ...marks.map((m) => m.n)) + 1)
    const text = said || (drawn.length > 0 ? strokesText(drawn) : "")
    const body = text ? noteSections(text, [...marks, ...drawn], []).join("\n\n") : ""
    if (body === saidKept) return
    saidKept = body
    if (body === "") return
    keepSaying(boardsLeft[0]?.board ?? host.getBoard(), text.replace(/\[\d+\]/g, ""), body)
}

/** Every REJOIN_MS while the mic is on. */
function tick(): void {
    tried("following the edits", () => capture?.follow(), undefined)
    rejoin()
    if (!talk) return
    settleHolds()
    if (state.phase === "listening" && holds[0] && !capture?.pressing() && answers.words(holds[0], now()) === "hung") {
        startAgain()
        return
    }
    tried("the viewers' strokes", () => tellStrokes(), undefined)
    const mine = holds.filter((h) => !h.cancelled)
    const waiting = strokesSince(capture?.snapshot() ?? [], talk.told).filter((a) => mine.some((h) => onBoardIn(h, shown(a))))
        .concat(mine.flatMap((h) => h.window?.acts() ?? []))
    keepSaid(waiting)
    if (words.length === 0 && waiting.length === 0 && holds.length === 0) {
        capture?.forget(now() - IDLE_KEPT)
        recorder?.forget(now() - IDLE_KEPT)
        if (savingTalk && state.held === "") turnTalkFile()
    }
}

/** The transcriber hangs: what came of the holds that are over goes, and a new
 *  talk takes its place in the same recording, with the same agent and mic. The
 *  key still down begins its hold in it. A second one in a row ends the talk. */
function startAgain(): void {
    const last = holds[holds.length - 1]
    const down = last?.to === Infinity
    // A talk over a window began with a press: the person starts it again themselves.
    const held = down && !last.cancelled && !last.window
    const cut = down && !last.cancelled && last.window !== undefined
    const over = holds.filter((h) => h.to !== Infinity)
    const mine = cut || over.some((h) => !h.cancelled)
    const newest = () => state.pieces[state.pieces.length - 1]?.n
    const before = newest()
    settlePointing()
    for (const h of over) tried("a note", () => tellHold(h, true), undefined)
    dropHolds("The words didn't come. Say it again.")
    if (down) voiceMoment("key", now(), { down: false })
    tried("the viewers' strokes", () => tellStrokes(true), undefined)
    const lost = !mine ? "" : newest() !== before ? "The last words didn't come. Say them again." : "The words didn't come. Say it again."
    magerie.voice.cancel()
    if (startedAgain) {
        console.log("[voice] the transcriber hangs again: the talk ends")
        set({ error: "Voice Notes can't hear words right now." })
        finishRecording()
        endSaving()
        return
    }
    console.log("[voice] the transcriber hangs: a new talk takes its place")
    const listening = micWanted
    stopCapture()
    forgetSaid()
    set({ text: "", live: "", heldLive: "", marks: [], held: held ? state.held : "" })
    if (!openTalk({ ...asked, listening })) {
        set({ phase: "ready", held: "", error: "The mic could not start. Is another app using it?" })
        endSaving()
        return
    }
    startedAgain = true
    if (held) beginHold(now())
    else {
        // They are about to say it again: the mic stays open as after a hold.
        lastHeld = Date.now()
        micMayClose()
    }
    set({ lost })
}

/** The recording ends here: the last holds go. */
function endTalk(): void {
    if (!talk) return
    settlePointing()
    settleHolds(true)
    tried("the viewers' strokes", () => tellStrokes(true), undefined)
}

function stopCapture(): void {
    if (rejoinTimer) clearInterval(rejoinTimer)
    rejoinTimer = null
    tried("ending the acts", () => capture?.dispose(), undefined)
    capture = null
    tried("ending the track", () => recorder?.dispose(), undefined)
    recorder = null
    talk = null
    dropHolds()
    if (micTimer) clearTimeout(micTimer)
    micTimer = null
    micWanted = false
    if (state.hears) set({ hears: false })
    micOff()
}

/** Opens the panel; startVoiceNote records. The connect skill is written now if
 *  an agent here has none. */
export function openVoicePanel(): void {
    if (state.phase !== "off" || !voiceNotesOn()) return
    const skillError = keepVoiceSkill(true).error
    micsTimer ??= setInterval(lookAtMics, MICS_ASKED_MS)
    set({
        phase: "ready", unavailable: voiceUnavailable(), error: "", pieces: [], ...listedPatch(), ...leftPatch(),
        mics: magerie.voice?.mics() ?? [], mic: loadSettings().voiceMic ?? null, silent: "",
        held: "", nothing: false, waiting: voicePokesWaiting(pickedKey), folded: false, firstTime: !loadSettings().voiceNotesTold,
        skill: voiceSkillStatus(), skillError, listenCopied: false,
    })
}

/** The mic button: the panel opens and records from there on. */
export function openVoiceNotes(): void {
    if (state.phase !== "off" || !voiceNotesOn()) return
    openVoicePanel()
    startVoiceNote()
}

/** The panel is closing: it goes once the last words have. */
let closing = false

/** The panel's X: the recording ends and is kept, and what was said to the
 *  agent goes. */
export function endVoiceNotes(): void {
    firstWordsRead()
    if (state.phase === "stopping") {
        closing = true
        return
    }
    if (state.phase !== "listening") {
        closeVoicePanel()
        return
    }
    if (holds[holds.length - 1]?.to === Infinity) endHold()
    closing = true
    stopVoiceNote()
}

/** The Settings switch; null until the app says. */
let switchedOn: boolean | null = null

/** Tests: as at the app's start. */
export function _forgetVoiceSwitchForTests(): void {
    switchedOn = null
}

/** Voice Notes is not switched off in Settings. */
export function voiceNotesOn(): boolean {
    return switchedOn !== false
}

/** The app says how the switch stands, at its start and at each change. At the
 *  start only a copy of the skill already there is brought up to date: a
 *  person who never opens Voice Notes gets none. Switched on, it is written;
 *  switched off, it goes. A start with it off removes nothing, since another
 *  Magerie may have it on. */
export function setVoiceNotesOn(on: boolean): void {
    if (switchedOn === on) return
    const started = switchedOn === null
    switchedOn = on
    if (on) {
        set({ skillError: keepVoiceSkill(!started).error })
        return
    }
    closeVoicePanel()
    set({ skillError: started ? "" : removeVoiceSkill().error })
}

/** With neither agent here: the shell line that listens, to paste anywhere. */
export function copyListenLine(): boolean {
    const ok = magerie.copyToClipboard(VOICE_LISTEN_LINE)
    if (ok) set({ listenCopied: true })
    return ok
}

/** Closes the panel at once: what was held goes as far as its words have come. */
export function closeVoicePanel(): void {
    // A talk ended by its board closing: the words that came go first.
    endTalk()
    noLastWords()
    if (state.phase === "listening" || state.phase === "stopping") magerie.voice?.cancel()
    stopCapture()
    endSaving()
    forgetSaid()
    if (cancelledTimer) clearTimeout(cancelledTimer)
    if (nothingTimer) clearTimeout(nothingTimer)
    cancelledTimer = nothingTimer = null
    if (micsTimer) clearInterval(micsTimer)
    micsTimer = null
    closing = holdNext = false
    setLevel(0)
    set({ phase: "off", text: "", live: "", marks: [], error: "", unavailable: "", held: "", heldLive: "", getting: false, offline: false, nothing: false, lost: "" })
}

/** A new recording. `wavPath` (tests) reads a file at real-time pace in place
 *  of the mic, `scriptPath` (a dev build) the test voice, which needs no
 *  engine of the machine's (src/core/voice/README.md). `listening`: the mic
 *  opens now, the talk key being held; else it opens with the key. */
export function startVoiceNote(options: { wavPath?: string; scriptPath?: string; realtime?: boolean; names?: string[]; listening?: boolean } = {}): boolean {
    const why = options.scriptPath && magerie.voice && magerie.isDevBuild ? "" : voiceUnavailable()
    if (why) {
        if (recordingNow()) return false
        set({ phase: "ready", unavailable: why, ...agentsPatch() })
        return false
    }
    if (!host || !voiceNotesOn() || state.phase === "listening" || state.phase === "stopping") return false
    if (state.phase === "off") openVoicePanel()
    // The clock runs though this window records nothing: another one does.
    const elsewhere = now() >= 0
    answers = createAnswerWatch()
    startedAgain = false
    asked = { ...options, names: options.names ?? voiceNames() }
    set(listedPatch())
    if (!openTalk(asked)) {
        set({ phase: "ready", error: elsewhere ? "Voice Notes is on in another window. Close it there first." : "The mic could not start. Is another app using it?", ...agentsPatch() })
        return false
    }
    markSpeechUsed()
    set({
        phase: "listening", text: "", live: "", marks: [], error: "", lost: "", unavailable: "", waiting: voicePokesWaiting(pickedKey),
    })
    beginSaving()
    return true
}

/** The engine starts, and with it the acts, the track and the words of a talk. False: it could not. */
function openTalk(options: NonNullable<TalkOptions>): boolean {
    if (!host) return false
    answers.restart()
    finals = []
    words = []
    paramsAtStart = paramsNow = tried("the params", () => host!.getParams(), {})
    changedElsewhere = []
    boardsLeft = []
    boardSince = 0
    holds = []
    allHolds = []
    cutsEarly = []
    strokesHeld = []
    strokesTold = -1
    liveSkip = 0
    micWanted = options.listening ?? false
    usingMic = ""
    lastHeld = 0
    const ok = magerie.voice.start({ wavPath: options.wavPath, scriptPath: options.scriptPath, realtime: options.realtime, names: options.names, listening: micWanted, modelDir: speechModelDir(), mic: state.mic?.id ?? "" }, onResult)
    if (!ok) return false
    talk = { told: -1, last: 0, lastEnd: 0 }
    capture = createActCapture(host, now, {
        edit: () => { if (host) paramsNow = host.getParams() },
        leave: (left, from, t) => {
            changedElsewhere.push(...changeLines([], holds[0]?.params ?? paramsAtStart, paramsNow, left))
            if (host && docOf(from) !== docOf(host.getBoard())) {
                boardsLeft.push({ board: from, until: t, graph: left, changes: changedElsewhere })
                changedElsewhere = []
            }
            startParams()
        },
        settle: startParams,
    })
    recorder = createTrackRecorder(host, now)
    markShots.clear()
    rejoinTimer = setInterval(tick, REJOIN_MS)
    micOn(now, () => ({ agent: state.agents.find((a) => a.id === state.agent)?.name ?? pickedName }))
    return true
}

/** Other nodes are shown: what changes is told from how they are now, for the holds not gone yet too. */
function startParams(): void {
    if (!host) return
    paramsAtStart = paramsNow = host.getParams()
    for (const h of holds) h.params = paramsNow
}

/** The audio ends, the last words come final, then the last holds go. */
export function stopVoiceNote(): void {
    if (state.phase !== "listening") return
    voiceDid("stop")
    holds[holds.length - 1]?.window?.stop()
    set({ phase: "stopping" })
    awaitLastWords()
    magerie.voice.stop()
}

let lastWordsTimer: ReturnType<typeof setTimeout> | null = null

function noLastWords(): void {
    if (lastWordsTimer) clearTimeout(lastWordsTimer)
    lastWordsTimer = null
}

/** From the stop on, and from each result after it. */
function awaitLastWords(): void {
    noLastWords()
    lastWordsTimer = setTimeout(() => {
        lastWordsTimer = null
        if (state.phase !== "stopping") return
        magerie.voice.cancel()
        set({ error: state.error || "The last words did not come." })
        finishRecording()
        endSaving()
    }, LAST_WORDS_MS)
}

/** The take this talk started runs: whatever Voice Notes records, the board
 *  and what is said, is kept in a file of its own (record/). */
let savingTalk = false
let recordError: string | null = null

function beginSaving(): void {
    const how = saveTalk()
    savingTalk = how.started
    recordError = getRecordState().error
    if (how.error) set({ error: `This talk is not being saved. ${how.error}` })
}

// The disk refused it, or the file could not go to its folder.
subscribeRecordState(() => {
    const { error } = getRecordState()
    if (error === recordError) return
    recordError = error
    if (error && savingTalk) set({ error: `This talk's recording: ${error}` })
})

function endSaving(): void {
    if (savingTalk) talkSaved()
    savingTalk = false
}

/** The panel's first words were read: OK, or the panel minimized or closed over them. */
export function firstWordsRead(): void {
    if (!state.firstTime) return
    set({ firstTime: false })
    saveSettingsKeys({ voiceNotesTold: true })
}

/** The panel minimized to its small line, or open again. */
export function foldVoicePanel(folded: boolean): void {
    if (folded) firstWordsRead()
    set({ folded: folded && state.phase !== "off" })
}

function finishRecording(): void {
    if (state.phase !== "listening" && state.phase !== "stopping") return
    noLastWords()
    endTalk()
    stopCapture()
    forgetSaid()
    finals = []
    words = []
    markShots.clear()
    setLevel(0)
    set({ phase: "ready", live: "", heldLive: "", held: "", getting: false, offline: false, text: "", marks: [], lost: "", skill: voiceSkillStatus() })
    if (closing) {
        closing = holdNext = false
        closeVoicePanel()
        return
    }
    // Its own turn: the engine is still in its last call here.
    if (holdNext) {
        setTimeout(() => {
            if (!holdNext) return
            holdNext = false
            beginHold(-1)
        }, 0)
    }
}

/** The marks the text holds, in order. */
function marksInText(): VoiceMark[] {
    const present = new Set(tokensIn(state.text))
    return state.marks.filter((m) => present.has(m.n))
}

/** The agent picked in the panel's list. */
export function pickVoiceAgent(id: string): void {
    const a = state.agents.find((x) => x.id === id)
    if (!a) return
    const before = pickedKey
    pickedKey = a.key
    pickedName = a.name
    // What waits for an agent that left goes to this one; what waits for one
    // still at work stays its own.
    if (before !== a.key && !voiceAgentWorking(before)) moveVoicePokes(before, a.key)
    set({ ...agentsPatch(), agent: state.agents.some((x) => x.id === id) ? id : state.agent })
}

function pokeOf(n: number): VoicePoke {
    const b = host?.getBoard()
    return { note: n, at: Date.now(), board: voiceNoteBoard(n) || (b?.name ?? ""), target: b?.target ?? "" }
}

/** The board's root capture handlers (NodeGraph) feed the acts. */
export function voicePointerDown(e: { x: number; y: number; containerX: number; containerY: number; button: number }): void {
    capture?.pointerDown(e)
    recorder?.pointerDown(e)
}
export function voicePointerMove(e: { x: number; y: number; containerX: number; containerY: number; buttons: number }): void {
    capture?.pointerMove(e)
    recorder?.pointerMove(e)
}
/** The button is let go: a stroke ends here, not at the pointer's next move. */
export function voicePointerUp(e: { x: number; y: number; containerX: number; containerY: number }): void {
    voicePointerMove({ x: e.x, y: e.y, containerX: e.containerX, containerY: e.containerY, buttons: 0 })
}
