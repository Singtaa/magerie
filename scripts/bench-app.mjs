#!/usr/bin/env node
// bench-app.mjs — the real-app timing harness (`./bench.sh --app`, #822 item 16).
//
// Times what a person and an agent do on a ~160-node board in the REAL app:
// single agent edits (graph_action through the agent server's /cli endpoint)
// and, on dev builds, hand gestures through the ui verbs (drag, F2 rename,
// Tab add, a [ / ] brush-size press). Each call is timed from outside, so a number is the whole round
// trip a client sees.
//
//   ./bench.sh --app [--arm NAME=path/to/Magerie.app[,bundle.js]]... [--rounds N]
//                    [--steps agent,hand] [--reps N] [--profile] [--keep] [--out FILE]
//                    [--board FILE.mage [--render-profile]]
//
// --board (#917, #960): instead of growing the 160-node board, each launch
// OPENS this file (a real board: scripts/tile-board.mjs makes a large one
// from fixtures/steam-showcase.mage), and the steps are the board's:
//   "board open: first frame": the board's mount (NodeGraph's own
//     "[Board] mounted" line: render + commit, JS) plus the layout phase of
//     the first Update after it (Yoga, text measure) and that frame's render,
//     read off the
//     app's spike log (MAGERIE_UPDATE_SPIKE_US=1000: one [UPDATE-SPIKE] line
//     per Update and one [RENDER-SPIKE] per frame render over 1 ms). With a
//     skeleton mount (#917) the mount is the placeholders', and "every node
//     painted" is the "[Board] hydrated" line (first body call to the last
//     batch) plus the layout and render of the frame that batch lands in;
//     without one it is the first frame.
//   "board param commit": --reps committed setParams on a Blur (radius), each
//     timed outside like an agent edit AND read off the app's log: the
//     board's "[Board] commit" line (the history apply and every render it
//     runs, JS, with how many NodeGraph and slot renders), then the Update
//     that ran it, its layout and the frame's render. The commit's later
//     frames (the pipeline re-executing, previews) are summed apart.
// --render-profile (#1116, with --board): the app runs with
//   MAGERIE_RENDER_PROFILE=1, and each commit adds a "render profile" line:
//   its frame's [RENDER-PROFILE] line (the phases, each element kind's self
//   time and count, the batch flushes by type; src/core/renderer/RenderProfile.h).
//   The profile reads the clock twice per element, so its run is for where a
//   frame goes; time a fix on a run without it.
//
// Arms. With no --arm, one arm: build/Magerie.app running js/dist/bundle.js.
// An --arm runs its own Contents/Resources/bundle.js unless a bundle is given
// (a js/dist bundle on an older binary can call bindings it does not have).
// Several arms are interleaved, A B A B ... for --rounds rounds, each launch
// fresh, so load and battery drift fall on every arm alike; the summary is
// per-step medians per arm and the ratio to the first arm. That ratio is the
// comparison: there is no baseline file, since the absolute numbers belong to
// the machine's state that night.
//
// Each launch: the harness clone (scripts/harness-app.mjs, its own bundle id,
// so the real preferences are never written) in a private HOME and TMPDIR under
// one scratch world (scripts/golden-world.mjs: removed however the run ends,
// swept if it was killed). `open -g -n` with MAGERIE_BACKGROUND=1 (never takes
// focus), MAGERIE_DEV_UI=1 (the ui verbs; a release build ignores it) and
// MAGERIE_MUTE_OUTPUT=1. App Nap is off: a background Magerie drops to pri 4
// about a minute in and every timing doubles (#793's A/B). Builds since #820
// hold an activity for MAGERIE_BACKGROUND, and every launch also passes
// -NSAppSleepDisabled YES (the argument domain: process-scoped, writes
// nothing), which covers an older arm too.
//
// Every timed step is one JSON line carrying the arm (name, app, version,
// bundle) and the machine's state right after it: the app's pri/nice, power
// source and battery, loadavg, the frontmost pid, screen lock and other
// Magerie processes. The summary flags a step measured off the normal band
// (pri under 31), on battery or with the screen locked.
//
// Outside load (#822 item 26): a background `top -l 0 -s 1` samples every
// process each second, and each step's line carries the newest sample's
// outside CPU: every process but the app, this bench, its own short-lived
// children (ps, pmset, ioreg) and the sampler. WindowServer and kernel_task
// are listed but not counted (the app's own frames and GPU work load them). A step is contaminated when that
// outside CPU sums to BENCH_APP_OUTSIDE_CPU (default 100, one core) or more:
// the sum, not the top process, because the incidents it exists for were
// several processes at once (tsc + eslint + a bundle build), and one core's
// worth is already a busy machine (an idle Mac sums to tens of percent).
// The summary counts contaminated steps per arm. A flag that is Spotlight,
// backupd or softwareupdate is real outside load as well: re-take the arm,
// never raise the threshold to make it go away. The sampler itself costs a
// few percent of a core, fine beside step timings; an idle-power measurement
// must sample sparsely instead (once per window, or ps at its edges).
//
// Battery floor: no launch starts at or under 20% (BENCH_APP_BATTERY_FLOOR);
// the run stops and prints what finished. Nobody is asked to plug in.
// BENCH_APP_FAKE_BATTERY=<n> stands in for the battery reading (the floor's
// own check); BENCH_APP_SABOTAGE_SELF=app|sampler counts that process as outside
// load, so the self-exclusion check must fail (its own red). Both test-only. macOS only: Windows has no App Nap, and its drives differ.
// Stops only its own app, by PID, after reading its command.

