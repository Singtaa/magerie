#!/usr/bin/env node
// run-verdict.mjs: a run's verdict as data, beside its last line
// (build/test-verdict.json, build/golden-verdict.json). The merge reads it;
// the human line stays. No file means no verdict: the run did not finish.
//
//   node scripts/run-verdict.mjs test --out <file> [--input <runner output>|-]
//       [--mode full|filtered|shard] [--shard i/N] [--filter f | --filter-file <file holding f>] [--parallel N] [--repeat N]
//       [--instrument metal-api|metal-shader] ... [--static-gates skipped] [--pri <file>] [--reason <kind> [key=value ...]] ...
//       [--timing judged=true|false load=<peak> max=<threshold> waited=<min>]
//       [--waves N --wave shards=1/6,2/6,3/6 seconds=<s> build=<hash> [cut=2/6] [held=<stops>] ...]
//   node scripts/run-verdict.mjs golden --out <file> --reason <kind> [key=value ...]
//
// test.sh and test.ps1 name each reason where their SUITE RED line does; the
// runner output (its __TEST_RESULTS_JSON__ blocks, every shard and repeat, read by runner-results.mjs;
// `-` is stdin) gives the counts, the skip(reason) tally (`skips`), each test
// that declared `mustRun` with its status (`mustRun`), a `tests` reason's
// failed tests and an `under-coverage` reason's suites. `--instrument` names a
// validation layer the run had on (test.sh --metal-debug: metal-api;
// --shader-validation: metal-api and metal-shader), so the merge can tell an
// instrumented run from a normal one. `--static-gates skipped` (a --shader-validation full
// that left lint and the static gates to the plain full) is kept as `staticGates`. `--pri` is run-pri.mjs's per process list
// (a full run's harness priority across the run), kept as `pri`. golden: a wrapper that stopped before
// golden-path.mjs ran. A test verdict that counted no test (passed, failed and
// skipped all 0) and stopped only on timeout, no-results, no-tests, aborted or held
// carries `ranNothing: true`: no verdict on the tree. `--timing`: the run's load (parseTiming).
// `--waves` (test.ps1's shards): kept as `waves`, with the slowest suites (wavesProblem: what is red); `held`: scripts/shard-waves.ps1.

import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runnerResults } from "./runner-results.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const MESSAGE_CHARS = 600

function git(...args) {
    try { return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() } catch { return null }
}

/** Write `fields` under the run's identity, whole (temp file, then rename). */
export function writeVerdict(file, fields) {
    const status = git("status", "--porcelain")
    const verdict = {
        sha: git("rev-parse", "HEAD"),
        dirty: status === null ? null : status !== "",
        platform: process.platform === "win32" ? "windows" : process.platform === "darwin" ? "mac" : process.platform,
        at: new Date().toISOString(),
        ...fields,
    }
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(`${file}.tmp`, JSON.stringify(verdict, null, 2) + "\n")
    renameSync(`${file}.tmp`, file)
    return verdict
}

/** A failure's message, cut to a size the merge can quote. */
export const shortMessage = s => String(s ?? "").trim().slice(0, MESSAGE_CHARS)

/** Failed tests across blocks, one entry per test; `times` when a repeat failed it again. */
export function failedTests(blocks) {
    const byKey = new Map()
    const add = (file, suite, t) => {
        const key = JSON.stringify([file, suite, t.name])
        const seen = byKey.get(key)
        if (seen) { seen.times = (seen.times ?? 1) + 1; return }
        byKey.set(key, { file, suite, name: t.name, message: shortMessage(t.error) })
    }
    for (const b of blocks) {
        for (const s of b.suites ?? []) for (const t of s.tests ?? []) if (t.status === "failed") add(s.file ? `js/tests/${s.file}.tsx` : null, s.name, t)
        for (const t of b.standalone ?? []) if (t.status === "failed") add(null, null, t)
    }
    return [...byKey.values()]
}

/** Every test's skip(reason) tally across blocks, by reason. */
export function skipReasons(blocks) {
    const tally = {}
    const add = t => { if (t.status === "skipped" && t.reason) tally[t.reason] = (tally[t.reason] ?? 0) + 1 }
    for (const b of blocks) {
        for (const s of b.suites ?? []) for (const t of s.tests ?? []) add(t)
        for (const t of b.standalone ?? []) add(t)
    }
    return tally
}

