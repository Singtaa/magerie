#!/usr/bin/env node
// check-normal-prio-idle.mjs: normal-prio.sh opens its Terminal window only after two idle minutes,
// never as a tab of a full-screen window, in the background, and minimized at once; or, through a
// granted runner app, no window at all (macOS). 24 Oct: its windows took the keys of whoever was
// typing in Terminal (about 50 times), then joined a full-screen window as a selected tab.
//
// Runs the real script with stubs first on PATH, so no window opens: ioreg (HIDIdleTime, read by
// read), osascript (a planted window list, for scripts/terminal-front-window.mjs), defaults (the
// tabbing setting) and open (notes its arguments and the idle reads and window lists before it,
// then runs the script without a window). Wants:
//   - no window until an idle read reaches the bound (fresh input, an unreadable read, 4.999 s
//     against 5, the default 120); idle already: the window at the first read;
//   - full screen only behind a normal front window: the window at the first list; a full-screen
//     front window (either display), an unreadable list, none on screen while one is full screen,
//     or tabbing "always": no window until a list says open; none at all: the window at once;
//   - the idle wait again after a wait for the windows;
//   - open -g, the minimize before the command, the command's output and status back;
//   - the runner app (scripts/runner-app/README.md), the real main.m built twice: granted (its
//     .granted marker), open -g -n -a <runner> with no wait or list; ungranted, a Terminal window;
//     its verify run (NP_RUNNER_VERIFY=1), the runner and the flag passed on, or refused with none;
//   - sched-band.sh terminal under the runner binary, no Terminal above it: granted yes, ungranted
//     no, ungranted in its verify run yes;
//   - a MAGERIE_* variable set and not named in NP_ENV: refused before any wait or window, so an
//     engine A/B (MAGERIE_STROKE_ENGINE=js on the command line) cannot read the same engine twice
//     (#770's bench did); named in NP_ENV, the command sees it.
// Run by test.sh with the other static gates (scripts/run-gates.mjs).

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFileSync, spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const NP = path.join(ROOT, "scripts", "normal-prio.sh")
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "normal-prio-idle-check-"))
const bin = path.join(tmp, "bin")
const lists = path.join(tmp, "lists")
const runDir = path.join(tmp, "run")
fs.mkdirSync(bin)
fs.mkdirSync(lists)
fs.mkdirSync(path.join(runDir, "build"), { recursive: true })

// A stub's Nth read takes the Nth word of its sequence (the last one after that).
const nth = (count, seq) => `n=$(( $(cat "$NPI_DIR/${count}" 2>/dev/null || echo 0) + 1 ))
echo $n > "$NPI_DIR/${count}"
set -- ${seq}
i=$n; [ $i -gt $# ] && i=$#
v="\${!i}"
`
// ioreg: NPI_SEQ; "x" prints no HIDIdleTime line at all.
fs.writeFileSync(path.join(bin, "ioreg"), `#!/bin/bash
${nth("reads", "$NPI_SEQ")}[ "$v" = x ] || printf '    | |   "HIDIdleTime" = %s\\n' "$v"
`, { mode: 0o755 })
// osascript: NPW_SEQ (default normal) names a planted list; "x" fails, "junk" prints no list.
fs.writeFileSync(path.join(bin, "osascript"), `#!/bin/bash
cat > /dev/null
${nth("lists", "${NPW_SEQ:-normal}")}case "$v" in
    x) echo "execution error: planted" >&2; exit 1 ;;
    junk) echo "not json" ;;
    *) cat "${lists}/$v.json" ;;
esac
`, { mode: 0o755 })
// defaults: NPT_SEQ (default unset, which defaults reports as a missing key).
fs.writeFileSync(path.join(bin, "defaults"), `#!/bin/bash
${nth("tabs", "${NPT_SEQ:-unset}")}[ "$v" = unset ] && exit 1
echo "$v"
`, { mode: 0o755 })
// open: one line a call, then the window's script runs detached, as Terminal would run it.
fs.writeFileSync(path.join(bin, "open"), `#!/bin/bash
echo "$* after $(cat "$NPI_DIR/reads" 2>/dev/null || echo 0) reads, $(cat "$NPI_DIR/lists" 2>/dev/null || echo 0) lists" >> "$NPI_DIR/open.log"
nohup /bin/bash "\${@: -1}" > /dev/null 2>&1 < /dev/null &
`, { mode: 0o755 })

