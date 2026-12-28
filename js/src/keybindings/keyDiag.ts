// Per-key diagnostics (#767: "the bracket keys stop working after a while").
//
// One line per key-down that reaches the global key handler, saying who took
// it or why nobody did, and how late it arrived:
//
//   [KEY-DIAG] "]" BracketRight -> command brush.sizeUp ok age=3ms [board]
//   [KEY-DIAG] "]" BracketRight -> callback command-vectorFrame.nextKey-k2c9-0 in node:vectorFrame age=2ms [node:vectorFrame,board]
//   [KEY-DIAG] "[" BracketLeft -> dropped: a modal overlay is open (brush.sizeDown lives in board) age=4ms [overlay:modal,board]
//   [KEY-DIAG] (key withheld) -> text input focused age=2ms [text,board]
//
// `age` is the key's device time against now (macOS; the event backlog shows
// up here as seconds). A key with no line never reached the app (the OS, a
// menu key equivalent). The bracketed list is the pushed scopes, in walk order.
//
// Two sinks:
//   - stderr, with MAGERIE_KEY_DIAG=1 (plain `./run.sh`, which keeps stderr).
//   - A log file, ON by default in a development build (magerie.isDevBuild),
//     started by the app entry (`startKeyDiagLog`, never by tests), off with
//     MAGERIE_KEY_DIAG=0: ~/Library/Logs/Magerie/key-diag.log on the Mac,
//     %USERPROFILE%\AppData\Local\Magerie\Logs\key-diag.log on Windows. It keeps
//     the last MAX_LINES lines and rewrites the file at most every FLUSH_MS; the
//     previous launch's log is kept as key-diag.prev.log, so a restart after
//     the keys died does not lose it.
//
// Privacy: while a text input or Terminal has focus, or the shortcut recorder
// is listening, the key and what it did are withheld; only the fact is
// logged. Keys typed into fields never reach the file or stderr.
//
// Tests read what took each key through recordKeyOutcomesForTests
// (keybindings/testing.ts): the outcome alone, never written anywhere.

import type { KeyOutcome } from "./types"

const env = typeof magerie !== "undefined" ? magerie.getenv?.("MAGERIE_KEY_DIAG") : undefined
const stderrOn = env === "1"

const MAX_LINES = 2000
const FLUSH_MS = 2000

interface FileLog {
    path: string
    lines: string[]
    timer: ReturnType<typeof setTimeout> | null
}

let fileLog: FileLog | null = null
let testOutcomes: string[] | null = null

let outcomeSink: ((k: KeyOutcome) => void) | null = null

/** Record Mode's timeline (record/): each key-down's outcome while a take
 *  runs. Never called for a key withheld (a field or Terminal focused, the
 *  shortcut recorder listening): those keys are text, not commands. null
 *  clears. */
export function setKeyOutcomeSink(sink: ((k: KeyOutcome) => void) | null): void {
    outcomeSink = sink
}

/** Tests: from now on, each key-down's outcome ("command graph.zoomToFit ok",
 *  "callback <id> in <scope>") joins `lines`, until `stop`. */
export function recordKeyOutcomesForTests(): { lines: string[]; stop: () => void } {
    const lines: string[] = []
    testOutcomes = lines
    return { lines, stop: () => { if (testOutcomes === lines) testOutcomes = null } }
}

function logDir(): string | null {
    const fs = magerie.fs
    const home = fs?.homeDir
    if (!fs || !home) return null
    return magerie.platform === "windows"
        ? fs.join(home, "AppData", "Local", "Magerie", "Logs")
        : fs.join(home, "Library", "Logs", "Magerie")
}

/** Start the dev-build key log. Called once by the app entry; a no-op in a
 *  release build, with MAGERIE_KEY_DIAG=0, or when the folder is unwritable.
 *  `dirOverride` is for tests only (they must never write to ~/Library). */
export function startKeyDiagLog(dirOverride?: string): void {
    if (fileLog || typeof magerie === "undefined" || !magerie.isDevBuild || env === "0") return
    // A background export's child keeps no log in the person's folder (it
    // would turn the open app's log into key-diag.prev.log).
    if (magerie.window?.exportJob?.()) return
    const dir = dirOverride ?? logDir()
    if (!dir) return
    const fs = magerie.fs
    if (!fs.mkdir(dir, true).ok && !fs.exists(dir)) return
    const path = fs.join(dir, "key-diag.log")
    const prev = fs.join(dir, "key-diag.prev.log")
    if (fs.exists(path)) {
        if (fs.exists(prev)) fs.delete(prev)
        fs.rename(path, prev)
    }
    fileLog = { path, lines: [], timer: null }
    append(`# Magerie ${magerie.version} (${magerie.platform}) key log, started ${new Date().toISOString()}`)
}

/** Tests: write the pending lines now, then stop logging. */
export function _stopKeyDiagLogForTests(): void {
    if (!fileLog) return
    if (fileLog.timer) clearTimeout(fileLog.timer)
    flush()
    fileLog = null
}

function flush(): void {
    if (!fileLog) return
    fileLog.timer = null
    magerie.fs.writeFile(fileLog.path, fileLog.lines.join("\n") + "\n")
}

function append(line: string): void {
    if (!fileLog) return
    fileLog.lines.push(line)
    if (fileLog.lines.length > MAX_LINES) fileLog.lines.splice(0, fileLog.lines.length - MAX_LINES)
    if (!fileLog.timer) fileLog.timer = setTimeout(flush, FLUSH_MS)
}

/** Record one key-down. `outcome` is only evaluated when a sink is on.
 *  `withhold`: a text input / Terminal has focus or the recorder is
 *  listening, so neither the key nor what it did is recorded. */
export function keyDiag(
    event: { key?: string; code?: string; timestamp?: number },
    outcome: () => string,
    scopes: () => readonly string[],
    withhold: boolean,
): void {
    if (testOutcomes) testOutcomes.push(outcome())
    if (outcomeSink && !withhold) {
        const e = event as { key?: string; code?: string; shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean }
        outcomeSink({
            key: e.key ?? "", code: e.code ?? "", shiftKey: !!e.shiftKey, ctrlKey: !!e.ctrlKey,
            altKey: !!e.altKey, metaKey: !!e.metaKey, outcome: outcome(),
        })
    }
    if (!stderrOn && !fileLog) return
    const now = magerie.systemUptime?.() ?? 0
    const ts = event.timestamp ?? 0
    const age = now > 0 && ts > 0 ? ` age=${Math.round((now - ts) * 1000)}ms` : ""
    const what = withhold
        ? `(key withheld) -> ${outcome().startsWith("recording") ? "recording interceptor" : "text input focused"}`
        : `${JSON.stringify(event.key ?? "")} ${event.code ?? ""} -> ${outcome()}`
    const line = `[KEY-DIAG] ${what}${age} [${scopes().join(",")}]`
    if (stderrOn) console.log(line)
    append(`${new Date().toISOString()} ${line}`)
}
