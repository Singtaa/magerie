// The voice notes this window made, kept in the app and off the board
// (no Voice Note node). `magerie voice --read N` prints one: the
// words, Magerie's guess at what each mark pointed at, what changed, the
// pictures and where the track is (section 10.2g). Each note's track and
// pictures are files in its own folder under the app's data, the track read
// by `--track`, `--at` and `--over`. Only a note handed on reads. A note goes
// when its board closes, folder and all (nothing stays on disk); one sent and
// not read outlasts it (left.ts). The audio is never kept.

import { voiceDid } from "./inTake"
import { clearNotes, leaveNote, moveNotesLeft, notesLeftOn, noteWasRead, ownNote, recoverNotesLeft, sameFile } from "./left"
import type { VoiceBoard, VoiceLeftNote, VoiceTrack } from "./types"

/** The newest this many are kept, and every one handed on that no agent has read yet. */
const KEEP = 50
/** A window open long starts a new folder this often, ms. */
const FOLDER_FOR = 24 * 3600 * 1000
/** What one `--read` of several prints at most, characters: an agent's shell
 *  shows about 30,000 and drops the middle of more. */
const READ_MOST = 25_000
/** Between two notes of one read. */
const NEXT_NOTE = "\n\n----------\n\n"

interface Kept {
    text: string
    /** The note with Magerie's guesses left out: the words, the changes, the pictures. */
    plain: string
    dir: string
    /** The words alone. */
    words: string
    /** Its board: the name, the `magerie --target` id that reads it, the document and its file. */
    board: string
    target: string
    doc: string
    file: string
    draft: boolean
}

const kept = new Map<number, Kept>()
/** Handed on: these read. */
const delivered = new Set<number>()
/** Printed by a `--read`. */
const read = new Set<number>()
/** Gone with their board, by its name: an agent that asks is told so. */
const closed = new Map<number, string>()
let last = 0
let runDir = ""
let runDirAt = 0
let onRead: () => void = () => {}
let boardNow: () => VoiceBoard | null = () => null
/** The last track read, parsed: `--at` and `--over` come in runs. */
let cached: { n: number; track: VoiceTrack } | null = null

function stamp(d: Date): string {
    return d.toISOString().replace(/[:.]/g, "-")
}

function root(): string {
    return magerie.fs.join(magerie.fs.appDataDir, "voice-notes")
}

/** Clears what a crash left on disk: at the window's start, and each day. */
export function clearVoiceNotes(): void {
    const mine = new Set([...kept.values()].map((k) => k.dir))
    clearNotes(root(), (dir) => mine.has(dir) || dir === sayingDir)
}

/** This window's folder for its notes, made on its first note and each day. */
function folder(): string {
    if (runDir && Date.now() - runDirAt < FOLDER_FOR) return runDir
    clearVoiceNotes()
    runDir = magerie.fs.join(root(), `${stamp(new Date(Date.now()))}-${Math.random().toString(36).slice(2, 6)}`)
    runDirAt = Date.now()
    return runDir
}

function drop(n: number): void {
    const k = kept.get(n)
    if (k) magerie.fs.deleteRecursive(k.dir)
    kept.delete(n)
    delivered.delete(n)
    read.delete(n)
    if (cached?.n === n) cached = null
}

/** How an agent asks a note's track; `n`: its number, or "<note>" for several.
 *  `over`: how many of them were made over another app's window. */