// The planted lists: a 1728 x 1117 display (a second one, 1920 x 1080, to its right in "second"),
// Terminal's windows as the window server gives them (layer 0; full screen sits under the notch
// strip and reaches the bottom), on screen front to back.
const D1 = { x: 0, y: 0, w: 1728, h: 1117 }, D2 = { x: 1728, y: 0, w: 1920, h: 1080 }
const normal = { number: 99, layer: 0, x: 0, y: 33, w: 1725, h: 985 }
const zoomed = { number: 91, layer: 0, x: 0, y: 33, w: 1701, h: 1084 }
const full = { number: 98, layer: 0, x: 0, y: 69, w: 1728, h: 1048 }
const full2 = { number: 97, layer: 0, x: 1728, y: 40, w: 1920, h: 1040 }
const strip = { number: 80, layer: 0, x: 0, y: 0, w: 1728, h: 33 }
const plant = (name, displays, all, shown) => fs.writeFileSync(path.join(lists, `${name}.json`), JSON.stringify({ displays, all, shown }))
plant("normal", [D1], [normal, zoomed], [normal, zoomed])
plant("behind", [D1], [strip, full, { ...full, number: 84 }, normal, zoomed], [normal, zoomed])
plant("front", [D1], [full, normal], [full, normal])
plant("second", [D1, D2], [full2, normal], [full2, normal])
plant("offscreen", [D1], [full, normal], [])
plant("none", [D1], [], [])

// The runner app: the real scripts/runner-app/main.m, built into two app folders, one with its grant
// marker beside it. Every Terminal case points NP_RUNNER at a missing one, so a runner built on this
// Mac changes nothing here.
const runnerApp = name => path.join(tmp, name, "MagerieRunner.app")
const runnerBin = app => path.join(app, "Contents", "MacOS", "MagerieRunner")
const granted = runnerApp("granted"), ungranted = runnerApp("ungranted")
for (const app of [granted, ungranted]) fs.mkdirSync(path.dirname(runnerBin(app)), { recursive: true })
execFileSync("clang", ["-fobjc-arc", "-O2", "-framework", "AppKit", path.join(ROOT, "scripts", "runner-app", "main.m"), "-o", runnerBin(granted)])
fs.copyFileSync(runnerBin(granted), runnerBin(ungranted))
fs.chmodSync(runnerBin(ungranted), 0o755)
fs.writeFileSync(`${granted}.granted`, "planted\n")

// The command each launch runs: its label, then the stroke engine it would start (MAGERIE_STROKE_ENGINE
// as the app reads it, native when unset), then a status of 3.
const COMMAND = 'echo ran-$0 engine=${MAGERIE_STROKE_ENGINE:-native}; exit 3'

async function launch(label, seq, bound, extra = {}) {
    const dir = path.join(tmp, label)
    fs.mkdirSync(dir)
    // test.sh exports MAGERIE_TEST_LANE to the gates; only a case's own extra sets one here.
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("MAGERIE_") && k !== "NP_ENV"))
    const env = { ...inherited, PATH: `${bin}:${process.env.PATH}`, NPI_DIR: dir, NPI_SEQ: seq, NP_FORCE_WINDOW: "1", NP_IDLE_POLL: "0.05", NP_RUNNER: runnerApp("no-runner"), ...extra }
    delete env.NP_IDLE_SECS
    if (!("NP_RUNNER_VERIFY" in extra)) delete env.NP_RUNNER_VERIFY
    if (bound !== undefined) env.NP_IDLE_SECS = String(bound)
    const r = await new Promise(resolve => {
        const c = spawn("/bin/bash", [NP, "--label", label, "--cwd", runDir, "/bin/bash", "-c", COMMAND, label], { env })
        let stdout = "", stderr = ""
        c.stdout.on("data", d => { stdout += d })
        c.stderr.on("data", d => { stderr += d })
        const kill = setTimeout(() => c.kill("SIGTERM"), 30000)
        c.on("close", status => { clearTimeout(kill); resolve({ status, stdout, stderr }) })
    })
    const log = fs.existsSync(path.join(dir, "open.log")) ? fs.readFileSync(path.join(dir, "open.log"), "utf8").trim().split("\n") : []
    return { status: r.status, out: r.stdout ?? "", err: r.stderr ?? "", log }
}

// sched-band.sh terminal under the runner binary, started by a shell that exits at once, so the
// runner's parent is launchd: no Terminal above it (a full test.sh run starts this gate from Terminal).
async function underRunner(label, app, extra = {}) {
    const dir = path.join(tmp, label)
    fs.mkdirSync(dir)
    const probe = path.join(dir, "probe.sh"), result = path.join(dir, "result")
    fs.writeFileSync(probe, `"${path.join(ROOT, "scripts", "sched-band.sh")}" terminal $$; echo $? > "${result}.tmp"; mv "${result}.tmp" "${result}"\n`)
    const env = { ...process.env, ...extra }
    if (!("NP_RUNNER_VERIFY" in extra)) delete env.NP_RUNNER_VERIFY
    spawn("/bin/bash", ["-c", '"$1" "$2" &', "-", runnerBin(app), probe], { env, stdio: "ignore" })
    for (let i = 0; i < 600 && !fs.existsSync(result); i++) await new Promise(r => setTimeout(r, 50))
    return fs.existsSync(result) ? fs.readFileSync(result, "utf8").trim() : "no result in 30 s"
}

