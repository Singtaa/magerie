#!/usr/bin/env node
// run-gates.mjs: the one list of gates a full test run checks (#822 item 23).
//
// test.sh and test.ps1 each used to write every gate out four times (start,
// wait, report, red reason), so the two scripts drifted: test.sh's cleanup
// missed five gates (#822 item 17), and Windows never ran harness-identity,
// golden-world or win-decl-order, so a Windows-only branch went red only at
// the Mac gate (#822 item 22). The list lives here once; both scripts call it.
//
//   node scripts/run-gates.mjs run --dir <d> [--phase pre-build|post-build] [--only k1,k2] [--skip k1,k2] [--max N] [--no-install]
//       Brings js/node_modules in step first (ensure-js-deps.mjs; --no-install skips that), then runs this
//       platform's gates, at most half the cores at once (--max N: N, --max 0: all), the `first` ones first,
//       the rest in list order as others end (#1298). Each writes <d>/<key>.out (stdout + stderr) and
//       <d>/<key>.exit; <d>/timing.json has each one's start and end. Exits once all have finished;
//       SIGTERM / SIGINT stop the gates it started.
//   node scripts/run-gates.mjs report --dir <d> [--style sh|ps1] [--phase pre-build|post-build] [--only k1,k2] [--skip k1,k2]
//       Prints one line per gate in list order (sh: ✓ / ✗, ps1: OK / X), the gate's output under a red one,
//       and writes the red labels, in list order, one per line, to <d>/red. Fail closed: a gate for this
//       platform with no exit file (never started, killed, crashed) is red. Exits 1 when any gate is red, so
//       a hand run or a script that reads only the exit code cannot take a red gate for green; 0 when all
//       pass. A yellow line names an unmarked gate that waited for a slot and set the run's length.
//   node scripts/run-gates.mjs list [--shared] [--phase pre-build|post-build]
//       The keys for this platform, one per line; --shared, only those both platforms run before the build.
//
// tsc stays in the scripts: it also runs on a filtered run, and the lane
// runs the tests ratchet scoped to its own files.

import { execFileSync, spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync, closeSync } from "node:fs"
import { availableParallelism, cpus } from "node:os"
import { join, dirname } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { planFor, SUBPROJECTS } from "./gate-plan.mjs"
import { recordPreBuildReceipt, reusePreBuildReceipt } from "./gate-receipt.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const JS_DIR = join(ROOT, "js")
const WIN = process.platform === "win32"

const node = (script, ...args) => ({ cmd: process.execPath, args: [join(ROOT, "scripts", script), ...args], cwd: ROOT })