function trackLines(target: string, n: number | string, over: "none" | "some" | "all"): string {
    const cli = `magerie voice${target ? ` --target ${target}` : ""}`
    const see = `See ${over === "some" ? "a window a note was made over" : "it"}: ${cli} --read ${n} --frame <m:ss.ss> writes the window as it was then, a PNG.`
    if (over === "all") {
        return [
            "Track: every cursor sample and laser point, timed, as places on the window (x y 0 to 1 from its top left), kept out of this note.",
            `Ask it: ${cli} --at ${n} <m:ss.ss> (where the cursor and the laser were, and what an app over the window said then).`,
            see,
            `Script it: ${cli} --read ${n} --track track.json writes it as JSON; read it with a script, not whole.`,
        ].join("\n")
    }
    return [
        "Track: every cursor sample and laser point and each clip's playhead, timed, kept out of this note.",
        `Ask it: ${cli} --at ${n} <m:ss.ss> (what was under the cursor and the laser, every playhead), ${cli} --over ${n} <node id> (the spans on a node).`,
        `Script it: ${cli} --read ${n} --track track.json writes it as JSON; read it with a script, not whole.`,
        ...(over === "some" ? [see] : []),
    ].join("\n")
}

/** Made over another app's window: its first line says so (noteWrite.ts), also a note left from before. */
function overWindow(k: Kept): boolean {
    return /^Voice note \d+, over the window /.test(k.text)
}

/** Its board is the one in `b`. */
function isOn(k: Kept, b: VoiceBoard): boolean {
    return docOf(b) === k.doc || (k.file !== "" && !!b.file && sameFile(k.file, b.file))
}

/** The window shows the board `b` now: the notes of the one it closed go,
 *  but those no agent has read. An agent may still ask about one it reads
 *  after that, so it goes when the next board closes. */
export function dropClosedNotes(b: VoiceBoard): void {
    for (const [n, k] of [...kept]) {
        if (!read.has(n) || isOn(k, b)) continue
        drop(n)
        closed.set(n, k.board)
    }
}

/** What an agent that asks for notes this window does not have is told. */
export function noVoiceNotes(asked: readonly (number | string)[]): string {
    const gone = asked.filter((n): n is number => typeof n === "number" && closed.has(n))
    const never = asked.filter((n) => !gone.includes(n as number))
    const many = (list: readonly unknown[]) => `voice note${list.length > 1 ? "s" : ""} ${list.join(", ")}`
    return [
        ...(gone.length ? [`${many(gone)} went when the board ${[...new Set(gone.map((n) => `"${closed.get(n)}"`))].join(", ")} closed, track and pictures too. Work from what you read, or ask the person.`] : []),
        ...(never.length ? [`no ${many(never)} in this window. A note lasts while its board is open.`] : []),
    ].join(" ")
}

/** Another document is open in the window now: an agent must not act on it. */
function elsewhere(k: Kept): string {
    const b = boardNow()
    return b && !isOn(k, b) ? `This note is about the board "${k.board}". Its window shows another one now, "${b.name}": change nothing there for this note, and tell the person it waits for "${k.board}".\n\n` : ""
}

export function docOf(b: VoiceBoard): string {
    return b.doc ?? b.file ?? ""
}

/** Keeps the next note: `make` gets its number and its folder (made), and
 *  gives the text, the plain text and the track, which goes beside the
 *  pictures as track.json. The number. */
export function keepVoiceNote(b: Omit<Kept, "text" | "plain" | "dir">, make: (n: number, dir: string) => { text: string; plain: string; track?: VoiceTrack }): number {
    const n = ++last
    const dir = magerie.fs.join(folder(), `note-${n}`)
    magerie.fs.deleteRecursive(dir)
    magerie.fs.mkdir(dir, true)
    ownNote(dir, b.target)
    const made = make(n, dir)
    if (made.track) magerie.fs.writeFileAtomic(magerie.fs.join(dir, "track.json"), JSON.stringify(made.track))
    kept.set(n, { ...b, text: made.text, plain: made.plain, dir })
    for (const old of [...kept.keys()]) {
        if (kept.size <= KEEP) break
        if (old !== n && (read.has(old) || !delivered.has(old))) drop(old)
    }
    return n
}

/** A folder for one talk over another app's window (window.ts), until its note
 *  has its files: beside the notes, and gone with the window as they are. */
export function takeFolder(target: string): string {
    const dir = magerie.fs.join(folder(), `take-${Math.random().toString(36).slice(2, 10)}`)
    magerie.fs.mkdir(dir, true)
    ownNote(dir, target)
    return dir
}

