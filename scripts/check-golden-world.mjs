#!/usr/bin/env node
// check-golden-world.mjs — a golden run never leaves its scratch world behind.
//
// golden-path.mjs works in a world under the temp dir (magerie-golden-*: a
// private HOME and TMPDIR, the harness clone, the saved boards) and removed
// it only in its main try's `finally`. Anything else that ended the run left
// the world: a signal (gtimeout, Ctrl-C, a stopped agent session, the
// normal-prio.sh wrapper stopping its process group; each kills node before
// any `finally`), or a throw in the top-level code between making the world
// and that `try` (the clone, the fixtures). On 2026-10-11 the Mac's TMPDIR
// held 78 worlds (1.3 GB), every run that printed its summary without --keep
// had cleaned up, and the 73 unaccounted for were killed runs.
// scripts/golden-world.mjs makes, guards and sweeps the world now. The
// real-app bench (scripts/bench-app.mjs, `./bench.sh --app`) makes its world
// the same way and is held to the same cases.
//
// This gate fails when:
//   - golden-path.mjs or bench-app.mjs does not make its world with
//     golden-world.mjs (makeWorld, guardWorld, sweepWorlds), or makes one with
//     mkdtemp itself;
//   - golden-path.mjs or bench-app.mjs, failing in its top-level code after the
//     world is made (an app bundle with no Info.plist, macOS), leaves the world;
//   - golden-path.mjs or bench-app.mjs removes its world itself, not through
//     the end() guardWorld() returns (which stops the run's apps first);
//   - a guarded world survives a SIGINT, SIGTERM or SIGHUP to its run, or a
//     throw, or a plain exit; or a guarded --keep world does not survive one;
//   - an app the run left running outlives the run, whether the run ends its
//     world with end() or exits: the apps go before the world that names
//     them;
//   - a world whose run is gone (SIGKILL: nothing in the process runs) is not
//     removed by the next sweep, or the sweep removes a world whose run still
//     runs, a --keep world, or a world with no owner mark (not one of ours);
//   - runApps (golden-path.mjs's apps) force-stops a process that only stands
//     at a pid the run learned, or leaves one of the run's own apps running
//     (#1286 E1, E3, E4).
// The signal cases run a small node child, not the app: no app is launched.
// Run by test.sh alongside the other static gates.

import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { readText } from "./read-text.mjs"
import { placeStandIn } from "./stand-in.mjs"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const MODULE = path.join(ROOT, "scripts", "golden-world.mjs")
const GOLDEN = path.join(ROOT, "scripts", "golden-path.mjs")
const BENCH_APP = path.join(ROOT, "scripts", "bench-app.mjs")
const PREFIX = "magerie-golden-"

const problems = []
// Windows delivers no signal to a child process (see case 3).
const signals = process.platform === "win32" ? [] : ["SIGINT", "SIGTERM", "SIGHUP"]
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const worldsIn = (root) => fs.readdirSync(root).filter(n => n.startsWith(PREFIX)).map(n => path.join(root, n))

