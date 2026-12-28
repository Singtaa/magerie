// One piece of a talk out of the running record (docs/design/voice-notes.md
// section 10.2h): the track, the acts and the marks from one moment to
// another, on a clock that starts at the piece, so a piece reads as any note.
// Pure.

import { placedAt } from "./track"
import type { TrackRecording, VoiceAct, VoiceMark, VoiceMediaEvent, VoiceShot, VoiceTrackNode, VoiceWord } from "./types"

const shift = (t: number, by: number) => Math.max(0, t - by)

/** The track from `from` to `to`, on the piece's clock: the pointer and each
 *  player as they stood at `from`, then what they did. */
export function pieceTrack(r: TrackRecording, from: number, to: number): TrackRecording {
    const within = (t: number) => t >= from && t <= to
    const cursor = r.cursor.filter((p) => within(p.t)).map((p) => ({ ...p, t: p.t - from }))
    const held = r.cursor.filter((p) => p.t < from).length - 1
    if (held >= 0) cursor.unshift({ ...placedAt(r.cursor, held), t: 0 })
    const laser = r.laser.filter((s) => s.tEnd >= from && s.t <= to).map((s, i) => ({
        ...s, id: i + 1, t: shift(s.t, from), tEnd: shift(s.tEnd, from),
        points: s.points.map((p) => ({ ...p, t: shift(p.t, from) })),
        ...(s.shot ? { shot: { ...s.shot, t: shift(s.shot.t, from) } } : {}),
    }))
    const stood = new Map<string, VoiceMediaEvent>()
    for (const e of r.media) if (e.t < from) stood.set(e.node, e)
    const media: VoiceMediaEvent[] = [...stood.values()].filter((e) => e.kind !== "stop")
        .map((e) => ({ ...e, t: 0, kind: "start", time: e.time + (e.playing ? (from - e.t) / 1000 : 0) }))
    media.push(...r.media.filter((e) => within(e.t)).map((e) => ({ ...e, t: e.t - from })))
    const nodes: Record<string, VoiceTrackNode> = {}
    const use = (id: string | undefined) => { if (id && r.nodes[id]) nodes[id] = r.nodes[id] }
    for (const p of [...cursor, ...laser.flatMap((s) => s.points)]) use(p.node)
    for (const e of media) {
        use(e.node)
        for (const c of r.nodes[e.node]?.clips ?? []) use(c.node)
    }
    return { nodes, cursor, laser, media }
}

const shiftAct = (a: VoiceAct, by: number): VoiceAct => ({ ...a, t: shift(a.t, by), tEnd: shift(a.tEnd, by) })

export function pieceActs(acts: readonly VoiceAct[], from: number, to: number): VoiceAct[] {
    return acts.filter((a) => a.tEnd >= from && a.t <= to).map((a) => shiftAct(a, from))
}

export function pieceWords(words: readonly VoiceWord[], from: number): VoiceWord[] {
    return words.map((w) => ({ ...w, t0: shift(w.t0, from), t1: shift(w.t1, from) }))
}

export function pieceMarks(marks: readonly VoiceMark[], from: number): VoiceMark[] {
    return marks.map((m) => ({ ...m, t: shift(m.t, from), act: m.act ? shiftAct(m.act, from) : null, provisional: false }))
}

export function pieceShots(shots: ReadonlyMap<number, VoiceShot>, from: number): Map<number, VoiceShot> {
    return new Map([...shots].filter(([t]) => t >= from).map(([t, s]) => [shift(t, from), { ...s, t: shift(s.t, from) }]))
}