/** Note `n` is handed on: from now `--read n` prints it. */
export function deliverVoiceNote(n: number): void {
    if (kept.has(n)) delivered.add(n)
}

/** Note `n` as `magerie voice --read` prints it (`plain`: Magerie's guesses
 *  left out); null when this window has none by that number, or it was
 *  never handed on. */
export function readVoiceNote(n: number, plain = false): string | null {
    const k = delivered.has(n) ? kept.get(n) : undefined
    if (!k) return null
    wasRead(n, k)
    return `${elsewhere(k)}${plain ? k.plain : k.text}\n\n${trackLines(k.target, n, overWindow(k) ? "all" : "none")}`
}

function wasRead(n: number, k: Kept): void {
    if (read.has(n)) return
    read.add(n)
    voiceDid("read", { notes: [n] })
    noteWasRead(k.dir)
    onRead()
}

/** Several notes as one `--read 3,4` prints them, in the order asked: as many
 *  as an agent's shell shows, then the command for the rest, which stay
 *  unread. Null when this window has none of them. */
export function readVoiceNotes(asked: readonly number[], plain = false): string | null {
    const out: string[] = []
    const rest: number[] = []
    const missing: number[] = []
    let size = 0
    let target = ""
    let windows = 0
    for (const n of asked) {
        const k = delivered.has(n) ? kept.get(n) : undefined
        const body = k ? `${elsewhere(k)}${plain ? k.plain : k.text}` : ""
        if (!k) missing.push(n)
        else if (rest.length > 0 || (out.length > 0 && size + body.length > READ_MOST)) rest.push(n)
        else {
            wasRead(n, k)
            out.push(body)
            size += body.length + NEXT_NOTE.length
            target = k.target
            if (overWindow(k)) windows++
        }
    }
    if (out.length === 0) return null
    const over = !windows ? "none" : windows === out.length ? "all" : "some"
    if (missing.length) out.push(noVoiceNotes(missing).replace(/^./, (c) => c.toUpperCase()))
    out.push(trackLines(target, "<note>", over))
    if (rest.length) out.push(`${rest.length} more, in order. Read them now, before you act: magerie voice ${target ? `--target ${target} ` : ""}--read ${rest.join(",")}${plain ? " --plain" : ""}`)
    return out.join(NEXT_NOTE)
}

/** Note `n` is on its way to an agent: on disk with its board until it is read. */
export function keepUntilRead(n: number): void {
    const k = kept.get(n)
    if (!k || !k.file || read.has(n) || !delivered.has(n)) return
    leaveNote(k.dir, { n, words: k.words, text: k.text, plain: k.plain, board: k.board, file: k.file, target: k.target, ...(k.draft ? { draft: true } : {}) })
}

/** Where the words being said wait on disk: not a note yet, but a window that
 *  closes, a crash or a quit leaves them as one. "" when there are none. */
let sayingDir = ""

/** The words said in a talk since its last note, as they stand. */
export function keepSaying(b: VoiceBoard, words: string, body: string): void {
    if (!b.file) return
    if (!sayingDir) {
        sayingDir = magerie.fs.join(folder(), `note-${last + 1}-said`)
        magerie.fs.mkdir(sayingDir, true)
        ownNote(sayingDir, b.target)
    }
    const n = last + 1
    const text = `Voice note ${n}, board "${b.name}". Its window closed before the person had finished.\n\n${body}\n`
    leaveNote(sayingDir, { n, words, text, plain: text, board: b.name, file: b.file, target: b.target, ...(b.draft ? { draft: true } : {}) })
}

/** They are in a note now, or were nothing. */
export function dropSaying(): void {
    if (sayingDir) magerie.fs.deleteRecursive(sayingDir)
    sayingDir = ""
}

/** The board in `from` was saved as `to` (app/useDocumentSave.ts): its notes go along. */
export function voiceBoardSaved(from: string, to: string): void {
    for (const k of kept.values()) if (k.file && sameFile(k.file, from)) Object.assign(k, { file: to, draft: false })
    moveNotesLeft(root(), from, to)
}