// In report order. `red` is the label the SUITE RED line names; `ok` / `fail`
// are the report lines. `hint(out, style)` adds lines under a red gate.
// `platforms` limits a gate to "darwin" or "win32"; omitted = both.
// `limitSec` stops a gate still running after that long, which then reads red.
// `first: true` starts a gate ahead of the rest under the cap: the gates that run 9 s or more even when capped
// (the Mac, 19 Nov), so the slowest one starts at once and the cap costs no more than its own length (#1298).
// An unmarked gate that waits for a slot and then sets the run's length is named by `report` (lengthSetter).
export const GATES = [
    {
        key: "lint", red: "lint", first: true,
        run: WIN
            ? { cmd: "npm.cmd", args: ["run", "--silent", "lint", "--", "--quiet"], cwd: JS_DIR, shell: true }
            : { cmd: "npm", args: ["run", "--silent", "lint", "--", "--quiet"], cwd: JS_DIR },
        ok: "Lint passed", fail: "Lint errors found",
        hint: (out, style) => out.includes("couldn't find the plugin")
            ? [style === "ps1" ? "Local plugin not linked - run: cd js; npm install" : "Local plugin not linked: run cd js && npm install"]
            : [],
    },
    { key: "dag", red: "dag-cycles", run: node("check-module-dag.mjs", "--check", "cycles"), ok: "Module DAG clean", fail: "Module DAG cycle detected" },
    { key: "layers", red: "module-layers", run: node("check-module-dag.mjs", "--check", "layers"), ok: "Module layers holding", fail: "A module imports a higher tier, or has no tier" },
    { key: "platformsvc", red: "platform-services", run: node("check-platform-services.mjs", "--check"), ok: "Platform services: one install, one probe, one view each", fail: "A platform service is reached or installed outside its one path (runtime/PlatformServices.h)" },
    { key: "spelling", red: "include-spelling", run: node("check-include-spelling.mjs", "--check"), ok: "One spelling per native header", fail: "A native include is not its header's one spelling, or Magerie gained an include root" },
    { key: "platformif", red: "core-platform-if", run: node("check-core-platform-if.mjs", "--check"), ok: "No new platform #if in the core", fail: "A core file gained a platform #if (the OS call belongs in src/core/os/)" },
    { key: "nlayers", red: "native-layers", run: node("check-native-layers.mjs", "--check"), ok: "Native include direction holding", fail: "A native file includes a higher layer, or a new include cycle" },
    { key: "heavy", red: "heavy-headers", run: node("check-heavy-headers.mjs", "--check"), ok: "No new heavy include in a native header", fail: "A native header includes <thread>, <condition_variable>, <queue>, <list> or Yoga, which every includer then compiles" },
    { key: "homeentries", red: "home-entries-self-test", run: node("home-entries.mjs", "self-test"), ok: "The home-entries check finds a leftover and nothing else", fail: "scripts/home-entries.mjs no longer tells a test's leftover in the home from an unchanged one" },
    { key: "deep", red: "deep-imports", run: node("check-deep-imports.mjs", "--check"), ok: "No deep-import bypasses", fail: "Deep imports bypass a subsystem entry point" },
    { key: "singleconsumer", red: "single-consumer", run: node("check-single-consumer.mjs"), ok: "Shared homes hold only shared code", fail: "utils/ or the kit holds code only one module uses (move it into that module)" },
    { key: "windecl", red: "windows-decls", run: node("check-win-decl-order.mjs"), ok: "Windows decl order clean", fail: "Windows translation unit would not compile" },
    { key: "nsize", red: "native-size", run: node("check-native-size.mjs"), ok: "Native files within their size caps", fail: "A native file grew past its size cap (split it by feature)" },
    { key: "winrender", red: "windows-renderer", run: node("check-win-renderer.mjs"), ok: "Windows renderer rules hold", fail: "A Windows renderer rule is broken (CPU readback, static ComPtr, unclamped RoundedRect)" },
    { key: "kernel", red: "kernel-parity", run: node("check-kernel-parity.mjs", "--check"), ok: "Kernel parity coverage complete", fail: "GPU kernel(s) missing a parity fixture" },
    { key: "srcstamp", red: "source-stamp", run: node("source-stamp.mjs", "--self-check"), ok: "A binary built from other native sources is refused", fail: "source-stamp.mjs accepts a stale binary, or hashes what does not build it" },
    { key: "tscinfo", red: "tsc-buildinfo", run: node("tsc-buildinfo.mjs", "--self-check"), ok: "A tsc cache built at another commit is dropped before tsc runs", fail: "tsc-buildinfo.mjs keeps a tsc cache built at another commit, and a stale cache can flip a checker limit (TS2859) on a clean tree" },
    { key: "testorder", red: "test-file-order", run: node("test-file-order.mjs", "--self-check"), ok: "A file-mode bundle imports its tests in index.tsx order", fail: "js/build.js imports file-mode tests in filter order, so an affected run breaks index-order pins (#1450); see scripts/test-file-order.mjs" },
    { key: "stackmap", red: "stack-map", run: node("map-test-stack.mjs", "--self-check"), ok: "Failure lines map to their test files", fail: "map-test-stack.mjs no longer maps a planted failure to its test line" },
    { key: "runnerresults", red: "runner-results", run: node("check-runner-results.mjs"), ok: "Every results reader finds a shard's JSON past a stderr line after its marker", fail: "a results reader drops a shard whose JSON sits after a stderr line, its failures and counts with it (scripts/runner-results.mjs; its cases: check-runner-results.mjs)" },
    { key: "affected", red: "affected-tests", run: node("affected-tests.mjs", "--self-check"), ok: "The affected-tests selector keeps each of its rules", fail: "scripts/affected-tests.mjs breaks a rule (above): fix the rule or the case" },
    { key: "runpri", red: "run-pri", run: node("run-pri.mjs", "--self-check"), ok: "A full's test process below pri 31, or a shard never sampled, is refused", fail: "run-pri.mjs passes a run held below the normal band, or a missing shard" },
    { key: "tq", red: "test-quality", run: node("check-test-quality.mjs", "--check"), ok: "Test quality clean", fail: "Tautological test assertion(s) found" },
    { key: "timerlist", red: "timer-allowlist", run: node("check-timer-allowlist.mjs", "--check"), ok: "Each allowed timer names one site", fail: "A timer-allowlist.json entry names no single site, or has no reason" },
    { key: "meta", red: "bare-meta", run: node("check-bare-meta.mjs", "--check"), ok: "Tests press the app's Cmd, not a bare Meta", fail: "A test presses a bare Meta, the Windows key on Windows (use primaryModifier())" },
    { key: "doctok", red: "doc-tokens", run: node("check-doc-tokens.mjs", "--check"), ok: "Doc token tables in sync", fail: "Doc token tables drifted from tokens.ts" },
    { key: "keyovl", red: "key-overlaps", run: node("check-key-overlaps.mjs", "--check"), ok: "Every key overlap is listed with its reason, every command id declared once and registered", fail: "Two keys share a chord in scopes that meet, with no entry in key-overlaps.json, or a command id is declared twice or run and never registered" },
    { key: "emdash", red: "em-dash", run: node("check-em-dash.mjs", "--check"), ok: "No em dashes in the docs", fail: "An em dash in a tracked Markdown file" },
    { key: "clisignals", red: "cli-signals", run: node("check-cli-signals.mjs", "--check"), ok: "The magerie CLI signals no process", fail: "A magerie CLI script sends a signal, to a pid that may name another process by then: hold the app by its pipe and wait for it (#1286)" },
    { key: "docclaims", red: "doc-claims", run: node("check-doc-claims.mjs", "--check"), ok: "Docs name only what exists", fail: "A doc names a missing file, anchor or binding" },
    { key: "comments", red: "comment-hygiene", run: node("check-comment-hygiene.mjs", "--check"), ok: "Comment hygiene holding", fail: "A comment rule, date, history story, long block, issue-less TODO or dead path" },
    { key: "bundleasset", red: "bundled-assets", run: node("check-bundled-assets.mjs", "--check"), ok: "Bundled brush assets in sync", fail: "Bundled brush assets drifted from shapeAssetPath/grainAssetPath references" },
    // Reads build/Magerie.app, so the scripts start it after the C++ build (#822 item 18).
    { key: "harnessid", red: "harness-identity", run: node("check-harness-identity.mjs"), ok: "Harnesses launch the app under their own bundle id", fail: "A harness launches the app as the real Magerie's bundle id", afterBuild: true },
    { key: "macminimum", red: "mac-minimum", platforms: ["darwin"], afterBuild: true, run: node("check-mac-minimum.mjs"), ok: "Every bundled binary matches the macOS minimum in Info.plist", fail: "Check each bundled binary's macOS minimum against Info.plist" },
    { key: "goldenworld", red: "golden-world", run: node("check-golden-world.mjs"), ok: "Golden runs remove their scratch world however they end", fail: "A golden run can leave its scratch world behind" },
    { key: "odocfault", red: "golden-macos-faults", run: node("golden-macos-faults.mjs", "--self-check"), ok: "A golden reopen names #1022 only on its own pid, stays a failure, and is never relaunched", fail: "golden-macos-faults.mjs names the appleeventsd fault for another pid, golden-path.mjs relaunches a launch, or a golden step skips the look-up or passes on it" },
    { key: "goldensessions", red: "golden-sessions", run: node("golden-sessions.mjs", "--self-check"), ok: "A golden forced stop moves aside only the session folders its launch made", fail: "golden-sessions.mjs moves a session folder its launch did not make, or leaves one it made (the next launch stops at Recover Document?, #1128)" },
    { key: "pausestep", red: "golden-pause-step", run: node("golden-pause-step.mjs", "--self-check"), ok: "A golden pause reads its own ramp past a wrap, and a cut there still fails", fail: "golden-pause-step.mjs reads a ramped pause past a wrap as the clip's join, or leaves a cut at a pause out of its step" },
    { key: "soundtiming", red: "golden-sound-timing", run: node("golden-sound-timing.mjs", "--self-check"), ok: "A golden recording across an output change fails by name, a timing miss on one output still fails, and a resume's start reads from its clock's go", fail: "golden-sound-timing.mjs times a recording across a change of the default output, passes a late onset or resume on one output (#1140), or dates a resume's start from a replay from 0 or a held-up reply (#1380)" },
    { key: "buildjobs", red: "build-jobs", run: node("check-build-jobs.mjs"), ok: "Every cmake build passes a job count", fail: "A cmake --build with a bare --parallel: make -j with no limit (pass scripts/build-jobs.sh or build-jobs.ps1)" },
    { key: "missinginput", red: "missing-input", run: node("check-missing-input.mjs"), ok: "Every node answers a missing input through waitingFor", fail: "A node hand-rolls a missing-input error: a red chip on a node just placed (use waitingFor, js/src/nodes/_waiting.ts)" },
    { key: "thirdparty", red: "third-party", run: node("check-third-party.mjs", "--check"), ok: "Every shipped third-party part has its licence in the notices", fail: "A shipped third-party part has no licence in the notices" },
    { key: "teststsc", red: "tests-tsc-ratchet", first: true, run: node("check-tests-tsc.mjs", "--check"), ok: "Tests type-drift ratchet holding", fail: "Test-suite type drift exceeds the frozen baseline" },
    { key: "nxp", red: "native-executor-params", run: node("check-native-executor-params.mjs", "--check"), ok: "Native executor twins in sync", fail: "JS definition (params or port ids) and native executor twin drifted" },
    { key: "runtypes", red: "run-types", run: node("gen-run-types.mjs", "--check"), ok: "Build script types current", fail: "assets/terminal/bin/magerie-run.d.ts is stale (node scripts/gen-run-types.mjs)" },
    { key: "bdecl", red: "binding-decls", run: node("check-binding-decls.mjs", "--check"), ok: "Binding declarations in sync", fail: "Native binding surface drifted from the .d.ts declarations" },
    { key: "shapes", red: "shape-files", run: node("check-shape-files.mjs", "--check"), ok: "Module contracts live in types.ts; no new unused export", fail: "A types.ts holds code, an entry exports a type from outside types.ts, or an export nothing imports was added (or the baseline can tighten)" },
    { key: "hown", red: "handle-ownership", run: node("check-handle-ownership.mjs", "--check"), ok: "Every handed-back handle says who releases it", fail: "A binding hands back a texture, id or handle without saying who releases it" },
    { key: "stwin", red: "shader-twins", run: node("check-shader-twins.mjs", "--check"), ok: "Shader twins in sync", fail: "Node shader Metal/HLSL twins drifted" },
    { key: "jsbound", red: "js-boundary", run: node("check-js-boundary.mjs", "--check"), ok: "Native functions go through the JS boundary guard", fail: "A native function JS can call bypasses the JS boundary guard" },
    { key: "eset", red: "element-setters", run: node("check-element-setters.mjs", "--check"), ok: "Element setters mark the frame", fail: "An element setter changes state without marking the frame" },
    { key: "metaldisp", red: "metal-dispatch", run: node("check-metal-dispatch.mjs"), ok: "Metal compute goes through MetalComputePass", fail: "A Metal compute call bypasses MetalComputePass" },
    { key: "dstore", red: "display-store-readers", run: node("check-display-store-readers.mjs", "--check"), ok: "Nothing that writes reads the display store", fail: "A new reader of the display store (it lags a frame): an export, copy or bake reads the pipeline (#1362)" },
    // Worker sub-project suites (audit L12), only when the tree changes the
    // folder against origin/main. Platform-independent: Mac only.
    ...SUBPROJECTS.map(dir => ({
        key: dir, red: `${dir}-suite`, subproject: true, platforms: ["darwin"],
        run: node("run-subproject-suite.mjs", dir),
        ok: `${dir}/ suite passed`, fail: `${dir}/ suite failed, or its build left a committed file stale`,
    })),
    // The release payload allow-list's self-test is a .ps1 (#739).
    {
        key: "payload", red: "release-payload", platforms: ["win32"],
        run: { cmd: "pwsh", args: ["-NoProfile", "-File", join(ROOT, "scripts", "check-windows-payload.ps1")], cwd: ROOT },
        ok: "Release payload allow-list holds", fail: "Release payload curation is not an allow-list",
    },
    // A launch with a missing DLL fails quietly, with no system error box (31 Oct).
    {
        key: "quieterr", red: "quiet-error-mode", platforms: ["win32"],
        run: { cmd: "pwsh", args: ["-NoProfile", "-File", join(ROOT, "scripts", "check-quiet-error-mode.ps1")], cwd: ROOT },
        ok: "A launch with a missing DLL fails quietly", fail: "A launch with a missing DLL can put a system error box on the desktop",
    },
    // A test-mode crash writes its own minidump only when asked (#1163): no debugger attach.
    {
        key: "crashdump", red: "crash-dump", platforms: ["win32"], afterBuild: true,
        run: { cmd: "pwsh", args: ["-NoProfile", "-File", join(ROOT, "scripts", "check-crash-dump.ps1")], cwd: ROOT },
        ok: "A test-mode crash writes a minidump only when asked", fail: "A test-mode crash does not write its minidump, or writes one unasked",
    },
    // -NoBuild asks the built exe for its flavour, and a direct build without the updater is no Steam build.
    {
        key: "builtflavour", red: "built-flavour", platforms: ["win32"], afterBuild: true,
        run: { cmd: "pwsh", args: ["-NoProfile", "-File", join(ROOT, "scripts", "check-built-flavour.ps1")], cwd: ROOT },
        ok: "-NoBuild reads the flavour off the built exe", fail: "-NoBuild misreads the built exe's flavour",
    },
    // test.ps1 -Filter a,b typed unquoted (#906): it runs in a child shell's parser.
    {
        key: "ps1filter", red: "ps1-filter-list", platforms: ["win32"],
        run: { cmd: "pwsh", args: ["-NoProfile", "-File", join(ROOT, "scripts", "check-test-ps1-filter.ps1")], cwd: ROOT },
        ok: "test.ps1 -Filter takes a comma list quoted or not", fail: "test.ps1 -Filter a,b does not reach the build as that list",
    },
    // test.ps1's shard waves and MAGERIE_WAVE_HOLD, over small stand-in processes.
    {
        key: "shardwaves", red: "shard-waves", platforms: ["win32"],
        run: { cmd: "pwsh", args: ["-NoProfile", "-File", join(ROOT, "scripts", "check-shard-waves.ps1")], cwd: ROOT },
        ok: "A held wave runs again and its reds stay", fail: "A held wave loses a red, its place, or a process it should not touch",
    },
    // The stderr tee's detached reader survives exit's static destructors (#1374): built against the real source, run 40 times.
    {
        key: "teeexit", red: "tee-exit", platforms: ["darwin"], run: node("check-tee-exit.mjs"),
        ok: "The stderr tee's reader never meets a destroyed lock at exit", fail: "A process with the stderr tee aborted at exit (above): its reader met something exit had destroyed",
    },
    // display-hold.sh's caffeinate choice, under a stubbed ioreg and caffeinate (#927, #1007).
    {
        key: "dhold", red: "display-hold", platforms: ["darwin"], run: node("check-display-hold.mjs"),
        ok: "display-hold holds the display only for screen runs, never wakes it, and keeps it dark when locked or switched dark", fail: "display-hold would hold the display for a filtered run, wake a sleeping one, or light it behind a lock or the night switch, or the golden path would misname the lock",
    },
    // test.sh's exit trap ends only its own running jobs, by the shell's job table (#1286 A10-A12).
    { key: "testclean", red: "test-cleanup", platforms: ["darwin"], run: node("check-test-cleanup.mjs"), ok: "test.sh's exit trap ends its own running jobs, with stdout's reader gone too, and never a process at a pid it kept after the job was reaped", fail: "test.sh's cleanup would end a process it never started, or leave its own job running (above)" },
    // No check or test links or copies node to a new path: on the Mac, syspolicyd weighs each launch at gigabytes (#1291).
    { key: "freshexe", red: "fresh-exe", run: node("check-fresh-executables.mjs"), ok: "No check or test launches node from a new path", fail: "A check links or copies node to a new path, and each launch of it costs syspolicyd gigabytes on the Mac" },
    // normal-prio.sh's window waits for two idle minutes and for a front window that is not full screen,
    // opens behind, and minimizes (it once took the keys being typed).
    {
        key: "npidle", red: "normal-prio-idle", platforms: ["darwin"], run: node("check-normal-prio-idle.mjs"),
        ok: "normal-prio opens its Terminal window only after 2 idle minutes, never as a tab of a full-screen window, in the background, minimized before the command starts", fail: "normal-prio would open its window while someone is typing, as a tab of a full-screen Terminal window, bring Terminal forward, or leave the window up (scripts/normal-prio.sh, the idle and window waits and the .command's first line; scripts/terminal-front-window.mjs)",
    },
    // bench-watch.mjs, the cap on one bench launch: each row by its own saved wall time (#1303).
    {
        key: "benchwatch", red: "bench-watch", run: node("check-bench-watch.mjs"),
        ok: "bench-watch caps each bench row by its own saved wall time, stops and names a stalled row, and never stops a long launch whose rows are in time",
        fail: "bench-watch would stop a bench launch that is in time, or miss or misname a row past its cap (scripts/bench-watch.mjs; its cases: check-bench-watch.mjs)",
    },
    // The merge check for a Mac full split over the console lock (docs/merge-gate.md).
    {
        key: "rungates", red: "run-gates", run: node("check-run-gates.mjs"),
        ok: "run-gates runs at most half the cores' gates at once (--max 0: all), the first ones first, and names an unmarked gate that set the run's length",
        fail: "run-gates would start more gates than its cap or not the first ones first, or would miss or misname a gate that set the run's length",
    },
]