import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { harnessApp, appExecutable } from "./harness-app.mjs"
import { guardWorld, makeWorld, sweepWorlds } from "./golden-world.mjs"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const argv = process.argv.slice(2)
const flag = (name) => argv.includes(name)
const values = (name) => argv.flatMap((a, i) => (a === name && i + 1 < argv.length ? [argv[i + 1]] : []))
const value = (name, dflt) => values(name).pop() ?? dflt

const known = new Set(["--arm", "--rounds", "--steps", "--reps", "--out", "--profile", "--keep", "--board", "--render-profile"])
for (let i = 0; i < argv.length; i++) {
    if (!known.has(argv[i])) { console.error(`bench-app: unknown argument ${argv[i]}`); process.exit(2) }
    if (["--arm", "--rounds", "--steps", "--reps", "--out", "--board"].includes(argv[i])) i++
}
if (process.platform !== "darwin") { console.error("bench-app: macOS only (Windows has no App Nap; its drives differ)"); process.exit(2) }

const ROUNDS = Number(value("--rounds", "1"))
const REPS = Number(value("--reps", "12"))
const STEPS = new Set(value("--steps", "agent,hand").split(",").filter(Boolean))
const PROFILE = flag("--profile")
const KEEP = flag("--keep")
const OUT = value("--out", null)
const BOARD = value("--board", null) ? path.resolve(value("--board", null)) : null
if (BOARD && !fs.existsSync(BOARD)) { console.error(`bench-app: no board file at ${BOARD}`); process.exit(2) }
const RENDER_PROFILE = flag("--render-profile")
if (RENDER_PROFILE && !BOARD) { console.error("bench-app: --render-profile goes with --board"); process.exit(2) }
const FLOOR = Number(process.env.BENCH_APP_BATTERY_FLOOR ?? "20")
const OUTSIDE_LIMIT = Number(process.env.BENCH_APP_OUTSIDE_CPU ?? "100")
// Test-only: drop one self-exclusion ("app" or "sampler") to prove the summary's check fails.
const SABOTAGE = process.env.BENCH_APP_SABOTAGE_SELF ?? ""
for (const s of STEPS) if (!["agent", "hand"].includes(s)) { console.error(`bench-app: unknown step group ${s} (agent, hand)`); process.exit(2) }
if (!(ROUNDS >= 1) || !(REPS >= 1)) { console.error("bench-app: --rounds and --reps take a number >= 1"); process.exit(2) }

const sh = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() } catch { return "?" } }
const plistGet = (app, key) => sh("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, path.join(app, "Contents", "Info.plist")])
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
async function waitFor(fn, ms) {
    const end = Date.now() + ms
    while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(150) }
    return null
}

// Arms, checked before anything launches
const specs = values("--arm")
const arms = (specs.length ? specs : [`build=${path.join(ROOT, "build", "Magerie.app")},${path.join(ROOT, "js", "dist", "bundle.js")}`]).map((spec) => {
    const eq = spec.indexOf("=")
    if (eq < 1) { console.error(`bench-app: --arm takes NAME=path/to/App.app[,bundle.js], got ${spec}`); process.exit(2) }
    const [app, bundle] = spec.slice(eq + 1).split(",")
    return { name: spec.slice(0, eq), app: path.resolve(app), bundle: path.resolve(bundle ?? path.join(app, "Contents", "Resources", "bundle.js")) }
})
if (new Set(arms.map(a => a.name)).size !== arms.length) { console.error("bench-app: two arms share a name"); process.exit(2) }
for (const arm of arms) {
    if (!fs.existsSync(arm.app)) { console.error(`bench-app: arm ${arm.name}: no app at ${arm.app}`); process.exit(2) }
    if (!fs.existsSync(arm.bundle)) { console.error(`bench-app: arm ${arm.name}: no bundle at ${arm.bundle}`); process.exit(2) }
    // The ui verbs exist only in a dev build (com.magerie.app.dev): refuse now, not halfway through.
    if (STEPS.has("hand") && fs.existsSync(path.join(arm.app, "Contents", "Info.plist")) && !plistGet(arm.app, "CFBundleIdentifier").endsWith(".dev")) {
        console.error(`bench-app: arm ${arm.name} is not a dev build (${plistGet(arm.app, "CFBundleIdentifier")}): --steps hand needs the ui verbs; use --steps agent`)
        process.exit(2)
    }
}