/** Each test that declared `mustRun`, with its status in each block it ran in. */
export function mustRunTests(blocks) {
    const out = []
    const add = (file, suite, t) => {
        if (!t.mustRun) return
        out.push({ file, suite, name: t.name, status: t.status, ...(t.reason ? { reason: t.reason } : {}) })
    }
    for (const b of blocks) {
        for (const s of b.suites ?? []) for (const t of s.tests ?? []) add(s.file ? `js/tests/${s.file}.tsx` : null, s.name, t)
        for (const t of b.standalone ?? []) add(null, null, t)
    }
    return out
}

const NUMERIC = new Set(["code", "run", "stop", "stops"])
/** `--timing judged=... load=... max=... waited=...` (test.sh --timing): the run's load. Not
 *  judged (the load passed its threshold, #1261) is neither a pass nor a fail: its tests give
 *  no reason and `green` is null (a gate, tsc or build red still makes it false). */
function parseTiming(args) {
    const i = args.indexOf("--timing")
    if (i === -1) return undefined
    const t = {}
    for (let j = i + 1; j < args.length && !args[j].startsWith("--"); j++) {
        const [k, ...v] = args[j].split("=")
        const value = v.join("=")
        t[k] = k === "judged" ? value !== "false" : value !== "" && !Number.isNaN(Number(value)) ? Number(value) : value
    }
    return { judged: t.judged !== false, load: t.load ?? null, max: t.max ?? null, waitedMin: t.waited ?? 0 }
}
/** The reasons a run that counted no test can stop on and still be no verdict (`ranNothing`). */
const RAN_NOTHING_KINDS = new Set(["timeout", "no-results", "no-tests", "aborted", "held"])

/** `--reason kind key=value ...` groups, in order. */
function parseReasons(args) {
    const reasons = []
    for (let i = 0; i < args.length; i++) {
        if (args[i] !== "--reason") continue
        const r = { kind: args[++i] }
        while (i + 1 < args.length && !args[i + 1].startsWith("--")) {
            const [k, ...v] = args[++i].split("=")
            const value = v.join("=")
            r[k] = NUMERIC.has(k) && /^-?\d+$/.test(value) ? Number(value) : value
        }
        reasons.push(r)
    }
    return reasons
}

/** `--wave shards=... seconds=... build=... [cut=...] [held=...]` groups, in order. */
export function parseWaves(args) {
    const waves = []
    for (let i = 0; i < args.length; i++) {
        if (args[i] !== "--wave") continue
        const w = {}
        while (i + 1 < args.length && !args[i + 1].startsWith("--")) {
            const [k, ...v] = args[++i].split("=")
            w[k] = v.join("=")
        }
        const list = s => s ? s.split(",") : []
        waves.push({ shards: list(w.shards), seconds: Number(w.seconds ?? NaN), build: w.build ?? null, cut: list(w.cut), ...(w.held ? { held: Number(w.held) } : {}) })
    }
    return waves
}

/** Why the waves are not one whole run of one build, or null. `shards`: the shards the run
 *  must hold ("1/6" ...); `blocks`: the results it wrote, whose `shardPlan` ("0/6 ...", from 0)
 *  must name the same shards. */
export function wavesProblem(waves, count, shards, blocks) {
    if (waves.length !== count) return `${waves.length} of ${count} waves ran`
    const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
    const ran = waves.flatMap(w => w.shards)
    if (!same(ran, shards)) return `the waves ran shards ${ran.join(", ") || "none"}, not ${shards.join(", ")}`
    const wrote = blocks.map(b => /^(\d+)\/(\d+) /.exec(b.shardPlan ?? "")).map(m => m ? `${Number(m[1]) + 1}/${m[2]}` : "?")
    if (!same(wrote, shards)) return `results came from shards ${wrote.join(", ") || "none"}, not ${shards.join(", ")}`
    const cut = waves.flatMap(w => w.cut)
    if (cut.length) return `shards cut at the deadline: ${cut.join(", ")}`
    if (waves.some(w => !w.build) || new Set(waves.map(w => w.build)).size !== 1) return `the waves ran different builds: ${waves.map(w => w.build).join(", ")}`
    return null
}

/** The run's slowest suites, by their tests' time. */
export function slowestSuites(blocks, n = 10) {
    return blocks.flatMap(b => (b.suites ?? []).map(s => ({
        file: s.file ? `js/tests/${s.file}.tsx` : null, suite: s.name,
        seconds: Math.round((s.tests ?? []).reduce((ms, t) => ms + (t.duration ?? 0), 0) / 100) / 10,
    }))).sort((a, b) => b.seconds - a.seconds).slice(0, n)
}

