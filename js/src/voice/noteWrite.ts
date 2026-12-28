// A recording made into a note at Stop (docs/design/voice-notes.md section
// 10.2g): the pictures written as PNGs, the track as the file a script reads,
// and the note's text kept small: the words, Magerie's guess at each mark, the
// changes, a line per laser stroke with the words round it (strokes often
// come with no pointing word) and the pictures; reading it adds where the track is. No raw
// data in the text: an agent asks the track (`--at`, `--over`) or scripts it (`--track`).

import { isLaserAct } from "./capture"
import { tried } from "./guard"
import { footnote } from "./join"
import { voiceStrokeLine } from "./trackQuery"
import { keepVoiceNote } from "./notes"
import type { RecordedVoiceNote, TrackRecording, VoiceAct, VoiceMark, RecordedWindow, VoiceShot, VoiceTrack, VoiceTrackPicture, VoiceTrackWindow } from "./types"

/** Strokes the note gives inline; the track has them all. */
const STROKES = 60

/** The marks' heading in the note an agent reads: a guess, and what to do
 *  when it does not fit. The panel, for the person, says "Pointed at:". */
const GUESS = "Pointed at, Magerie's guess from the timing (when one does not fit the words, ask the track):"

/** The note's sections as the panel shows them and the note prints them: the
 *  words, Magerie's guess at each mark (with its picture), the changes.
 *  `more` adds to each mark's line; given, the marks are headed as a guess. */
export function noteSections(text: string, marks: readonly VoiceMark[], changes: readonly string[], more?: ReadonlyMap<number, string>): string[] {
    const out = [text]
    if (marks.length) {
        out.push([
            more ? GUESS : "Pointed at:",
            ...marks.map((m) => `[${m.n}] ${footnote(m)}${more?.get(m.n) ?? ""}`),
        ].join("\n"))
    }
    if (changes.length) out.push(["Changed while talking:", ...changes].join("\n"))
    return out
}

/** The laser stroke an act is, when it is one. */
function strokeOf(act: VoiceAct | null, laser: TrackRecording["laser"]): number | undefined {
    if (!act || !isLaserAct(act.kind)) return undefined
    return laser.find((s) => Math.abs(s.t - act.t) < 1)?.id
}

/** Writes a shot's PNG to `path`. False when there is none or the disk refuses. */
function writeShot(shot: VoiceShot, path: string): boolean {
    const png = shot.png()
    return !!png && magerie.fs.writeFileBuffer(path, png.slice().buffer as ArrayBuffer).ok
}

/** Writes the pictures and builds the text, the plain text and the track of note `n` in `dir`. */
function writeVoiceNote(n: number, dir: string, r: RecordedVoiceNote): { text: string; plain: string; track: VoiceTrack } {
    const fs = magerie.fs
    const pictures: VoiceTrackPicture[] = []
    const byStroke = new Map<number, string>()
    const zoomOf = new Map<number, string>()
    for (const s of r.recording.laser) {
        if (!s.shot) continue
        const path = fs.join(dir, `laser-${s.id}.png`)
        if (!writeShot(s.shot, path)) continue
        byStroke.set(s.id, path)
        const node = s.points.find((p) => p.node)?.node
        pictures.push({ path, t: s.shot.t, stroke: s.id, ...(node ? { node } : {}) })
        const big = s.shot.zoom?.()
        const zoom = fs.join(dir, `laser-${s.id}-zoom.png`)
        if (!big || !fs.writeFileBuffer(zoom, big.slice().buffer as ArrayBuffer).ok) continue
        zoomOf.set(s.id, zoom)
        pictures.push({ path: zoom, t: s.shot.t, stroke: s.id, zoom: true })
    }
    // What each mark line adds: the stroke it was (whose line has it all), or its picture.
    const byMark = new Map<number, string>()
    for (const m of r.marks) {
        const stroke = strokeOf(m.act, r.recording.laser)
        if (stroke !== undefined) {
            byMark.set(m.n, ` Stroke ${stroke}.`)
            continue
        }
        const shot = r.markShots.get(m.t)
        if (!shot) continue
        const path = fs.join(dir, `mark-${m.n}.png`)
        if (!writeShot(shot, path)) continue
        byMark.set(m.n, ` Picture: ${path}`)
        pictures.push({ path, t: shot.t, mark: m.n, ...(m.names ? { node: m.names.id } : {}) })
    }

    const over = r.window ? keepWindow(dir, r.window) : undefined
    const track: VoiceTrack = {
        version: 1, note: n, board: r.board, recordedAt: r.recordedAt, durationMs: Math.round(r.durationMs),
        words: r.words,
        nodes: r.recording.nodes,
        cursor: r.recording.cursor,
        laser: r.recording.laser.map(({ shot: _shot, ...s }) => ({
            ...s, ...(byStroke.has(s.id) ? { picture: byStroke.get(s.id) } : {}), ...(zoomOf.has(s.id) ? { zoom: zoomOf.get(s.id) } : {}),
        })),
        media: r.recording.media,
        acts: r.acts.filter((a) => a.kind !== "hover"),
        marks: r.marks.map((m) => {
            const stroke = strokeOf(m.act, r.recording.laser)
            return { n: m.n, word: m.word, t: m.t, act: m.act?.kind ?? null, node: m.names?.id ?? null, ...(stroke !== undefined ? { stroke } : {}) }
        }),
        pictures,
        ...(over ? { window: over } : {}),
    }

    const talk = !r.talk ? "" : r.talk.after ? ` Part of a talk: it goes on from note ${r.talk.after}.` : " Part of a talk: more may follow."
    // notes.ts knows a note over a window by this line.
    const place = over ? `over the window ${over.title ? `${over.app} "${over.title}"` : over.app} (${over.width}x${over.height} points), board "${r.board}"` : `board "${r.board}"`
    const header = `Voice note ${n}, ${place}, recorded ${r.recordedAt}, ${(r.durationMs / 1000).toFixed(1)} s.${talk}`
    const strokes = track.laser.length ? [[
        "Laser strokes, each with the words round it:",
        ...track.laser.slice(0, STROKES).map((s) => voiceStrokeLine(track, s)),
        ...(track.laser.length > STROKES ? [`${track.laser.length - STROKES} more strokes: in the track (--over, --track).`] : []),
    ].join("\n")] : []
    const window = over ? [windowLines(over)] : []
    const text = [header, ...noteSections(r.text, r.marks, r.changes, byMark), ...strokes, ...window].join("\n\n")
    const plain = [
        header,
        r.text.replace(/\[\d+\]/g, ""),
        ...(r.changes.length ? [["Changed while talking:", ...r.changes].join("\n")] : []),
        ...strokes,
        ...window,
    ].join("\n\n")
    return { text, plain, track }
}