const forPlatform = () => GATES.filter(g => !g.platforms || g.platforms.includes(process.platform))

// All gates in one second took free pages to the kernel's floor and blinded the memory watchdog for 7 to 17 s at
// every full's start on the Mac; half the cores at once kept the floor away for about 2 s of wall (#1298).
// A share of the cores, not a number per platform.
export const capFor = (cores) => Math.max(1, Math.floor(cores / 2))
const coreCount = () => (typeof availableParallelism === "function" ? availableParallelism() : cpus().length)

/** --max's value: absent is the cap, 0 is none (all at once), a whole number is itself, anything else null. */
export function maxFrom(raw, cores) {
    if (raw === undefined) return capFor(cores)
    if (!/^\d+$/.test(raw)) return null
    return Number(raw) === 0 ? Infinity : Number(raw)
}

/** The gates marked `first` ahead of the rest, each part in list order. */
export const startOrder = (gates) => [...gates.filter(g => g.first === true), ...gates.filter(g => g.first !== true)]

/** Starts items in order, at most `max` at once: `start(item, done)`, and each `done` (once) starts the next. */
export function schedule(items, max, start) {
    let running = 0, i = 0
    const next = () => {
        while (running < max && i < items.length) {
            const item = items[i++]
            running++
            let ended = false
            start(item, () => { if (ended) return; ended = true; running--; next() })
        }
    }
    next()
}

