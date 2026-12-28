// golden-world.mjs — the golden run's scratch world: made, guarded, swept.
//
// golden-path.mjs runs in a world under the temp dir (magerie-golden-*): the
// app's private HOME and TMPDIR, the harness clone, the saved boards, the
// logs. It used to remove the world only in its main try's `finally`, so a
// run stopped by a signal (gtimeout, Ctrl-C, a stopped agent session, the
// normal-prio.sh wrapper stopping its process group) or by a throw before
// that `try` left it: 78 worlds, 1.3 GB, in the Mac's TMPDIR on 2026-10-11.
//
//   makeWorld({ keep })   the world, with an owner mark (the run's pid) and,
//                         for --keep, a kept mark;
//   guardWorld(dir, ...)  removes it however the process ends short of
//                         SIGKILL: a plain exit, a throw, an unhandled
//                         rejection (all end in 'exit'), and SIGINT, SIGTERM
//                         and SIGHUP, which exit 128 + the signal as a shell
//                         reports it. `onExit` runs first (stop the app, so
//                         it holds nothing open in the world). It returns
//                         end(), the same ending for a run that ends its
//                         world before it exits: apps stopped, then the
//                         world removed, never the other way round;
//   sweepWorlds()         removes the worlds whose run is gone (SIGKILL, a
//                         power cut): run at the start of each golden run;
//   runApps({ app })      the run's apps: each one the run learns of, a
//                         force-stop of one (a quit that hangs, the headless
//                         step's end), and of every one still running at the
//                         run's end (the onExit above). A stop signals only a
//                         process proven the run's app (#1286, below).
// Never removed: a --keep world, a world whose run still runs, and a
// magerie-golden-* dir with no owner mark (made before the mark, or by hand).
// Gated by scripts/check-golden-world.mjs.
//
// On macOS a removed world also leaves LaunchServices: launching the
// world's harness clone registers its path, and a deleted bundle's entry
// stays. Every golden run used to add one (#822 item 27: 137 dead golden
// clones among 325 Magerie entries on 2026-10-13), so removeWorld()
// unregisters the world's app bundles first.

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { listProcesses } from "./process-list.mjs"

const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

export const WORLD_PREFIX = "magerie-golden-"
const OWNER = ".golden-owner"
const KEPT = ".golden-kept"

/** The folder worlds go under: the temp dir, unless a folder on its path is
 *  hidden (a session's TMPDIR under ~/.claude). The agent server's path
 *  policy refuses a hidden component (js/src/mcp/pathPolicy.ts), so a
 *  picture, export or save an agent asks for inside such a world is refused.
 *  Then the system's own temp folder: /tmp, or %LOCALAPPDATA%\Temp. */
export function worldRoot(tmp = os.tmpdir(), platform = process.platform, env = process.env) {
    const hidden = tmp.split(/[\\/]/).some(p => p.startsWith(".") && p !== "." && p !== "..")
    if (!hidden) return tmp
    if (platform !== "win32") return "/tmp"
    return env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "Temp") : tmp
}

/** A new world under `root` (default: worldRoot()), its real path (macOS
 *  reports /private/var/... for the /var/... temp dir). */
export function makeWorld({ root = worldRoot(), keep = false } = {}) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(root, WORLD_PREFIX)))
    fs.writeFileSync(path.join(dir, OWNER), `${process.pid}\n`)
    if (keep) fs.writeFileSync(path.join(dir, KEPT), "")
    return dir
}

/** The .app bundles in a world, down to `depth` directories (not inside a
 *  bundle). */
function worldApps(dir, depth = 3) {
    const apps = []
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return apps }
    for (const e of entries) {
        if (!e.isDirectory()) continue
        const p = path.join(dir, e.name)
        if (e.name.endsWith(".app")) apps.push(p)
        else if (depth > 1) apps.push(...worldApps(p, depth - 1))
    }
    return apps
}

