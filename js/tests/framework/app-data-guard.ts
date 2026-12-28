// No test reaches the person's own Magerie data (#1403).
//
// A test that mounted the App made ~/.magerie-dev/takes and scanned it: the
// App recovers cut-short takes from there at mount and finishes them, so a
// test run could act on a person's own recordings on their computer. Under
// --test, magerie.fs.appDataDir is the process's own folder
// (runtime/AppDataDir.h, ScriptDirFor), and so are the user library, the
// extensions, the session and the agent folders. This module is the guard
// behind that: loaded with the framework, before any test, it wraps the
// native namespaces so that a path argument inside the real data folders
// (~/.magerie, ~/.magerie-dev, the Magerie Takes folder in Movies) is
// recorded, and the runner fails the test that handed it over, naming the
// call and the path (runner.ts, appDataAtTestEnd).
//
// The native side (#1405): under --test the platform file system is wrapped
// too (runtime/RealDataGuard.h), so a C++ caller that opens a path in those
// folders is noted there, and this module takes the notes as "native <Op>".
// A touch between two tests (start-up, or work a test left running) fails
// the suite it ends in (runner.ts, checkAppDataOutsideTests). Pure path
// arithmetic (fs.join and its kin) only names a path, so it is exempt on both
// sides. A native caller that opens a file without the file system
// (std::filesystem, fopen, sqlite) is outside both.

import { isWindowsPlatform } from "../../src/utils"

interface Touch {
    call: string
    path: string
}

const PURE = new Set(["join", "basename", "dirname", "extname", "normalize", "isAbsolute", "relative", "separator"])

const touches: Touch[] = []
// Touches made between two tests, waiting for the suite's end.
const outside: Touch[] = []
// touches[0..attributed) belong to a test (or were taken by its pins).
let attributed = 0
let roots: string[] = []
let home = ""
let windows = false

const norm = (p: string): string => (windows ? p.replace(/\\/g, "/").toLowerCase() : p)

function inRealData(arg: string): boolean {
    const p = norm(arg)
    if (!p.startsWith(home)) return false
    for (const root of roots) {
        if (p === root || p.startsWith(root + "/")) return true
    }
    return false
}

function guard(owner: Record<string, unknown>, key: string, call: string): void {
    const desc = Object.getOwnPropertyDescriptor(owner, key)
    const fn = desc?.value
    if (typeof fn !== "function" || !desc?.writable || "prototype" in fn) return
    const wrapped = function (this: unknown, ...args: unknown[]): unknown {
        for (const a of args) {
            if (typeof a === "string" && inRealData(a)) touches.push({ call, path: a })
        }
        return (fn as (...a: unknown[]) => unknown).apply(this, args)
    }
    Object.defineProperty(owner, key, { ...desc, value: wrapped })
}

function install(): void {
    if (typeof magerie === "undefined" || !magerie.fs) return
    windows = isWindowsPlatform()
    home = norm(magerie.fs.homeDir ?? "")
    if (!home) return
    const sep = "/"
    // The person's own videos folder: under --test videosFolder() is this
    // process's, which on Windows sits under the home.
    const movies = magerie.shell?._videosFolderForTests?.(false) ?? ""
    roots = [`${home}${sep}.magerie`, `${home}${sep}.magerie-dev`]
    if (movies) roots.push(norm(magerie.fs.join(movies, "Magerie Takes")))
    const top = magerie as unknown as Record<string, unknown>
    for (const name of Object.keys(top)) {
        const value = top[name]
        if (typeof value === "function") { guard(top, name, `magerie.${name}`); continue }
        if (!value || typeof value !== "object") continue
        const ns = value as Record<string, unknown>
        for (const key of Object.keys(ns)) {
            if (name === "fs" && PURE.has(key)) continue
            guard(ns, key, `magerie.${name}.${key}`)
        }
    }
}

install()

/** The native guard's notes since the last take, appended as "native <Op>". */
function pull(): void {
    const take = typeof magerie !== "undefined" ? magerie.fs?._nativeRealDataTouchesForTests : undefined
    if (!take) return
    const { touches: notes, dropped } = take()
    for (const n of notes) touches.push({ call: `native ${n.op}`, path: n.path })
    if (dropped > 0) touches.push({ call: `native, and ${dropped} more`, path: "" })
}

function listTouches(list: readonly Touch[]): string {
    const seen = new Set<string>()
    const lines: string[] = []
    for (const t of list) {
        const line = t.path ? `${t.call}("${t.path}")` : t.call
        if (!seen.has(line)) { seen.add(line); lines.push(line) }
    }
    return `${lines.slice(0, 5).join(", ")}${lines.length > 5 ? `, and ${lines.length - 5} more` : ""}`
}

/** The real data folders this process guards (for the guard's own pins). */
export function guardedAppDataRoots(): readonly string[] {
    return roots
}

/** What reached the real data since `mark` (a count from appDataTouchCount),
 *  as a failure message; null when nothing did. The touches are kept. */
export function appDataAtTestEnd(mark: number): string | null {
    pull()
    const mine = touches.slice(mark)
    attributed = touches.length
    if (mine.length === 0) return null
    return `reached the person's own Magerie data (#1403): ${listTouches(mine)}. Use this process's folders: magerie.fs.appDataDir, magerie.fs.tempDir, or scratchFolder()`
}

/** How many touches so far: a test's mark. What came since the last test's
 *  end is set aside for its suite's end (appDataOutsideTests). */
export function appDataTouchCount(): number {
    pull()
    if (touches.length > attributed) outside.push(...touches.splice(attributed))
    attributed = touches.length
    return touches.length
}

/** The guard's own pins: the failure since `mark`, and the touches dropped,
 *  so the test that made them on purpose does not fail for them. */
export function takeAppDataTouches(mark: number): string | null {
    const message = appDataAtTestEnd(mark)
    touches.length = mark
    attributed = mark
    return message
}

/** The touches made between tests since the last call, as a failure
 *  message; null when there were none. Taken, so each is named once. */
export function appDataOutsideTests(): string | null {
    pull()
    if (touches.length > attributed) outside.push(...touches.splice(attributed))
    attributed = touches.length
    if (outside.length === 0) return null
    const message = `reached the person's own Magerie data between tests (#1405: start-up, or work a test left running): ${listTouches(outside)}`
    outside.length = 0
    return message
}