/** The gate a `first` mark would have shortened this run for: not marked, ended last, ran a third of the run or
 *  more, and starting it at once would end the run 1 s or more sooner (so it waited that long for a slot), counting
 *  the other gates' ends but not the slot it would take from them. Null when there is none. */
export function lengthSetter({ t0, gates }) {
    const ran = gates.filter(g => g.start && g.end)
    if (ran.length < 2) return null
    const last = ran.reduce((a, b) => (b.end > a.end ? b : a))
    if (last.first) return null
    const waitedMs = last.start - t0, ranMs = last.end - last.start
    const otherEnd = Math.max(...ran.filter(g => g !== last).map(g => g.end))
    const savedMs = last.end - Math.max(otherEnd, t0 + ranMs)
    if (ranMs * 3 < last.end - t0 || savedMs < 1000) return null
    return { key: last.key, waitedMs, ranMs, savedMs }
}

function opt(name) {
    const i = process.argv.indexOf(name)
    return i >= 0 ? process.argv[i + 1] : undefined
}
const keyList = (v) => (v ? v.split(",").map(s => s.trim()).filter(Boolean) : null)

function selected() {
    const phase = opt("--phase")
    if (process.argv.includes("--phase") && phase !== "pre-build" && phase !== "post-build") {
        console.error("run-gates: --phase takes pre-build or post-build")
        process.exit(2)
    }
    const only = keyList(opt("--only"))
    const skip = keyList(opt("--skip")) ?? []
    const known = new Set(GATES.map(g => g.key))
    for (const k of [...(only ?? []), ...skip]) {
        if (!known.has(k)) { console.error(`run-gates: unknown gate '${k}' (known: ${[...known].join(", ")})`); process.exit(2) }
    }
    return forPlatform().filter(g =>
        (!phase || (g.afterBuild === true) === (phase === "post-build")) &&
        (!only || only.includes(g.key)) && !skip.includes(g.key))
}