// 1. golden-path.mjs and bench-app.mjs make their worlds through the module.
for (const file of [GOLDEN, BENCH_APP]) {
    const rel = path.relative(ROOT, file)
    const src = readText(file)
    for (const name of ["makeWorld", "guardWorld", "sweepWorlds"]) {
        if (!new RegExp(`\\b${name}\\(`).test(src)) problems.push(`${rel}: does not call ${name}() from scripts/golden-world.mjs`)
    }
    if (/mkdtempSync\(/.test(src)) problems.push(`${rel}: makes a world with mkdtempSync itself; use makeWorld() (scripts/golden-world.mjs), which marks it for the sweep`)
    if (/\bremoveWorld\(|\brmSync\(\s*(TMP|WORLD)\b/.test(src)) problems.push(`${rel}: removes its world itself; end it with the end() guardWorld() returns, which stops the run's apps first (an app found by its runtime file under the world is lost once the world is gone)`)
}

// Under worldRoot(), as a run's world is: a child's world under a hidden temp
// dir goes to the system's, where a sweep of this scratch would miss it.
const { worldRoot } = await import(pathToFileURL(MODULE).href)
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(worldRoot(), "check-golden-world-")))
try {
    if (process.platform === "darwin") {
        // An explicit board must exist before the wrapper starts a build.
        const checkBoard = file => spawnSync(process.execPath, [GOLDEN, "--check-args", "--subgraph-fixture", file], { encoding: "utf8" })
        const board = path.join(scratch, "a board.mage")
        const missing = checkBoard(board)
        if (missing.status !== 2 || !missing.stderr.includes("--subgraph-fixture") || !missing.stderr.includes(board)) {
            problems.push(`golden-path.mjs: expected an argument error naming the missing board, got ${missing.status}: ${missing.stderr}`)
        }
        fs.copyFileSync(path.join(ROOT, "js/tests/fixtures/paint-save/pre-m7-board.mage"), board)
        const present = checkBoard(board)
        if (present.status !== 0) problems.push(`golden-path.mjs: refused an existing board: ${present.stderr}`)

        // 2. A top-level failure after the world is made. The bundle has
        // no Info.plist, so harnessApp throws before anything launches.
        const root = path.join(scratch, "throw")
        fs.mkdirSync(root)
        const app = path.join(scratch, "NoPlist.app")
        fs.mkdirSync(path.join(app, "Contents", "Resources", "bin"), { recursive: true })
        fs.writeFileSync(path.join(app, "Contents", "Resources", "bin", "magerie"), "")
        const r = spawnSync(process.execPath, [GOLDEN, "--app", app], { env: { ...process.env, TMPDIR: root + path.sep }, encoding: "utf8", timeout: 60000 })
        const said = `${r.stdout}${r.stderr}`
        if (!/no app bundle at/.test(said)) {
            problems.push(`golden-path.mjs --app <bundle with no Info.plist>: did not fail where this case needs (harnessApp), so the case did not run: exit ${r.status}, ${said.trim().slice(0, 300)}`)
        } else if (worldsIn(root).length) {
            problems.push(`golden-path.mjs: a throw in its top-level code after the world is made left the world: ${worldsIn(root).join(", ")}`)
        }
        // bench-app.mjs: the same bundle as an arm (its own bundle file given,
        // so the arm checks pass and harnessApp is where it fails).
        const benchRoot = path.join(scratch, "throw-bench")
        fs.mkdirSync(benchRoot)
        const bundle = path.join(scratch, "bundle.js")
        fs.writeFileSync(bundle, "")
        const b = spawnSync(process.execPath, [BENCH_APP, "--arm", `x=${app},${bundle}`, "--steps", "agent"], { env: { ...process.env, TMPDIR: benchRoot + path.sep }, encoding: "utf8", timeout: 60000 })
        const benchSaid = `${b.stdout}${b.stderr}`
        if (!/no app bundle at/.test(benchSaid)) {
            problems.push(`bench-app.mjs --arm x=<bundle with no Info.plist>: did not fail where this case needs (harnessApp), so the case did not run: exit ${b.status}, ${benchSaid.trim().slice(0, 300)}`)
        } else if (worldsIn(benchRoot).length) {
            problems.push(`bench-app.mjs: a throw in its top-level code after the world is made left the world: ${worldsIn(benchRoot).join(", ")}`)
        }
    }

    if (!fs.existsSync(MODULE)) {
        problems.push("scripts/golden-world.mjs: missing (it makes, guards and sweeps the golden run's world)")
    } else {
        const { sweepWorlds } = await import(pathToFileURL(MODULE).href)
        // A run: makes a guarded world, prints it, then idles, throws or exits.
        // Its onExit stops the apps the world's run/ names, as golden-path.mjs's
        // stopApps finds them by their runtime files under the world's HOME.
        // "app-end" and "app-exit" start an "app" (a detached node idling),
        // name it in run/, and exit 1 as a failed golden run does: "app-end"
        // through the end() guardWorld returned (golden-path.mjs's `finally`),
        // "app-exit" through the guard alone.
        const CHILD = path.join(scratch, "run.mjs")
        fs.writeFileSync(CHILD, [
            `import { spawn } from "node:child_process"`,
            `import fs from "node:fs"`,
            `import path from "node:path"`,
            `import { makeWorld, guardWorld } from ${JSON.stringify(pathToFileURL(MODULE).href)}`,
            `const keep = process.argv.includes("--keep")`,
            `const world = makeWorld({ keep })`,
            `const runDir = path.join(world, "run")`,
            `const stopApps = () => {`,
            `    let names = []`,
            `    try { names = fs.readdirSync(runDir) } catch { return }`,
            `    for (const n of names) try { process.kill(Number(n.slice(0, -5)), "SIGKILL") } catch { /* gone */ }`,
            `}`,
            `const endWorld = guardWorld(world, { keep, log: () => {}, onExit: stopApps })`,
            `console.log("WORLD " + world)`,
            `const end = process.argv[2]`,
            `if (end === "throw") throw new Error("a top-level throw")`,
            `if (end === "exit") process.exit(0)`,
            `if (end === "app-end" || end === "app-exit") {`,
            `    const app = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" })`,
            `    app.unref()`,
            `    fs.mkdirSync(runDir)`,
            `    fs.writeFileSync(path.join(runDir, app.pid + ".info"), "")`,
            `    console.log("APP " + app.pid)`,
            `    if (end === "app-end") {`,
            `        if (typeof endWorld !== "function") { console.log("NO END"); process.exit(3) }`,
            `        endWorld()`,
            `    }`,
            `    process.exit(1)`,
            `}`,
            `setInterval(() => {}, 1000)`,
        ].join("\n"))

        /** Start a run under `root`; resolves once its world exists. The
         *  child's os.tmpdir() reads TMPDIR on macOS but TEMP / TMP on
         *  Windows: set all three, or a Windows run makes its world in the
         *  real %TEMP% and the sweep below looks in the wrong place. */
        const start = (root, end, extra = []) => new Promise((resolve) => {
            const env = { ...process.env, TMPDIR: root + path.sep, TEMP: root, TMP: root }
            const p = spawn(process.execPath, [CHILD, end, ...extra], { env, stdio: ["ignore", "pipe", "pipe"] })
            let out = ""
            const done = new Promise(r => p.on("exit", (code, signal) => r({ code, signal })))
            p.stdout.on("data", d => {
                out += d
                const m = /WORLD (.+)\n/.exec(out)
                if (m) resolve({ p, world: m[1], done })
            })
            p.stderr.on("data", () => {})
            done.then(() => resolve({ p, world: /WORLD (.+)\n/.exec(out)?.[1] ?? null, done }))
        })
        const fresh = (name) => { const d = path.join(scratch, name); fs.mkdirSync(d); return d }

        // 3. Signals, a throw and a plain exit each remove the world. Windows
        //    delivers no signal to a child: node's kill() there is
        //    TerminateProcess, so no handler runs and the world stays, as
        //    after a SIGKILL. Case 5's sweep is what covers that platform.
        for (const sig of signals) {
            const root = fresh(`sig-${sig}`)
            const run = await start(root, "idle")
            if (!run.world || !fs.existsSync(run.world)) { problems.push(`${sig}: the run made no world, so the case did not run`); continue }
            run.p.kill(sig)
            const end = await run.done
            if (fs.existsSync(run.world)) problems.push(`a guarded world survived a ${sig} to its run (${end.signal ? `killed by ${end.signal}` : `exit ${end.code}`}): the handler did not remove it`)
            else if (end.code !== 128 + os.constants.signals[sig]) problems.push(`${sig}: the run exited ${end.signal ?? end.code}, not ${128 + os.constants.signals[sig]} (128 + the signal, as a shell reports it)`)
        }
        for (const end of ["throw", "exit"]) {
            const root = fresh(`end-${end}`)
            const run = await start(root, end)
            await run.done
            if (!run.world) problems.push(`${end}: the run made no world, so the case did not run`)
            else if (fs.existsSync(run.world)) problems.push(`a guarded world survived a ${end === "throw" ? "top-level throw" : "process.exit"}`)
        }

        // 4. --keep survives a signal, and is never swept.
        {
            const root = fresh("keep")
            const run = await start(root, "idle", ["--keep"])
            run.p.kill("SIGTERM")
            await run.done
            if (!run.world || !fs.existsSync(run.world)) problems.push("--keep: the world did not survive a SIGTERM to its run")
            else {
                sweepWorlds({ root, log: () => {} })
                if (!fs.existsSync(run.world)) problems.push("the sweep removed a --keep world")
            }
        }

        // 5. The sweep: a SIGKILLed run's world goes; a running run's world,
        //    and a world with no owner mark, stay.
        {
            const root = fresh("sweep")
            const killed = await start(root, "idle")
            killed.p.kill("SIGKILL")
            await killed.done
            const live = await start(root, "idle")
            const foreign = path.join(root, `${PREFIX}foreign`)
            fs.mkdirSync(foreign)
            if (!killed.world || !fs.existsSync(killed.world)) problems.push("SIGKILL: the killed run's world is not there to sweep, so the case did not run")
            else {
                const removed = sweepWorlds({ root, log: () => {} })
                if (fs.existsSync(killed.world)) problems.push(`the sweep left the world of a run that is gone (SIGKILL): ${killed.world}`)
                if (!removed.includes(killed.world)) problems.push(`sweepWorlds() did not report the world it removed (got ${JSON.stringify(removed)})`)
            }
            if (live.world && !fs.existsSync(live.world)) problems.push("the sweep removed the world of a run that still runs")
            if (!fs.existsSync(foreign)) problems.push("the sweep removed a magerie-golden-* dir with no owner mark (not a guarded world)")
            live.p.kill("SIGTERM")
            await live.done
        }

        // 6. An app the run left running (a golden step that failed and
        //    returned before quitting it) is stopped when the run ends,
        //    whether the run ends its world itself (end()) or exits: the
        //    apps go before the world that names them.
        const alive = (p) => { try { process.kill(p, 0); return true } catch (e) { return e.code === "EPERM" } }
        for (const end of ["app-end", "app-exit"]) {
            const root = fresh(end)
            const env = { ...process.env, TMPDIR: root + path.sep, TEMP: root, TMP: root }
            const r = spawnSync(process.execPath, [CHILD, end], { env, encoding: "utf8", timeout: 30000 })
            const world = /WORLD (.+)\n/.exec(r.stdout)?.[1]
            const app = Number(/APP (\d+)\n/.exec(r.stdout)?.[1])
            const how = end === "app-end" ? "ended its world with end()" : "exited"
            if (/NO END/.test(r.stdout)) { problems.push("guardWorld() returns no end(): a run that ends its world itself cannot stop its apps first"); continue }
            if (!world || !(app > 0)) { problems.push(`${end}: the run started no app, so the case did not run: exit ${r.status}, ${`${r.stdout}${r.stderr}`.trim().slice(0, 300)}`); continue }
            let gone = false
            for (let i = 0; i < 40 && !(gone = !alive(app)); i++) await sleep(50)
            if (!gone) {
                problems.push(`an app the run left running outlived the run (pid ${app}; the run ${how}): its apps must be stopped before the world that names them is removed`)
                try { process.kill(app, "SIGKILL") } catch { /* gone */ }
            }
            if (fs.existsSync(world)) problems.push(`${end}: the world survived the run (it ${how})`)
            if (r.status !== 1) problems.push(`${end}: the run exited ${r.status ?? r.signal}, not 1`)
        }

        // 7. A force-stop reaches only the run's own app (#1286 E1, E3, E4). A pid
        //    the run learned can name a later process by the time it is stopped:
        //    Windows hands an exited pid on at once, and a hung quit's last alive
        //    look comes seconds before its kill. Strangers (plain node processes
        //    of this check's, as a later process at the pid reads) stand at pids
        //    the run learned: one end() is asked to stop (a quit, the headless
        //    step), one the current app at the run's end, one a runtime file
        //    names. Each must survive. The run's own apps (run from its clone;
        //    on Windows, learned while they were its own) and one it spawned and
        //    holds must still stop, so a stop that spares everyone is red too. A
        //    stranger's Windows record is planted a day older: the process that
        //    held its pid when the run learned it. The Windows proof (a record)
        //    runs on every platform too, through ps where there is no CIM, so a
        //    Mac gate catches a break in it before a PC run.
        const { runApps } = await import(pathToFileURL(MODULE).href)
        for (const platform of [...new Set([process.platform, "win32"])]) {
            const as = platform === process.platform ? "" : "the Windows proof, run here: "
            const clone = path.join(scratch, `Clone-${platform}.app`)
            // Windows appends .exe to a launch path with no extension.
            const cloneExe = path.join(clone, "Contents", "MacOS", process.platform === "win32" ? "Magerie.exe" : "Magerie")
            // A stand-in built for the clone, not node: node at a new path costs syspolicyd gigabytes a launch (#1291).
            const standIn = placeStandIn(cloneExe)
            const home = path.join(scratch, `apps-home-${platform}`)
            const runDir = path.join(home, ".magerie", "run")
            fs.mkdirSync(runDir, { recursive: true })
            const idle = (exe, args = ["-e", "setInterval(() => {}, 1000)"]) => spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: true })
            const own = { "an app end() stops": idle(standIn.exe, standIn.args), "the current app at the run's end": idle(standIn.exe, standIn.args), "an app a runtime file names": idle(standIn.exe, standIn.args), "an app the run spawned and holds": idle(process.execPath) }
            const strangers = { "the pid end() is asked to stop": idle(process.execPath), "the current app's pid": idle(process.execPath), "a pid a runtime file names": idle(process.execPath) }
            const up = (c) => c.exitCode === null && c.signalCode === null
            const said = []
            try {
                await sleep(300)
                const apps = runApps({ app: clone, platform, log: (l) => said.push(l) })
                for (const [k, c] of Object.entries(own)) apps.learn(c.pid, k === "an app the run spawned and holds" ? c : undefined)
                for (const c of Object.values(strangers)) {
                    const rec = apps.learn(c.pid)
                    if (rec && typeof rec.start === "number") rec.start -= 24 * 3600 * 1000
                }
                const told = {
                    "an app end() stops": apps.end(own["an app end() stops"].pid),
                    "an app the run spawned and holds": apps.end(own["an app the run spawned and holds"].pid),
                    "the pid end() is asked to stop": apps.end(strangers["the pid end() is asked to stop"].pid),
                }
                fs.writeFileSync(path.join(runDir, `${own["an app a runtime file names"].pid}.info`), "")
                fs.writeFileSync(path.join(runDir, `${strangers["a pid a runtime file names"].pid}.info`), "")
                apps.stopAll({ home, current: own["the current app at the run's end"].pid })
                apps.stopAll({ home, current: strangers["the current app's pid"].pid })
                for (let i = 0; i < 40 && Object.values(own).some(up); i++) await sleep(50)
                await sleep(200)
                for (const [k, c] of Object.entries(strangers)) {
                    if (!up(c)) problems.push(`${as}runApps stopped pid ${c.pid}, a stranger at ${k}, which the run learned (${c.signalCode ?? `exit ${c.exitCode}`}${told[k] !== undefined ? `, end() said "${told[k]}"` : ""}): a learned pid can be a later process's, so a stop must prove the app is the run's first`)
                }
                for (const [k, c] of Object.entries(own)) {
                    if (up(c)) problems.push(`${as}runApps left ${k} (pid ${c.pid}) running${told[k] ? `: end() said "${told[k]}"` : ""}${said.length ? `; it said: ${said.join(" | ")}` : ""}`)
                }
            } finally {
                for (const c of [...Object.values(own), ...Object.values(strangers)]) if (up(c)) c.kill("SIGKILL")
            }
        }
    }
} finally {
    fs.rmSync(scratch, { recursive: true, force: true })
}

if (problems.length) {
    console.log(`check-golden-world: ${problems.length} problem(s)\n`)
    for (const p of problems) console.log(`  - ${p}`)
    console.log("\nFix: make the world with makeWorld(), guard it with guardWorld() right after, end it with the end() guardWorld() returns (it stops the run's apps, then removes the world), and sweep at start (scripts/golden-world.mjs).")
    process.exit(1)
}
console.log(`check-golden-world: OK (the world is removed on ${signals.length ? "a signal, " : ""}a throw and an exit, a run's apps stopped before it; --keep stays; a killed run's world is swept${signals.length ? "" : "; signal cases skipped: Windows has no POSIX signals"})`)