const problems = []
// A failed check on a launch shows that launch's stderr: each wait's reason, so a red names its cause (#1018).
const want = (name, got, expected, r) => {
    if (got === expected) console.log(`  ok  ${name}: ${got}`)
    else problems.push(`${name}: got ${got}, want ${expected}` + (r ? `\n      its stderr: ${r.err.trim().split("\n").join("\n      ") || "(none)"}` : ""))
}
const opened = r => r.log.length === 1 ? r.log[0].replace(/ \S+\.command /, " <script> ").split(tmp).join("<tmp>") : `${r.log.length} open calls`
const NS = s => String(Math.round(s * 1e9))
const IDLE = NS(200)

// In parallel: each launch waits about 2 s on its run's status file.
const [fresh, idle, blind, edge, dflt, behind, front, second, unreadable, offscreen, none, always, again, runner, nomarker, verify, verifyNone, abNative, abJs, abNamed, sbGranted, sbUngranted, sbVerify] = await Promise.all([
    launch("fresh", `0 0 0 ${NS(10)}`, 5),
    launch("idle", IDLE, 5),
    launch("blind", `x x ${NS(10)}`, 5),
    launch("edge", `${NS(4.999)} ${NS(6)}`, 5),
    launch("default", `${NS(119)} ${NS(121)}`),
    launch("behind", IDLE, 5, { NPW_SEQ: "behind" }),
    launch("front", IDLE, 5, { NPW_SEQ: "front front normal" }),
    launch("second", IDLE, 5, { NPW_SEQ: "second second normal" }),
    launch("unreadable", IDLE, 5, { NPW_SEQ: "x junk normal" }),
    launch("offscreen", IDLE, 5, { NPW_SEQ: "offscreen offscreen none" }),
    launch("none", IDLE, 5, { NPW_SEQ: "none" }),
    launch("always", IDLE, 5, { NPT_SEQ: "always always fullscreen" }),
    launch("again", `${IDLE} 0 0 ${IDLE}`, 5, { NPW_SEQ: "front normal" }),
    launch("runner", "0", 5, { NP_RUNNER: granted, NPW_SEQ: "front" }),
    launch("nomarker", IDLE, 5, { NP_RUNNER: ungranted }),
    launch("verify", "0", 5, { NP_RUNNER: ungranted, NPW_SEQ: "front", NP_RUNNER_VERIFY: "1" }),
    launch("verify-none", IDLE, 5, { NP_RUNNER_VERIFY: "1" }),
    launch("ab-native", IDLE, 5),
    launch("ab-js", IDLE, 5, { MAGERIE_STROKE_ENGINE: "js" }),
    launch("ab-named", IDLE, 5, { MAGERIE_STROKE_ENGINE: "js", NP_ENV: "MAGERIE_STROKE_ENGINE" }),
    underRunner("sb-granted", granted),
    underRunner("sb-ungranted", ungranted),
    underRunner("sb-verify", ungranted, { NP_RUNNER_VERIFY: "1" }),
])
want("fresh input: the window opens only at the read that reaches the bound", opened(fresh), "-g -a Terminal <script> after 4 reads, 1 lists", fresh)
want("fresh input: it says it is waiting", String(/waiting for 5s with no keyboard or mouse input/.test(fresh.err)), "true", fresh)
want("fresh input: the command's exit status comes back", String(fresh.status), "3", fresh)
want("fresh input: the command's output comes back", String(fresh.out.includes("ran-fresh")), "true", fresh)

want("idle already: the window at the first read", opened(idle), "-g -a Terminal <script> after 1 reads, 1 lists", idle)
want("idle already: no waiting line", String(/waiting for|not opening/.test(idle.err)), "false", idle)

want("an unreadable idle time counts as fresh input", opened(blind), "-g -a Terminal <script> after 3 reads, 1 lists", blind)

want("4.999 s idle is under a 5 s bound", opened(edge), "-g -a Terminal <script> after 2 reads, 1 lists", edge)

want("the default bound is 120 s", opened(dflt), "-g -a Terminal <script> after 2 reads, 1 lists", dflt)

want("full screen behind a normal front window: the window at the first list", opened(behind), "-g -a Terminal <script> after 1 reads, 1 lists", behind)
want("full screen behind: it says why it opens", String(behind.err.includes("opening its Terminal window. Terminal's windows: open, the front window 99 is normal; 2 in full screen")), "true", behind)