/** The sub-projects this tree changes against origin/main, committed or not.
 *  With no origin/main to compare against, all of them: fail closed. */
function touchedSubprojects() {
    const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" })
    try {
        const base = git("merge-base", "origin/main", "HEAD").trim()
        const paths = [...git("diff", "--name-only", base).split("\n"), ...git("ls-files", "--others", "--exclude-standard").split("\n")]
        return planFor(paths.filter(Boolean)).suites
    } catch {
        return SUBPROJECTS
    }
}

function needDir() {
    const dir = opt("--dir")
    if (!dir) { console.error("run-gates: --dir <directory> is required"); process.exit(2) }
    return dir
}

/** js/node_modules in step before any gate reads it: a gate that installs (ps1filter runs test.ps1's own check)
 *  would replace it under the others. A failed install starts no gate and marks each one red with its message. */
function installOnce(gates, dir) {
    const r = spawnSync(process.execPath, [join(ROOT, "scripts", "ensure-js-deps.mjs")], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26, windowsHide: true })
    const text = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `${r.error.message}\n` : ""}`
    if (r.status === 0) {
        const line = text.split("\n").find(l => l.includes("running npm ci"))
        if (line) console.log(line.trim())
        return
    }
    const message = `run-gates: no gate ran, js/node_modules could not be brought in step\n${text}`
    console.error(message)
    for (const g of gates) {
        writeFileSync(join(dir, `${g.key}.out`), message)
        writeFileSync(join(dir, `${g.key}.exit`), "1\n")
    }
    process.exit(1)
}

function run() {
    const raw = process.argv.includes("--max") ? (opt("--max") ?? "") : undefined
    const cores = coreCount()
    const max = maxFrom(raw, cores)
    if (max === null) { console.error(`run-gates: --max takes a whole number, 0 for all at once (got '${raw}')`); process.exit(2) }
    const dir = needDir()
    mkdirSync(dir, { recursive: true })
    const gates = selected()
    if (gates.length && !process.argv.includes("--no-install")) installOnce(gates, dir)
    const children = new Set()
    const stop = () => {
        for (const c of children) { try { c.kill() } catch { /* already gone */ } }
        process.exit(1)
    }
    process.on("SIGTERM", stop)
    process.on("SIGINT", stop)
    // A receipt covers the whole pre-build phase. The post-build checks still
    // read the freshly built app, even when the earlier static checks are carried.
    const preBuild = forPlatform().filter(gate => !gate.afterBuild)
    const keys = preBuild.map(gate => gate.key)
    const completePreBuild = preBuild.every(gate => gates.includes(gate))
    const from = opt("--reuse-prechecks")
    if (from && completePreBuild && gates.length === keys.length && reusePreBuildReceipt(ROOT, from, dir, keys)) {
        console.log("Reused " + keys.length + " verified pre-build gate receipts")
        return
    }
    const record = completePreBuild && process.argv.includes("--record-prechecks")
        ? recordPreBuildReceipt(ROOT, dir, keys)
        : undefined
    let left = gates.length
    if (left === 0) return
    const touched = gates.some(g => g.subproject) ? touchedSubprojects() : []
    const t0 = Date.now()
    const times = []
    const ended = () => {
        if (--left > 0) return
        writeFileSync(join(dir, "timing.json"), JSON.stringify({ t0, max: max === Infinity ? null : max, cores, gates: times }) + "\n")
        record?.()
        process.exit(0)
    }
    const toStart = []
    for (const g of gates) {
        if (g.subproject && !touched.includes(g.key)) {
            writeFileSync(join(dir, `${g.key}.out`), "not run, unchanged against origin/main\n")
            writeFileSync(join(dir, `${g.key}.exit`), "0\n")
            ended()
            continue
        }
        toStart.push(g)
    }
    schedule(startOrder(toStart), max, start)
    function start(g, freed) {
        const out = join(dir, `${g.key}.out`)
        const t = { key: g.key, first: g.first === true, start: Date.now() }
        times.push(t)
        const fd = openSync(out, "w")
        let child
        try {
            child = spawn(g.run.cmd, g.run.args, { cwd: g.run.cwd, stdio: ["ignore", fd, fd], shell: g.run.shell ?? false, windowsHide: true })
        } catch (e) {
            closeSync(fd)
            writeFileSync(out, `run-gates: could not start ${g.key}: ${e.message}\n`, { flag: "a" })
            writeFileSync(join(dir, `${g.key}.exit`), "1\n")
            t.end = Date.now()
            ended()
            return freed()
        }
        children.add(child)
        // A hung gate held a whole full run for 14 minutes with no line naming it (#1069).
        const limit = g.limitSec && setTimeout(() => {
            writeFileSync(out, `run-gates: ${g.key} still running after its ${g.limitSec} s limit; stopped (#1069)\n`, { flag: "a" })
            child.kill("SIGKILL")
        }, g.limitSec * 1000)
        // Once: a child can emit both "error" and "exit", and a second count ends the run before its gates do.
        let finished = false
        const done = (code) => {
            if (finished) return
            finished = true
            if (limit) clearTimeout(limit)
            children.delete(child)
            closeSync(fd)
            writeFileSync(join(dir, `${g.key}.exit`), `${code ?? 1}\n`)
            t.end = Date.now()
            ended()
            freed()
        }
        child.on("error", (e) => {
            writeFileSync(out, `run-gates: ${g.key} failed to run: ${e.message}\n`, { flag: "a" })
            done(1)
        })
        child.on("exit", (code, signal) => done(signal ? 1 : code))
    }
}