/** A board never saved came back after a crash, in the draft `file` (app/applyOpenedDocument.ts). */
export function voiceBoardRecovered(file: string): void {
    recoverNotesLeft(root(), file)
}

/** The notes left unread on this board by a window that closed, oldest first. */
export function leftNotes(b: VoiceBoard): VoiceLeftNote[] {
    const mine = new Set([...kept.values()].map((k) => k.dir))
    return notesLeftOn(root(), b.file ?? "", b.target).filter((note) => !mine.has(note.dir) && note.dir !== sayingDir)
}

/** The person sends a left note: this window's own from now; its number here. */
export function takeLeftNote(note: VoiceLeftNote, b: VoiceBoard): number {
    const n = ++last
    ownNote(note.dir, b.target)
    // Its first line says its number here; the note it went on from is not here.
    const renumber = (s: string) => s.replace(/^Voice note \d+,/, () => `Voice note ${n},`).replace(/^(.*Part of a talk): it goes on from note \d+\./, "$1.")
    kept.set(n, { text: renumber(note.text), plain: renumber(note.plain), words: note.words, dir: note.dir, board: note.board, target: b.target, doc: docOf(b), file: note.file, draft: note.draft ?? false })
    delivered.add(n)
    return n
}

/** This window's note `n` as the panel offers it, for the person to send or delete. */
export function offeredNote(n: number): VoiceLeftNote | null {
    const k = kept.get(n)
    return k ? { dir: k.dir, n, words: k.words, text: k.text, plain: k.plain, board: k.board, file: k.file, target: k.target } : null
}

/** The person deletes a left note: its words, its track and its pictures. */
export function deleteLeftNote(note: VoiceLeftNote): void {
    for (const [n, k] of kept) if (k.dir === note.dir) drop(n)
    magerie.fs.deleteRecursive(note.dir)
}

/** Note `n` is still in the app. */
export function hasVoiceNote(n: number): boolean {
    return kept.has(n)
}

/** Note `n`'s own board, by name. */
export function voiceNoteBoard(n: number): string {
    return kept.get(n)?.board ?? ""
}

/** `onNoteRead`: called each time an agent reads a note; `board`: the one this window shows (session.ts). */
export function watchVoiceNotes(onNoteRead: () => void, board: () => VoiceBoard | null): void {
    onRead = onNoteRead
    boardNow = board
}

/** Note `n` is still here to read, and no agent has read it. */
export function voiceNoteUnread(n: number): boolean {
    return delivered.has(n) && !read.has(n)
}

/** Note `n`'s track as its file holds it (JSON); null as readVoiceNote. */
export function voiceNoteTrackJson(n: number): string | null {
    const k = delivered.has(n) ? kept.get(n) : undefined
    if (!k) return null
    const read = magerie.fs.readFile(magerie.fs.join(k.dir, "track.json"))
    return read.ok ? read.value : null
}

/** Note `n`'s track, parsed; null as readVoiceNote. */
export function voiceNoteTrack(n: number): VoiceTrack | null {
    if (cached?.n === n && delivered.has(n)) return cached.track
    const json = voiceNoteTrackJson(n)
    if (json === null) return null
    try {
        cached = { n, track: JSON.parse(json) as VoiceTrack }
        return cached.track
    } catch {
        return null
    }
}

/** Tests: as a new window starts: nothing in memory, the folders as they are. */
export function _forgetVoiceNotesForTests(): void {
    kept.clear()
    delivered.clear()
    read.clear()
    closed.clear()
    last = 0
    runDir = sayingDir = ""
    cached = null
}

/** Tests: no notes kept, numbering from 1 again, their folders gone. */
export function _dropVoiceNotesForTests(): void {
    for (const n of [...kept.keys()]) drop(n)
    delivered.clear()
    read.clear()
    closed.clear()
    last = 0
    cached = null
}