// The scratch world, and stopping what this run started
const log = (m) => console.log(m.replace(/^golden-path:/, "bench-app:"))
let appPid = 0, appPrefix = null
let sampler = null
function stopSampler() {
    if (sampler && sampler.exitCode === null) { try { sampler.kill("SIGTERM") } catch { /* gone */ } }
}
function stopApp() {
    if (!appPid) return
    const comm = sh("ps", ["-o", "comm=", "-p", String(appPid)])
    if (comm !== "?" && comm !== "" && appPrefix && comm.startsWith(appPrefix)) {
        try { process.kill(appPid, "SIGKILL") } catch { /* gone */ }
    } else if (comm !== "?" && comm !== "") {
        console.log(`bench-app: not stopping ${appPid}: its command is ${comm}`)
    }
    appPid = 0
}
sweepWorlds({ log })
const WORLD = makeWorld({ keep: KEEP })
guardWorld(WORLD, { keep: KEEP, onExit: () => { stopApp(); stopSampler() }, log })
if (KEEP) console.log(`bench-app: world kept at ${WORLD}`)

// One clone per arm. A notarized source's seal breaks when harness-app edits
// the clone's Info.plist (or a bundle replaces its own), and macOS kills it at
// launch (exit 137): re-sign the clone ad hoc then, never the source.
for (const arm of arms) {
    const dir = path.join(WORLD, `arm-${arm.name}`)
    fs.mkdirSync(dir, { recursive: true })
    arm.clone = harnessApp(arm.app, dir)
    // The bundle first: it is a sealed resource, so the signature check comes after it.
    fs.copyFileSync(arm.bundle, path.join(arm.clone, "Contents", "Resources", "bundle.js"))
    const sourceSealed = sh("codesign", ["--verify", "--deep", arm.app]) !== "?"
    if (sourceSealed && sh("codesign", ["--verify", "--deep", arm.clone]) === "?") {
        execFileSync("codesign", ["--force", "--deep", "-s", "-", arm.clone], { stdio: "ignore" })
    }
    arm.version = plistGet(arm.app, "CFBundleShortVersionString")
    arm.exe = appExecutable(arm.clone)
    console.log(`arm ${arm.name}: ${arm.app} (${arm.version}), bundle ${arm.bundle}`)
}

// Outside load: the newest complete top sample
// top's first sample has no CPU deltas, so it is dropped. Into a pipe top block-buffers, so its
// samples arrived 2-3 s late (found by the burner proof): it runs under script(1), whose pty makes it
// flush every line, and each sample is dated by top's own timestamp line, not by when it arrived.
let latest = null, samples = 0
const selfPids = [process.pid]   // + each launch's app pid; the sampler and the bench's children are excluded by ppid
{
    sampler = spawn("script", ["-q", "/dev/null", "top", "-l", "0", "-s", "1", "-o", "cpu", "-n", "15", "-stats", "pid,ppid,cpu,command"], { stdio: ["ignore", "pipe", "ignore"] })
    // A sample is published as soon as its chunk ends (top writes one sample per write), not when
    // the next sample's header arrives a second later.
    let buf = "", block = null, blockStamp = 0, published = true
    const publish = () => { if (block && block.length && !published) { published = true; samples++; if (samples > 1) latest = { at: blockStamp || Date.now(), procs: block } } }
    sampler.stdout.on("data", (d) => {
        buf += d
        let nl
        while ((nl = buf.indexOf("\n")) >= 0) {
            const l = buf.slice(0, nl).trim()
            buf = buf.slice(nl + 1)
            const ts = l.match(/^(\d{4})\/(\d\d)\/(\d\d) (\d\d):(\d\d):(\d\d)$/)
            // A sample is "Processes: ..." then its timestamp line, then the rows.
            if (ts) { blockStamp = new Date(+ts[1], +ts[2] - 1, +ts[3], +ts[4], +ts[5], +ts[6]).getTime(); continue }
            // (The first header arrives behind the pty's ^D and backspaces, so match it anywhere in the line.)
            if (l.includes("Processes:")) { publish(); block = []; blockStamp = 0; published = false; continue }
            const m = l.match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(.+)$/)
            if (m && block) block.push({ pid: Number(m[1]), ppid: Number(m[2]), cpu: Number(m[3]), command: m[4].trim() })
        }
        publish()
    })
}
function outside() {
    if (!latest) return { cpu: null, top: "no sample yet", contaminated: false }
    // The sampler is script(1) with top as its child.
    const own = new Set([process.pid, ...(SABOTAGE === "sampler" ? [] : [sampler.pid]), ...(SABOTAGE === "app" ? [] : [appPid])])
    const isSampler = (x) => SABOTAGE !== "sampler" && x.ppid === sampler.pid
    const procs = latest.procs.filter(x => !own.has(x.pid) && x.ppid !== process.pid && !isSampler(x) && x.cpu > 0)
    // WindowServer and kernel_task rise with the app's own frames and GPU work: listed, not counted.
    const counted = procs.filter(x => x.command !== "WindowServer" && x.command !== "kernel_task")
    const cpu = Math.round(counted.reduce((t, x) => t + x.cpu, 0) * 10) / 10
    const fmt = (list) => list.slice(0, 3).map(x => `${x.pid} ${x.command} ${x.cpu}%`).join(", ")
    return {
        cpu,
        top: fmt(procs),
        counted: fmt(counted),
        countedProcs: counted.map(x => [x.pid, x.ppid, x.command]),
        contaminated: cpu >= OUTSIDE_LIMIT,
        ageMs: Date.now() - latest.at,
    }
}

