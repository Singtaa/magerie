// A talk's part of a running take (record/, docs/design/record-mode.md): what
// was heard and which note took it, the laser and the players, the mic's
// loudness, and when an agent took a note and listened again. Each is a `voice`
// row as it happens, its times ms on the take's own clock. Costs a check when
// no take runs. The rows' shape: README.md, "In a take".

import { getRecordState, noteTimeline, noteVoice, subscribeRecordState, takeNowMs } from "../record"
import type { RecordedVoiceNote, VoiceFinal, VoiceTrackStroke, VoiceWho, VoiceWord } from "./types"

/** Loudness values in one row: about a second's. */
const LEVELS = 10

/** The mic's clock, ms: its zero on the take's clock is `zero`. */
let micNow: () => number = () => -1
let zero = 0
let levels: [number, number][] = []
/** The finals written, and whom their words were for, as written: written again when that changes. */
let said: { f: VoiceFinal; to: string }[] = []
/** Finals kept for that: more than one hold's. */
const SAID = 200
let off: (() => void) | null = null

const round = (v: number) => Math.round(v * 10) / 10
/** A time on the mic's clock, on the take's. */
const at = (t: number) => round(zero + t)

function findZero(): void {
    const take = takeNowMs(), mic = micNow()
    if (take >= 0 && mic >= 0) zero = take - mic
}

/** The mic is on, until `micOff`. `state`: how the talk stands, for a take
 *  that starts later. */
export function micOn(now: () => number, state: () => { agent: string }): void {
    micOff()
    micNow = now
    levels = []
    said = []
    const say = () => {
        findZero()
        noteVoice("on", { zero: round(zero), ...state() })
    }
    let recording = getRecordState().recording
    off = subscribeRecordState(() => {
        const is = getRecordState().recording
        if (is && !recording) {
            levels = []
            say()
        }
        recording = is
    })
    say()
}

export function micOff(): void {
    if (!off) return
    off()
    off = null
    sendLevels()
    noteVoice("off", {})
}

/** The loudest 10 ms of the 100 ms of sound before `t`, as the engine says it. */
export function micLevel(t: number, rms: number): void {
    if (takeNowMs() < 0) return
    findZero()
    levels.push([at(t), Math.round(rms * 1e5) / 1e5])
    if (levels.length >= LEVELS) sendLevels()
}

function sendLevels(): void {
    if (levels.length) noteVoice("level", { v: levels })
    levels = []
}

/** Words as they came, or came again with a name put right (the same `seq`).
 *  `who`: whom each is for. */
export function wordsHeard(f: VoiceFinal, who: (w: VoiceWord) => VoiceWho): void {
    if (takeNowMs() < 0) return
    const to = f.words.map(who)
    said = [...said.filter((x) => x.f.seq === undefined || x.f.seq !== f.seq), { f, to: to.join() }].slice(-SAID)
    noteVoice("heard", { seq: f.seq ?? null, text: f.text.trim(), words: f.words.map((w, i) => ({ w: w.w, t0: at(w.t0), t1: at(w.t1), to: to[i] })) })
}

/** The talk key went down or up, or Esc: the finals whose words are for
 *  somebody else now are written again. */
export function wordsSorted(who: (w: VoiceWord) => VoiceWho): void {
    if (takeNowMs() < 0) return
    for (const x of said.filter((s) => s.f.words.map(who).join() !== s.to)) wordsHeard(x.f, who)
}

/** What the person did at `t`, ms on the mic's clock ("key", "cancel", "mic"): the
 *  row is written a little later than that. */
export function voiceMoment(what: string, t: number, data: Record<string, unknown> = {}): void {
    if (takeNowMs() < 0) return
    findZero()
    noteVoice(what, { ...data, at: at(t) })
}

function strokeRows(strokes: readonly VoiceTrackStroke[], on: (t: number) => number): object[] {
    return strokes.map((s) => ({
        id: s.id, kind: s.kind, t0: on(s.t), t1: on(s.tEnd), node: s.points.find((p) => p.node)?.node ?? null, points: s.points.map((p) => [on(p.t), p.x, p.y]),
        ...(s.place !== undefined ? { place: s.place } : {}), ...(s.detail !== undefined ? { detail: s.detail } : {}),
    }))
}

/** The strokes in no note: for whoever watches, or cancelled. */
export function strokesShown(strokes: readonly VoiceTrackStroke[]): void {
    if (strokes.length > 0 && takeNowMs() >= 0) noteVoice("laser", { strokes: strokeRows(strokes, at) })
}

/** Note `n` is made: `from` is its start on the mic's clock. */
export function noteMade(n: number, from: number, r: RecordedVoiceNote): void {
    if (takeNowMs() < 0) return
    const on = (t: number) => at(from + t)
    noteVoice("note", {
        note: n, board: r.board, start: at(from), end: on(r.durationMs), text: r.text,
        words: r.words.map((w) => ({ w: w.w, t0: on(w.t0), t1: on(w.t1) })),
        // A stroke over another app's window is on no board: a replay has nothing to draw it on.
        laser: strokeRows(r.recording.laser.filter((s) => !s.window), on),
        media: r.recording.media.map((m) => ({ ...m, t: on(m.t) })),
        marks: r.marks.map((m) => ({ n: m.n, word: m.word, t: on(m.t), act: m.act?.kind ?? null, node: m.names?.id ?? null, label: m.names?.label ?? null })),
        nodes: r.recording.nodes, changes: r.changes,
    })
    noteTimeline("voice", `voice note ${n}: ${r.text.replace(/\[\d+\]/g, "").trim()}`)
}

/** Whatever else a talk or an agent does: "stop", "sent", "taken", "read", "listen", "leave". */
export function voiceDid(what: string, data: Record<string, unknown> = {}): void {
    noteVoice(what, data)
}
