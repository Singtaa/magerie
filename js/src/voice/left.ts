// The notes no agent has read, kept on disk with their board (docs/design/
// voice-notes.md section 10.2h): closing the window, a quit or a crash loses
// none. A note on its way has a note.json in its folder until it is read.
// When its board is open again the panel lists it, for the person to send or
// delete; nothing here sends. A board is its file, a draft's included: a
// board closed without saving takes its notes with it. Every other note goes
// with its window: native deletes its folder as the script ends
// (magerie.voice.dropAtClose), and what a crash left goes at the next start.

import type { VoiceLeftNote } from "./types"

/** Native keeps a folder that holds it (VoiceBindings.cpp). */
const FILE = "note.json"
/** The window a note's folder belongs to ("4120/w1"). */
const WINDOW = "window"
/** A folder that names no window goes after this, ms: an older Magerie made it. */
const FOLDERS_LAST = 7 * 24 * 3600 * 1000

/** The note in `dir` is this window's: it goes when the window closes, unless unread. */
export function ownNote(dir: string, target: string): void {
    magerie.fs.writeFile(magerie.fs.join(dir, WINDOW), target)
    magerie.voice.dropAtClose(dir)
}

export function leaveNote(dir: string, note: Omit<VoiceLeftNote, "dir">): void {
    magerie.fs.writeFileAtomic(magerie.fs.join(dir, FILE), JSON.stringify(note))
}

export function noteWasRead(dir: string): void {
    magerie.fs.deleteRecursive(magerie.fs.join(dir, FILE))
}

/** The window a note was made in is still open ("4120/w1"): the note is its
 *  own to hand on. Each run's file lists its windows; a launch clears a dead run's. */
function windowOpen(target: string): boolean {
    const [pid, window] = target.split("/")
    const run = magerie.fs.readFile(magerie.fs.join(magerie.fs.agentDir, "run", `${pid}.info`))
    return run.ok && (!window || run.value.split("\n").some((l) => l.startsWith(`window=${window} `)))
}

function read(dir: string): VoiceLeftNote | null {
    const file = magerie.fs.readFile(magerie.fs.join(dir, FILE))
    if (!file.ok) return null
    try {
        const note = JSON.parse(file.value) as VoiceLeftNote
        return [note.text, note.file, note.target].every((v) => typeof v === "string") && typeof note.n === "number" ? { ...note, dir } : null
    } catch {
        return null
    }
}

function folders(dir: string): string[] {
    const listed = magerie.fs.readDir(dir, { includeHidden: false })
    return listed.ok ? listed.value.map((e) => e.name).sort().map((name) => magerie.fs.join(dir, name)) : []
}

function notesIn(runDir: string): VoiceLeftNote[] {
    return folders(runDir).map(read).filter((note): note is VoiceLeftNote => note !== null)
}

/** The run that made the note in `dir` has ended; null when nothing says which run. */
function runEnded(dir: string): boolean | null {
    const window = magerie.fs.readFile(magerie.fs.join(dir, WINDOW))
    const pid = window.ok ? Number(window.value.split("/")[0]) : 0
    return pid > 0 ? !magerie.voice.runAlive(pid) : null
}

/** When a run's folder was made, by its name, ms; NaN for another folder. */
function madeAt(runDir: string): number {
    const m = /(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3})Z-[^/\\]*$/.exec(runDir)
    return m ? Date.parse(`${m[1]}:${m[2]}:${m[3]}.${m[4]}Z`) : NaN
}

/** Nobody has read the note in `dir`, and its board may come back: its file is
 *  there, or was saved once (a drive that is away). One that is there and
 *  cannot be read counts: what is in doubt stays. */
function mayComeBack(dir: string): boolean {
    if (!magerie.fs.exists(magerie.fs.join(dir, FILE))) return false
    const note = read(dir)
    return !note || !note.draft || magerie.fs.exists(note.file)
}

/** Clears what a crash left, but this window's own (`mine`). */
export function clearNotes(root: string, mine: (dir: string) => boolean): void {
    for (const run of folders(root)) {
        const made = madeAt(run)
        if (!Number.isFinite(made)) continue
        for (const dir of folders(run)) {
            if (mine(dir) || mayComeBack(dir)) continue
            if (runEnded(dir) ?? Date.now() - made > FOLDERS_LAST) magerie.fs.deleteRecursive(dir)
        }
        // A folder that cannot be listed is not an empty one.
        const left = magerie.fs.readDir(run, { includeHidden: true })
        if (left.ok && left.value.length === 0) magerie.fs.deleteRecursive(run)
    }
}

/** One spelling for a path: Windows writes one file's many ways. */
export function sameFile(a: string, b: string): boolean {
    const plain = (path: string) => path.replace(/\\/g, "/").toLowerCase()
    return plain(a) === plain(b)
}

/** The board in `from` is in `to` since a save. */
export function moveNotesLeft(root: string, from: string, to: string): void {
    for (const { dir, draft: _was, ...note } of folders(root).flatMap(notesIn)) if (sameFile(note.file, from)) leaveNote(dir, { ...note, file: to })
}

/** A board never saved is back after a crash, in the new draft `to`: the
 *  crashed run's draft is still there, and no window has it. */
export function recoverNotesLeft(root: string, to: string): void {
    for (const { dir, ...note } of folders(root).flatMap(notesIn)) {
        if (note.draft && magerie.fs.exists(note.file) && !windowOpen(note.target)) leaveNote(dir, { ...note, file: to })
    }
}

/** The notes left unread on the board in `file`, oldest first, but another
 *  open window's; `own`: this window. */
export function notesLeftOn(root: string, file: string, own: string): VoiceLeftNote[] {
    if (file === "") return []
    return folders(root).flatMap((run) => notesIn(run).filter((note) => sameFile(note.file, file) && (note.target === own || !windowOpen(note.target))).sort((a, b) => a.n - b.n))
}