// Machine state, after every timed step
const battery = () => {
    if (process.env.BENCH_APP_FAKE_BATTERY) return { pct: Number(process.env.BENCH_APP_FAKE_BATTERY), source: "fake" }
    const b = sh("pmset", ["-g", "batt"])
    return { pct: Number((b.match(/(\d+)%/) ?? [])[1] ?? NaN), source: (b.match(/'([^']+)'/) ?? [])[1] ?? "?" }
}
function machine() {
    const b = battery()
    const front = sh("lsappinfo", ["info", "-only", "pid", sh("lsappinfo", ["front"])]).match(/\d+/)?.[0] ?? "?"
    const others = sh("ps", ["-axo", "pid=,comm="]).split("\n").filter(l => /\/Contents\/MacOS\/Magerie$/.test(l) && !l.trim().startsWith(`${appPid} `)).length
    return {
        pri: sh("ps", ["-o", "pri=,nice=", "-p", String(appPid)]).replace(/\s+/g, "/"),
        power: `${b.source} ${b.pct}%`,
        load: sh("sysctl", ["-n", "vm.loadavg"]).replace(/[{}]/g, "").trim(),
        frontmost: front === String(appPid) ? "app" : front,
        screen: /CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(sh("ioreg", ["-n", "Root", "-d1", "-a"])) ? "locked" : "unlocked",
        otherMagerie: others,
        outside: outside(),
    }
}

// One launch of one arm
const lines = []
function emit(line) {
    lines.push(line)
    console.log(JSON.stringify(line))
}

async function launch(arm, round) {
    const dir = path.join(WORLD, `r${round}-${arm.name}`)
    const HOME = path.join(dir, "home"), TMP = path.join(dir, "tmp") + path.sep, LOG = path.join(dir, "app.log")
    fs.mkdirSync(HOME, { recursive: true }); fs.mkdirSync(TMP, { recursive: true })
    appPrefix = arm.clone + path.sep
    execFileSync("open", ["-g", "-n", "-a", arm.clone,
        "--env", "MAGERIE_BACKGROUND=1", "--env", "MAGERIE_DEV_UI=1", "--env", "MAGERIE_MUTE_OUTPUT=1",
        "--env", `HOME=${HOME}`, "--env", `TMPDIR=${TMP}`,
        ...(BOARD ? ["--env", "MAGERIE_UPDATE_SPIKE_US=1000"] : []),
        ...(RENDER_PROFILE ? ["--env", "MAGERIE_RENDER_PROFILE=1"] : []),
        ...(PROFILE ? ["--env", `MAGERIE_JS_PROFILE=${path.join(dir, "js-profile.txt")}`, "--env", "MAGERIE_JS_PROFILE_US=500"] : []),
        "--stdout", LOG, "--stderr", LOG,
        ...(BOARD ? [BOARD] : []),
        "--args", "-NSAppSleepDisabled", "YES", "-ApplePersistenceIgnoreState", "YES"])
    const runDir = path.join(HOME, ".magerie", "run")
    const info = await waitFor(() => fs.existsSync(runDir) && fs.readdirSync(runDir).find(f => f.endsWith(".info") && /^url=/m.test(fs.readFileSync(path.join(runDir, f), "utf8"))), 40000)
    if (!info) throw new Error(`arm ${arm.name}: the agent server never came up (no runtime file in 40 s; ${LOG})`)
    appPid = Number(info.slice(0, -5))
    const fields = Object.fromEntries(fs.readFileSync(path.join(runDir, info), "utf8").split("\n").filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]))
    const CLI = fields.url.replace(/\/mcp$/, "/cli")
    const token = fs.readFileSync(path.join(HOME, ".magerie", "mcp-token"), "utf8").trim()
    const tag = { arm: arm.name, round, version: fields.version ?? arm.version, app: arm.app, bundle: arm.bundle }
    selfPids.push(appPid)

    async function cli(op) {
        const t0 = performance.now()
        const res = await fetch(CLI, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(op) })
        const text = await res.text()
        return { status: res.status, text, ms: performance.now() - t0 }
    }
    const ui = (...a) => ({ op: "ui", argv: a.map(String) })
    async function timed(label, op) {
        const r = await cli(op)
        const line = { ...tag, label, t: Date.now(), status: r.status, ms: Math.round(r.ms * 10) / 10, ...machine() }
        if (r.status !== 200) line.text = r.text.slice(0, 160)
        emit(line)
        return r
    }
    const state = (phase) => console.log(JSON.stringify({ ...tag, state: phase, at: new Date().toTimeString().slice(0, 8), ...machine() }))

    if (!(await waitFor(async () => { try { return (await cli({ op: "board" })).status === 200 } catch { return false } }, 30000))) {
        throw new Error(`arm ${arm.name}: the board never answered (${LOG})`)
    }
    state("ready")
    if (BOARD) {
        await boardSteps({ cli, timed, state, emit, tag, LOG })
        state("end")
        stopApp()
        await sleep(1000)
        return
    }

    // A 160-node board (40 each of math / noise / solidColor / noise), as #793 measured.
    const ids = []
    let row = 0
    for (const [type, n] of [["math", 40], ["noise", 40], ["solidColor", 40], ["noise", 40]]) {
        const actions = []
        for (let i = 0; i < n; i++) actions.push({ action: "addNode", type, position: { x: (i % 10) * 240, y: row * 200 + Math.floor(i / 10) * 200 } })
        row += Math.ceil(n / 10) + 1
        const r = await cli({ op: "call", tool: "graph_action", args: { actions } })
        try { for (const x of JSON.parse(r.text).results) if (x.id) ids.push(x.id) } catch { /* reported below */ }
        await sleep(1500)
    }
    if (ids.length < 100) throw new Error(`arm ${arm.name}: the board grew to ${ids.length} nodes, not 160`)
    await sleep(3000)
    state("board grown")

    // Floors: the server round trip alone, an empty graph_action, and (hand)
    // one input event that does nothing plus the flush and frame each ui verb pays.
    for (let i = 0; i < REPS; i++) { await timed("floor tools", { op: "tools" }); await sleep(150) }
    for (let i = 0; i < REPS; i++) { await timed("floor graph_action []", { op: "call", tool: "graph_action", args: { actions: [] } }); await sleep(150) }
    if (STEPS.has("hand")) for (let i = 0; i < REPS; i++) { await timed("floor ui key Shift", ui("key", "Shift")); await sleep(150) }

    if (STEPS.has("agent")) {
        for (let i = 0; i < REPS; i++) { await timed("agent addNode", { op: "call", tool: "graph_action", args: { actions: [{ action: "addNode", type: "math", position: { x: 3000 + (i % 6) * 240, y: 200 + Math.floor(i / 6) * 200 } }] } }); await sleep(700) }
        for (let i = 0; i < REPS; i++) { await timed("agent moveNodes", { op: "call", tool: "graph_action", args: { actions: [{ action: "moveNodes", positions: [{ nodeId: ids[(i * 37) % ids.length], x: 3200 + i * 50, y: -600 - i * 40 }] }] } }); await sleep(700) }
        for (let i = 0; i < REPS; i++) { await timed("agent renameNode", { op: "call", tool: "graph_action", args: { actions: [{ action: "renameNode", nodeId: ids[(i * 53 + 7) % ids.length], label: `agent ${i}` }] } }); await sleep(700) }
    }

    if (STEPS.has("hand")) {
        // Nodes whose title is on screen, uncovered and clear of the board's edges.
        const gm = (await cli(ui("element", "node-graph"))).text.match(/rect (-?\d+),(-?\d+) (\d+)x(\d+)/)
        const G = gm ? { x: +gm[1], y: +gm[2], w: +gm[3], h: +gm[4] } : null
        const onScreen = []
        for (const id of ids) {
            if (onScreen.length >= REPS) break
            const t = (await cli(ui("element", `node-title-${id}`))).text
            const m = t.match(/rect (-?\d+),(-?\d+) (\d+)x(\d+)/)
            if (!m || /covered/.test(t) || !/visible true/.test(t)) continue
            const r = { x: +m[1], y: +m[2], w: +m[3], h: +m[4] }
            if (G && (r.x < G.x + 20 || r.y < G.y + 20 || r.x + r.w > G.x + G.w - 140 || r.y + r.h > G.y + G.h - 80)) continue
            onScreen.push(id)
        }
        if (!onScreen.length) throw new Error(`arm ${arm.name}: no node title on screen to drive by hand`)
        await sleep(1500)
        // Drag by the title: down, 10 moves, up (the release commits one moveNodes).
        for (const id of onScreen) { await timed("hand drag (10 moves + release)", ui("drag", `node-title-${id}`, 40, 20)); await sleep(700) }
        // Rename: select (untimed), F2 opens the editor, type, Enter commits.
        for (let i = 0; i < onScreen.length; i++) {
            await cli(ui("click", `node-title-${onScreen[i]}`)); await sleep(300)
            await timed("hand rename: F2 (open editor)", ui("key", "F2")); await sleep(300)
            await cli({ op: "call", tool: "ui_type", args: { text: `hand ${i}` } }); await sleep(300)
            await timed("hand rename: Enter (commit)", ui("key", "Enter")); await sleep(700)
        }
        // Add from the menu: focus the board on an empty spot, Tab, type, Enter adds the top hit.
        for (let i = 0; i < REPS; i++) {
            await cli(ui("key", "Escape")); await sleep(200)
            for (const [ox, oy] of [[560, 360], [-560, 360], [560, -300], [0, 370], [-560, -300]]) {
                if ((await cli({ op: "call", tool: "ui_click", args: { testId: "node-graph", offsetX: ox, offsetY: oy } })).status === 200) break
            }
            await sleep(300)
            await timed("hand add: Tab (open menu)", ui("key", "Tab")); await sleep(400)
            await cli({ op: "call", tool: "ui_type", args: { testId: "omni-search", text: "math" } }); await sleep(400)
            await timed("hand add: Enter (add node)", ui("key", "Enter")); await sleep(900)
        }
        // Brush size (#912): the brush tool on (a Brush node gives it a
        // preset), the board focused, then ] and [ through the key path, the
        // way a held key repeats. Each press re-rendered the whole board.
        await cli({ op: "call", tool: "graph_action", args: { actions: [{ action: "addNode", type: "brush", position: { x: 3000, y: -900 } }] } })
        await sleep(1500)
        await cli(ui("key", "Escape")); await sleep(200)
        await cli({ op: "call", tool: "ui_click", args: { testId: "node-graph", offsetX: 560, offsetY: 360 } }); await sleep(300)
        await cli({ op: "call", tool: "ui_key", args: { key: "b", code: "KeyB" } }); await sleep(800)
        const readout = async () => (await cli(ui("element", "size-slider-value"))).text
        const sizeBefore = await readout()
        if (!/visible true/.test(sizeBefore)) throw new Error(`arm ${arm.name}: the brush tool did not come on (size readout: ${sizeBefore.slice(0, 160)})`)
        for (let i = 0; i < REPS; i++) { await timed("hand brush size: ]", { op: "call", tool: "ui_key", args: { key: "]", code: "BracketRight" } }); await sleep(150) }
        const sizeAfter = await readout()
        if (sizeAfter === sizeBefore) throw new Error(`arm ${arm.name}: ] did not change the brush size (${sizeAfter.slice(0, 160)})`)
        for (let i = 0; i < REPS; i++) { await timed("hand brush size: [", { op: "call", tool: "ui_key", args: { key: "[", code: "BracketLeft" } }); await sleep(150) }
    }
    state("end")
    stopApp()
    await sleep(1000)
}

