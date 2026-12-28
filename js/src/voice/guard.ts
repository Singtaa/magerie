// What a note can do without: the marks, their pictures, the track. When one
// of these throws, the note goes with its plain words, the talk key comes free
// and the notes after it go. What went wrong is written to voice-notes.log
// beside the app's other logs, never with a word of what was said.

/** Lines the log keeps: the same thing can go wrong four times a second. */
const LINES = 200

let folder: string | null = null
let lines: string[] = []
const seen = new Map<string, number>()

/** The app's start: the log goes beside its others. */
export function keepVoiceLog(): void {
    const fs = magerie.fs
    if (!fs?.homeDir) return
    folder = magerie.platform === "windows" ? fs.join(fs.homeDir, "AppData", "Local", "Magerie", "Logs") : fs.join(fs.homeDir, "Library", "Logs", "Magerie")
}

/** Tests: write to `dir`, null for no log. */
export function _setVoiceLogForTests(dir: string | null): void {
    folder = dir
    lines = []
    seen.clear()
}

function wrong(what: string, e: unknown): void {
    const why = e instanceof Error ? `${e.message}\n${e.stack ?? ""}`.trimEnd() : String(e)
    const key = `${what} ${why}`
    const times = (seen.get(key) ?? 0) + 1
    seen.set(key, times)
    // The first, then every tenfold.
    if (!/^10*$/.test(String(times))) return
    console.error(`[voice] ${what}: ${why}`)
    try {
        if (!folder) return
        const path = magerie.fs.join(folder, "voice-notes.log")
        if (lines.length === 0) {
            const was = magerie.fs.readFile(path)
            if (was.ok) lines = was.value.trimEnd().split("\n")
        }
        lines = [...lines, `${new Date().toISOString()} ${magerie.version} ${what}${times > 1 ? ` (${times} times)` : ""}: ${why}`].slice(-LINES)
        magerie.fs.mkdir(folder, true)
        magerie.fs.writeFile(path, `${lines.join("\n")}\n`)
    } catch { /* the note matters more than its log */ }
}

/** `run`, or `instead` when it throws, and the log says so. */
export function tried<T>(what: string, run: () => T, instead: T): T {
    try {
        return run()
    } catch (e) {
        wrong(what, e)
        return instead
    }
}