/** A value that is another flag means an empty one was dropped on the way. */
function option(args, name) {
    const i = args.indexOf(name), v = args[i + 1]
    return i === -1 || v === undefined || v.startsWith("--") ? undefined : v
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [what, ...args] = process.argv.slice(2)
    const out = option(args, "--out")
    if (!out || (what !== "test" && what !== "golden")) {
        console.error("usage: run-verdict.mjs test|golden --out <file> [...] (see the header)")
        process.exit(2)
    }
    const timing = parseTiming(args)
    // A not-judged run's test failures are no reason, nor the binary's exit 1 that they cause
    // (test.sh adds neither; this holds for any caller).
    const reasons = parseReasons(args).filter(r => !(timing?.judged === false && (r.kind === "tests" || (r.kind === "binary-exit" && r.code === 1))))
    if (what === "golden") {
        const failed = reasons.map(r => ({ step: r.kind, message: shortMessage(r.message) }))
        writeVerdict(out, { mode: option(args, "--mode") ?? "golden", green: false, passed: 0, failed, known: [], stale: [] })
    } else {
        const input = option(args, "--input")
        const text = input === "-" ? readFileSync(0, "utf8") : input && existsSync(input) ? readFileSync(input, "utf8") : ""
        const blocks = runnerResults(text)
        const sum = k => blocks.reduce((n, b) => n + (b[k] ?? 0), 0)
        const gates = reasons.some(r => r.kind === "gate") ? (await import("./run-gates.mjs")).GATES : []
        for (const r of reasons) {
            if (r.kind === "gate") r.key = gates.find(g => g.red === r.label)?.key ?? null
            if (r.kind === "tests") r.failed = failedTests(blocks)
            if (r.kind === "under-coverage") r.suites = blocks.reduce((a, b) => (b.conditionalSkippedNames?.length ?? 0) > a.length ? b.conditionalSkippedNames : a, [])
        }
        const mode = option(args, "--mode") ?? "full"
        const waveCount = Number(option(args, "--waves") ?? 0)
        const waves = parseWaves(args)
        if (waveCount > 0 && reasons.length === 0) {
            const total = Number(option(args, "--parallel") ?? 1)
            const shards = mode === "shard" ? [option(args, "--shard")] : Array.from({ length: total }, (_, i) => `${i + 1}/${total}`)
            const message = wavesProblem(waves, waveCount, shards, blocks)
            if (message) reasons.push({ kind: "waves", message })
        }
        const instruments = args.flatMap((a, i) => a === "--instrument" && args[i + 1] && !args[i + 1].startsWith("--") ? [args[i + 1]] : [])
        const mustRun = mustRunTests(blocks)
        const staticGates = option(args, "--static-gates")
        const priFile = option(args, "--pri")
        const filterFile = option(args, "--filter-file")
        let pri
        try { pri = priFile ? JSON.parse(readFileSync(priFile, "utf8")) : undefined } catch { pri = null }
        const counts = { passed: sum("passed"), failed: sum("failed"), skipped: sum("skipped") }
        writeVerdict(out, {
            mode: mode === "shard" ? `shard ${option(args, "--shard")}` : mode,
            ...(mode === "filtered" ? { filter: filterFile ? readFileSync(filterFile, "utf8") : option(args, "--filter") ?? "" } : {}),
            parallel: Math.max(1, Number(option(args, "--parallel") ?? 1) || 1),
            repeat: Number(option(args, "--repeat") ?? 1),
            ...(instruments.length ? { instruments } : {}),
            ...(staticGates ? { staticGates } : {}),
            ...(waveCount > 0 ? { waves, slowestSuites: slowestSuites(blocks) } : {}),
            counts,
            skips: skipReasons(blocks),
            ...(mustRun.length ? { mustRun } : {}),
            ...(pri !== undefined ? { pri } : {}),
            // No test counted and only the test step's stops as reasons: the
            // run judged nothing, so it is no verdict on the tree, never green
            // and never a red of its tests. A build, setup, tsc or gate red
            // stays a red of the tree.
            // A gates-only run (--affected, no test to run) is a verdict of its gates, not "ran nothing".
            ...(mode !== "gates" && counts.passed + counts.failed + counts.skipped === 0 && reasons.every(r => RAN_NOTHING_KINDS.has(r.kind)) ? { ranNothing: true } : {}),
            ...(timing ? { timing } : {}),
            green: timing?.judged === false && reasons.length === 0 ? null : reasons.length === 0,
            reasons,
        })
    }
}