// --board: the open and committed param changes, read off the spike log
const SPIKE = /\[UPDATE-SPIKE\] total=(\d+)us\s+(.*)$/
const RENDER = /\[RENDER-SPIKE\] render=(\d+)us/
/** Each Update over 1 ms (its phases, ms) and the render that followed it. */
function frames(text) {
    const out = []
    for (const line of text.split("\n")) {
        const u = line.match(SPIKE)
        if (u) {
            const phases = Object.fromEntries([...u[2].matchAll(/(\w+)=(\d+)/g)].map(m => [m[1], Number(m[2]) / 1000]))
            out.push({ update: Number(u[1]) / 1000, phases, render: 0 })
            continue
        }
        const r = line.match(RENDER)
        if (r) {
            // A render follows its Update; a render over 1 ms after a quiet Update stands alone.
            const last = out[out.length - 1]
            if (last && !last.render) last.render = Number(r[1]) / 1000
            else out.push({ update: 0, phases: {}, render: Number(r[1]) / 1000 })
        }
    }
    return out
}
const r1 = (x) => Math.round(x * 10) / 10
const top = (phases) => Object.entries(phases).filter(([, v]) => v >= 0.5).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${r1(v)}`).join(", ")
async function boardSteps({ cli, timed, state, emit, tag, LOG }) {
    const want = (() => { try { return JSON.parse(execFileSync("sqlite3", [BOARD, "SELECT json FROM manifest"], { encoding: "utf8", maxBuffer: 1 << 28 })).graph.nodes } catch { return null } })()
    if (!want) throw new Error(`board: cannot read the nodes of ${BOARD} (sqlite3)`)
    const nodeCount = async () => {
        const t = (await cli({ op: "board" })).text
        const at = t.indexOf("\n", t.indexOf("# graph "))
        try { return JSON.parse(t.slice(at + 1)).nodes?.length ?? 0 } catch { return 0 }
    }
    const up = await waitFor(async () => (await nodeCount()) >= want.length, 60000)
    if (!up) throw new Error(`board: the board never showed ${want.length} nodes (${LOG})`)
    await sleep(4000)   // the open's executes settle
    const log = fs.readFileSync(LOG, "utf8")
    const mounts = [...log.matchAll(/\[Board\] mounted (\d+) nodes: (\d+) ms/g)].filter(m => Number(m[1]) === want.length)
    if (!mounts.length) throw new Error(`board: no "[Board] mounted ${want.length} nodes" line in ${LOG}`)
    const mount = mounts[mounts.length - 1]
    const after = frames(log.slice(mount.index))
    const first = after[0] ?? { update: 0, render: 0, phases: {} }
    const mountMs = Number(mount[2])
    // The Update's other phases are not the board's: its microtask checkpoint
    // (cursorBlink) can hold the open's own continuation, the mount included.
    const layoutMs = first.phases.layout ?? 0
    emit({ ...tag, ...machine(), label: "board open: first frame (mount + layout + render)", t: Date.now(), status: 200, ms: r1(mountMs + layoutMs + first.render), nodes: want.length,
        detail: `mount ${mountMs}, layout ${r1(layoutMs)}, render ${r1(first.render)}; that Update ${r1(first.update)} (${top(first.phases)})` })
    emit({ ...tag, ...machine(), label: "board open: mount (render + commit, JS)", t: Date.now(), status: 200, ms: mountMs })
    // A skeleton mount (#917): the placeholders were the first frame; every
    // node is painted by the frame its last batch lands in. Without one, that
    // is the first frame.
    const hyd = log.slice(mount.index).match(/\[Board\] hydrated (\d+) nodes: (\d+) ms over (\d+) frames(?: \(([^)]*)\))?/)
    const last = hyd ? frames(log.slice(mount.index + hyd.index))[0] ?? { phases: {}, render: 0 } : first
    const paintedMs = (hyd ? Number(hyd[2]) : mountMs) + (last.phases.layout ?? 0) + last.render
    emit({ ...tag, ...machine(), label: "board open: every node painted (JS clock + that frame's layout + render)", t: Date.now(), status: 200, ms: r1(paintedMs),
        detail: hyd ? `${hyd[3]} batches${hyd[4] ? ` [${hyd[4]}]` : ""}; last batch at ${hyd[2]}, layout ${r1(last.phases.layout ?? 0)}, render ${r1(last.render)}` : "one mount" })
    emit({ ...tag, ...machine(), label: "board open: first layout", t: Date.now(), status: 200, ms: r1(layoutMs), detail: top(first.phases) })
    emit({ ...tag, ...machine(), label: "board open: first render", t: Date.now(), status: 200, ms: r1(first.render) })
    emit({ ...tag, ...machine(), label: "board open: frames over 1 ms until settled, summed", t: Date.now(), status: 200, ms: r1(frames(log).reduce((s, f) => s + f.update + f.render, 0)) })
    state("board open")

    const blurs = want.filter(n => n.type === "blur").map(n => n.id)
    if (!blurs.length) throw new Error("board: the board has no Blur to commit a param on")
    for (let i = 0; i < REPS; i++) {
        const nodeId = blurs[(i * 7) % blurs.length]
        const from = fs.statSync(LOG).size
        await timed("board param commit: round trip", { op: "call", tool: "graph_action", args: { actions: [{ action: "setParams", nodeId, params: { radius: 10 + (i % 5) * 6 } }] } })
        await sleep(1500)
        const fd = fs.openSync(LOG, "r"), len = fs.statSync(LOG).size - from, buf = Buffer.alloc(len)
        fs.readSync(fd, buf, 0, len, from); fs.closeSync(fd)
        const text = buf.toString("utf8")
        const c = text.match(/\[Board\] commit (\w+): (\d+) ms \(NodeGraph renders (\d+), slot renders (\d+)\)/)
        if (!c) { emit({ ...tag, ...machine(), label: "board param commit: no [Board] commit line in the log", t: Date.now(), status: 500, ms: 0 }); continue }
        // The Update that ran the request prints after it: the first spike lines past the commit's.
        const fs2 = frames(text.slice(c.index))
        const frame = fs2[0] ?? { update: 0, render: 0, phases: {} }
        const rest = fs2.slice(1)
        const rec = (label, ms, detail) => emit({ ...tag, ...machine(), label: `board param commit: ${label}`, t: Date.now(), status: 200, ms, ...(detail ? { detail } : {}) })
        rec("JS (history apply + the renders it runs)", Number(c[2]), `${c[1]}: NodeGraph renders ${c[3]}, slot renders ${c[4]}`)
        rec("NodeGraph renders (count)", Number(c[3]))
        rec("slot renders (count)", Number(c[4]))
        rec("its Update (JS + layout + rest)", r1(frame.update), top(frame.phases))
        rec("its layout", r1(frame.phases.layout ?? 0))
        rec("its frame render", r1(frame.render))
        rec("frame (update + render)", r1(frame.update + frame.render))
        rec("later frames, summed", r1(rest.reduce((t, f) => t + f.update + f.render, 0)), rest.map(f => `${r1(f.update + f.render)} (${top(f.phases)})`).join("; "))
        if (RENDER_PROFILE) {
            // The commit frame's profile prints right after its [RENDER-SPIKE] line.
            const prof = text.slice(c.index).match(/\[RENDER-PROFILE\] render=(\d+)us (.*)$/m)
            if (prof) rec("render profile (its frame)", r1(Number(prof[1]) / 1000), prof[2])
        }
    }
}

// The run
let stoppedEarly = null
outer: for (let round = 1; round <= ROUNDS; round++) {
    for (const arm of arms) {
        const b = battery()
        if (!(b.pct > FLOOR)) {
            stoppedEarly = `battery ${b.pct}% (${b.source}) at or under the ${FLOOR}% floor before round ${round}, arm ${arm.name}`
            break outer
        }
        console.log(`round ${round}/${ROUNDS}, arm ${arm.name}`)
        await launch(arm, round)
    }
}
if (stoppedEarly) console.log(`bench-app: stopped: ${stoppedEarly}; what finished is below`)

// Summary: per step, the median per arm and the ratio to the first arm
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN }
const labels = [...new Set(lines.map(l => l.label))]
console.log("")
console.log(`Real-app timing (median ms; ${arms.length > 1 ? `ratio to ${arms[0].name}; ` : ""}n = samples)`)
console.log("  " + "step".padEnd(34) + arms.map(a => a.name.padStart(14)).join("") + (arms.length > 1 ? "   ratio" : ""))
for (const label of labels) {
    const meds = arms.map(a => {
        const ms = lines.filter(l => l.label === label && l.arm === a.name && l.status === 200).map(l => l.ms)
        return { m: median(ms), n: ms.length }
    })
    const cells = meds.map(x => (Number.isNaN(x.m) ? "-" : `${x.m} (${x.n})`).padStart(14)).join("")
    const ratio = arms.length > 1 ? "   " + meds.slice(1).map(x => (x.m / meds[0].m).toFixed(2)).join(" ") : ""
    console.log("  " + label.padEnd(34) + cells + ratio)
}
const offBand = lines.filter(l => Number(l.pri.split("/")[0]) < 31)
const onBattery = lines.filter(l => !/^AC/.test(l.power) && !/^fake/.test(l.power))
const locked = lines.filter(l => l.screen === "locked")
console.log(`  [info] steps: ${lines.length}; off the normal band (pri < 31): ${offBand.length}; on battery: ${onBattery.length}; screen locked: ${locked.length}`)
console.log(`  [info] outside CPU >= ${OUTSIDE_LIMIT}% (contaminated): ${arms.map(a => `${a.name} ${lines.filter(l => l.arm === a.name && l.outside.contaminated).length}/${lines.filter(l => l.arm === a.name).length}`).join(", ")}`)
// Self-exclusion: the sum never counts this run's own processes (the app, the bench, the sampler
// and the bench's or sampler's children, by pid and parent pid: another node, Magerie or ps on the
// machine is real outside load) or what the app's own frames load (WindowServer, kernel_task, by name).
const selfHits = lines.filter(l => (l.outside.countedProcs ?? []).some(([pid, ppid, command]) =>
    selfPids.includes(pid) || pid === sampler.pid || ppid === process.pid || ppid === sampler.pid
    || command === "WindowServer" || command === "kernel_task"))
console.log(selfHits.length ? `  [FAIL] self-exclusion: ${selfHits.length} step(s) counted the run's own processes (first: ${selfHits[0].label}: ${selfHits[0].outside.counted})` : `  [ok] self-exclusion: no step counted the app, the bench, its children, the sampler, WindowServer or kernel_task`)
const dirty = lines.filter(l => l.outside.contaminated)
if (dirty.length) console.log(`  [warn] ${dirty.length} step(s) shared the machine (first: ${dirty[0].arm} ${dirty[0].label}, outside ${dirty[0].outside.cpu}%: ${dirty[0].outside.top}): re-take them on a quiet machine`)
if (offBand.length) console.log(`  [warn] ${offBand.length} step(s) ran demoted (first: ${offBand[0].arm} ${offBand[0].label} pri ${offBand[0].pri}): their numbers measure the scheduler, not the app`)
if (OUT) { fs.writeFileSync(OUT, lines.map(l => JSON.stringify(l)).join("\n") + "\n"); console.log(`  [info] ${lines.length} lines written to ${OUT}`) }
stopSampler()
if (stoppedEarly) process.exit(3)
if (selfHits.length) process.exit(4)