/** Drop the world's app bundles from LaunchServices (macOS; best effort:
 *  a bundle it never registered is a no-op). */
function unregisterApps(dir) {
    if (process.platform !== "darwin") return
    for (const app of worldApps(dir)) {
        try { execFileSync(LSREGISTER, ["-u", app], { stdio: "ignore", timeout: 10000 }) } catch { /* the world goes regardless */ }
    }
}

/** Remove a world. A driver can hold a file under it open past the app's
 *  exit (NVIDIA's shader cache under the world's HOME on Windows): retry
 *  while it lets go. Returns null, or the error that left it. Not exported:
 *  a run ends its world through guardWorld's end(), which stops its apps
 *  first. */
function removeWorld(dir) {
    unregisterApps(dir)
    try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
        return null
    } catch (e) {
        return e
    }
}

/** Remove `dir` when the process ends, unless `keep`. `onExit` runs first,
 *  synchronously ('exit' allows nothing else). Call it right after
 *  makeWorld(), before anything that can throw.
 *
 *  Returns end(): the same ending, for a run that ends the world itself
 *  before it exits (golden-path.mjs's `finally`). It stops the apps first,
 *  once, and then removes the world, so a run's app is always found while
 *  the world that names it (its runtime file under the world's HOME) is
 *  still there. Returns null, or the error that left the world; the exit
 *  tries the removal again. */
export function guardWorld(dir, { keep = false, onExit = () => {}, log = console.log } = {}) {
    let stopped = false
    const end = () => {
        if (!stopped) {
            stopped = true
            try { onExit() } catch { /* the world goes regardless */ }
        }
        if (keep || !fs.existsSync(dir)) return null
        return removeWorld(dir)
    }
    process.on("exit", () => {
        const e = end()
        if (e) log(`golden-path: left the scratch world ${dir} (${e.code ?? "error"}: ${e.path ?? e.message}); delete it later`)
    })
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
        process.on(sig, () => {
            log(`golden-path: stopped by ${sig}${keep ? ` (world kept: ${dir})` : ""}`)
            process.exit(128 + os.constants.signals[sig])
        })
    }
    return end
}

function running(pid) {
    try { process.kill(pid, 0); return true } catch (e) { return e.code === "EPERM" }
}

/** Remove the worlds under `root` whose run is gone. Returns their paths. */
export function sweepWorlds({ root = worldRoot(), log = console.log } = {}) {
    const removed = []
    let names = []
    try { names = fs.readdirSync(root) } catch { return removed }
    for (const name of names) {
        if (!name.startsWith(WORLD_PREFIX)) continue
        const dir = path.join(root, name)
        let owner
        try {
            if (fs.existsSync(path.join(dir, KEPT))) continue
            owner = Number(fs.readFileSync(path.join(dir, OWNER), "utf8").trim())
        } catch {
            continue   // no owner mark: not a world this module made
        }
        if (!(owner > 0) || owner === process.pid || running(owner)) continue
        const e = removeWorld(dir)
        if (e) log(`golden-path: could not remove the stale world ${dir} (${e.code ?? "error"})`)
        else removed.push(dir)
    }
    if (removed.length) log(`golden-path: removed ${removed.length} world(s) left by runs that were killed`)
    return removed
}

/** The run's apps (golden-path.mjs): every app process the run learns of, for
 *  the window check's liveness, and the force-stops. `app`: what the run
 *  launches (macOS: the harness clone in the world).
 *
 *  A pid the run learned can name a later process by the time a stop reaches
 *  it: Windows hands an exited process's pid to the next at once, and a hung
 *  quit's last alive look comes seconds before its kill (#1286 E1, E3, E4). So
 *  a stop signals only a process proven the run's app, by the strongest proof
 *  there is for it:
 *    - a handle the run holds (the ChildProcess it spawned, Windows' launch):
 *      no OS hands on a pid while a handle to its process is open, and Node
 *      signals through it, so it reaches that process or none;
 *    - macOS: its executable lies under the run's clone, which nothing but
 *      this run starts (the current app included);
 *    - Windows, a pid the run did not spawn (the CLI's headless app, a window
 *      LaunchNewWindow opened, a launch through a PowerShell helper): the start
 *      and command line process-list.mjs read when the run learned it, read
 *      again before the stop. One CIM query each (about a second), so only
 *      these four are recorded: the held launches cost nothing.
 *  Anything else is left running, and the run's end says so. */