/** run's timing record; an empty one when it is missing or unreadable (a stopped run writes none). */
function readTiming(dir) {
    try { return JSON.parse(readFileSync(join(dir, "timing.json"), "utf8")) } catch { return { t0: 0, gates: [] } }
}

function report() {
    const dir = needDir()
    const style = opt("--style") ?? "sh"
    const color = (c, s) => `\x1b[${c}m${s}\x1b[0m`
    const red = [], lines = []
    for (const g of selected()) {
        const exitFile = join(dir, `${g.key}.exit`)
        const outFile = join(dir, `${g.key}.out`)
        const code = existsSync(exitFile) ? readFileSync(exitFile, "utf8").trim() : ""
        const out = existsSync(outFile) ? readFileSync(outFile, "utf8") : ""
        if (code === "0") {
            const notRun = g.subproject && out.startsWith("not run")
            lines.push(color("0;32", `${style === "ps1" ? "OK" : "✓"} ${notRun ? `${g.key}/ suite: ${out.trim()}` : g.ok}`))
            continue
        }
        red.push(g.red)
        lines.push("")
        lines.push(color("0;31", `${style === "ps1" ? "X" : "✗"} ${g.fail}`))
        if (code === "") lines.push(`run-gates: ${g.key} never finished (no exit file); counted red.`)
        if (out) lines.push(out.replace(/\s+$/, ""))
        for (const h of g.hint?.(out, style) ?? []) lines.push(color("1;33", h))
    }
    console.log(lines.join("\n"))
    const slow = lengthSetter(readTiming(dir))
    if (slow) {
        const sec = (ms) => (ms / 1000).toFixed(1)
        console.log(color("1;33", `run-gates: ${slow.key} set this run's length: it waited ${sec(slow.waitedMs)} s for a slot, ran ${sec(slow.ranMs)} s and ended last; started first, the run ends up to ${sec(slow.savedMs)} s sooner. Mark its entry \`first: true\` in scripts/run-gates.mjs (#1298).`))
    }
    writeFileSync(join(dir, "red"), red.map(r => `${r}\n`).join(""))
    if (red.length) process.exitCode = 1
}

// The CLI runs only when this file is the script node was started with, so
// another script can import GATES (the break-each-gate proof does).
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
    const verb = process.argv[2]
    if (verb === "run") run()
    else if (verb === "report") report()
    // --shared: only the gates Windows runs too, before the build (presend's CRLF pass).
    else if (verb === "list") console.log(selected().filter(g => !process.argv.includes("--shared") || (!g.platforms && !g.afterBuild)).map(g => g.key).join("\n"))
    else {
        console.error("usage: run-gates.mjs run --dir <d> [--max N] [--no-install] | report --dir <d> [--style sh|ps1] | list [--shared]; filter with --phase pre-build|post-build, --only k,... or --skip k,...")
        process.exit(2)
    }
}