/** The window's video and each app's events into the note's folder (the video
 *  now, or once it is written); what the track says of the window. */
function keepWindow(dir: string, w: RecordedWindow): VoiceTrackWindow {
    const fs = magerie.fs
    const video = w.video ? { path: fs.join(dir, "window.mp4"), ...w.video } : undefined
    if (video) w.keepVideo(video.path)
    const apps = (w.link?.apps ?? []).map(({ tmp, ...a }, i) => {
        const file = fs.join(dir, `app-${i + 1}.jsonl`)
        fs.rename(tmp, file)
        return { ...a, file }
    })
    return { ...w.info, ...(video ? { video } : {}), ...(apps.length ? { apps } : {}), ...(w.link?.answers.length ? { answers: w.link.answers } : {}) }
}

/** What an agent needs to read a note over a window: nothing else tells it
 *  (the connect skill does not, as few notes are). */
function windowLines(w: VoiceTrackWindow): string {
    return [
        "The person talked over another app's window, not the board: every place is on that window, x y 0 to 1 from its top left. Work on what the window shows (its project's files, say), and say first in a line what you took them to mean.",
        ...(w.video ? [] : ["No video of the window was written: the pictures above are what it showed."]),
        ...(w.apps ?? []).map((a) =>
            `${a.name}${a.origin ? ` (${a.origin})` : ""} sent ${a.events} event${a.events === 1 ? "" : "s"} while they talked${a.full ? " (more than a note keeps: the rest were dropped)" : ""}: ${a.file}, one JSON a line, t on this note's clock (ms).`),
        ...(w.answers?.some((a) => a.why === "ring" && a.hits?.length)
            ? ["What a stroke went round is ranked by the share of the loop each thing covers. A word that names a kind (\"this leaf\") means the hit of that kind, whatever its share; with none, the largest that is whole. Say which you took, and ask when two are close."] : []),
    ].join("\n")
}

/** `r` with its words and nothing else. */
function plainNote(r: RecordedVoiceNote): RecordedVoiceNote {
    return { ...r, text: r.text.replace(/\[\d+\]/g, ""), marks: [], changes: [], acts: [], recording: { nodes: {}, cursor: [], laser: [], media: [] }, markShots: new Map() }
}

/** Keeps a recording as the next note; its number. */
export function saveVoiceNote(r: RecordedVoiceNote): number {
    return keepVoiceNote({ board: r.board, target: r.target, doc: r.doc ?? "", file: r.file ?? "", draft: r.draft ?? false, words: r.text.replace(/\[\d+\]/g, "") }, (n, dir) => tried("writing a note", () => writeVoiceNote(n, dir, r), null) ?? writeVoiceNote(n, dir, plainNote(r)))
}