export function runApps({ app, platform = process.platform, log = console.log }) {
    const win = platform === "win32"
    const pids = new Set()
    const held = new Map()
    const recorded = new Map()
    const running = (p) => { try { process.kill(p, 0); return true } catch (e) { return e.code === "EPERM" } }
    const GONE = "it had already ended"
    /** Why `p` is not proven the run's app, or "" when it is. `list`: a listing already read for it. */
    const unproven = (p, list) => {
        if (win) {
            const was = recorded.get(p)
            if (!was) return "the run never recorded its start and command line"
            const now = (list ?? listProcesses([p]))?.get(p)
            if (!now) return "the process list could not be read, or no longer lists it"
            return now.start === was.start && now.cmd === was.cmd ? "" : "the process at its pid now started at another time or runs another command"
        }
        let comm = ""
        try { comm = execFileSync("ps", ["-o", "comm=", "-p", String(p)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() } catch { return GONE }
        return comm.startsWith(app + path.sep) ? "" : `its executable (${comm}) is not under the run's clone`
    }
    const end = (pid, list) => {
        const p = Number(pid)
        const child = held.get(p)
        if (child) return child.exitCode === null && child.signalCode === null && child.kill("SIGKILL") ? "" : GONE
        if (!running(p)) return GONE
        const why = unproven(p, list)
        if (why) return why
        try { process.kill(p, "SIGKILL"); return "" } catch { return GONE }
    }
    return {
        /** Every app process the run learned of. */
        pids,
        /** The run learned of an app process, while it is the run's own: `child`, the
         *  ChildProcess, when the run spawned it. Returns the record it keeps for a pid
         *  it holds no handle to (Windows), or null. */
        learn(pid, child) {
            const p = Number(pid)
            pids.add(p)
            if (child && child.pid === p) { held.set(p, child); return null }
            if (!win) return null
            const now = listProcesses([p])?.get(p)
            if (!now) return null
            const rec = { start: now.start, cmd: now.cmd }
            recorded.set(p, rec)
            return rec
        },
        /** Force-stop one, once it is proven the run's app. Returns "" once it is signalled, else why not. */
        end: (pid) => end(pid),
        /** At the run's end (endWorld, or the world's guard at exit), before the
         *  world goes: force-stop any app this run launched, so it holds nothing
         *  open in the world and does not outlive it. A run that ends normally has
         *  quit its last app already; an earlier one a failed step left running
         *  (its step returned before quitting it) is found by its runtime file
         *  under `home`, which is why this runs while the world is still there.
         *  So is a launch cut short before it read that file (macOS; on Windows
         *  only an app the run learned is proven). `current` gets no pass: the
         *  current app may have died in an earlier step. */
        stopAll({ home, current }) {
            const all = new Set(current ? [Number(current)] : [])
            try {
                for (const f of fs.readdirSync(path.join(home, ".magerie", "run"))) if (f.endsWith(".info")) all.add(Number(f.slice(0, -5)))
            } catch { /* no launch yet */ }
            const ask = [...all].filter(p => recorded.has(p) && running(p))
            const list = win && ask.length ? listProcesses(ask) : undefined
            for (const p of all) {
                const why = end(p, list)
                if (!why) log(`golden-path: stopped pid ${p}, an app of this run still running at its end`)
                else if (why !== GONE) log(`golden-path: left pid ${p} running at the run's end: ${why}`)
            }
        },
    }
}