want("a full-screen front window: no window until the front one is normal", opened(front), "-g -a Terminal <script> after 3 reads, 3 lists", front)
want("a full-screen front window: it says why it waits, once", String(front.err.split("not opening its Terminal window yet. Terminal's windows: wait, the front window 98 is full screen").length - 1), "1", front)

want("a full-screen front window on the second display waits too", opened(second), "-g -a Terminal <script> after 3 reads, 3 lists", second)

want("an unreadable list waits", opened(unreadable), "-g -a Terminal <script> after 3 reads, 3 lists", unreadable)
want("an unreadable list: it says so", String(/the window list is unreadable \(execution error: planted\)/.test(unreadable.err) && /the window list is unreadable \(not a window list\)/.test(unreadable.err)), "true", unreadable)

want("no window on screen while one is full screen waits", opened(offscreen), "-g -a Terminal <script> after 3 reads, 3 lists", offscreen)
want("no window on screen and none full screen: the window at once", opened(none), "-g -a Terminal <script> after 1 reads, 1 lists", none)

want("tabbing always: no window while it holds", opened(always), "-g -a Terminal <script> after 3 reads, 3 lists", always)
want("tabbing always: it says why", String(always.err.includes("wait, every new window opens as a tab; tabbing always")), "true", always)

want("the idle wait runs again after a wait for the windows", opened(again), "-g -a Terminal <script> after 4 reads, 2 lists", again)

want("a granted runner: no window, no idle wait, no window list", opened(runner), "-g -n -a <tmp>/granted/MagerieRunner.app --args <script> after 0 reads, 0 lists", runner)
want("a granted runner: it says so", String(runner.err.includes("running through") && !/not opening|waiting for/.test(runner.err)), "true", runner)
want("a granted runner: the command's exit status comes back", String(runner.status), "3", runner)
want("a granted runner: the command's output comes back", String(runner.out.includes("ran-runner")), "true", runner)
want("an ungranted runner: a Terminal window, after the waits", opened(nomarker), "-g -a Terminal <script> after 1 reads, 1 lists", nomarker)
want("its verify run: the ungranted runner, no waits", opened(verify), "-g -n -a <tmp>/ungranted/MagerieRunner.app --args <script> after 0 reads, 0 lists", verify)
want("its verify run with no runner: refused", String(verifyNone.status), "2", verifyNone)
want("its verify run with no runner: nothing opened", String(verifyNone.log.length), "0", verifyNone)
const envLine = label => (fs.existsSync(path.join(runDir, "build", "normal-prio", `${label}.command`)) ? fs.readFileSync(path.join(runDir, "build", "normal-prio", `${label}.command`), "utf8") : "").split("\n").find(l => l.startsWith("env -i ")) ?? ""
want("its verify run passes NP_RUNNER_VERIFY=1 to the command", String(/ NP_RUNNER_VERIFY=1 /.test(envLine("verify"))), "true")
want("a granted runner's run does not", String(/NP_RUNNER_VERIFY/.test(envLine("runner"))), "false")
const engineRead = r => r.out.match(/engine=(\w+)/)?.[1] ?? (r.status === 2 ? "refused" : `none (status ${r.status})`)
want("an engine A/B through it never reads one engine twice", `${engineRead(abNative)}, ${engineRead(abJs)}`, "native, refused", abJs)
want("a MAGERIE_* set and not named: nothing opened", String(abJs.log.length), "0", abJs)
want("a MAGERIE_* set and not named: it names the NP_ENV that passes it", String(abJs.err.includes("NP_ENV='MAGERIE_STROKE_ENGINE'")), "true", abJs)
want("a MAGERIE_* named in NP_ENV reaches the command", engineRead(abNamed), "js", abNamed)
want("sched-band: a granted runner above the run holds the tap's grant", sbGranted, "0")
want("sched-band: an ungranted runner does not", sbUngranted, "1")
want("sched-band: an ungranted runner in its verify run does", sbVerify, "0")

const command = path.join(runDir, "build", "normal-prio", "idle.command")
const lines = fs.existsSync(command) ? fs.readFileSync(command, "utf8").split("\n") : []
const minimize = lines.indexOf("[ -t 1 ] && printf '\\033[2t'")
const start = lines.findIndex(l => l.startsWith("env -i "))
want("the window's script minimizes it", String(minimize >= 0), "true")
want("before the command starts", String(minimize >= 0 && start > minimize), "true")

fs.rmSync(tmp, { recursive: true, force: true })
if (problems.length) {
    for (const m of problems) console.error(`  FAIL ${m}`)
    process.exit(1)
}
