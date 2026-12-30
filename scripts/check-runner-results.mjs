#!/usr/bin/env node
// check-runner-results.mjs: every reader of the runner's results blocks finds a
// shard's JSON wherever it sits after its marker (#1282).
//
// A test log carries stdout and stderr together, so a native stderr line (a
// "[FRAME-STALL]" from MainLoop.cpp) can land between __TEST_RESULTS_JSON__
// and its JSON. On 18 Nov one did, and every reader parsed only the line after
// the marker: the verdict, the slowest list, the swept textures and the writes
// budget each dropped that shard whole, its 3 failed tests included.
//
// Plants runner output with four blocks (a clean one; one with a stderr line
// between marker and JSON; one cut off, its JSON never finished and no end
// marker; a clean one after it), in LF and in CRLF, and runs the real readers
// on it: runner-results.mjs itself, run-verdict.mjs (the verdict: counts and
// the failed test), slow-tests.mjs, swept-textures.mjs and test-writes.mjs.
// Each must see the three whole blocks, and only those.
// Then test.ps1's waves: a verdict is green only for one run of every shard on one build.
// Run by test.sh and test.ps1 with the other static gates (scripts/run-gates.mjs).

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const script = name => path.join(ROOT, "scripts", name)
const MB = 1024 * 1024

const block = obj => ["__TEST_RESULTS_JSON__", JSON.stringify(obj), "__END_TEST_RESULTS_JSON__"]
const suite = (file, test, extra = {}) => ({ name: `${file} suite`, file, tests: [test], ...extra })
const A = { passed: 2, failed: 0, skipped: 1, duration: 10, textureSweep: "free", bytesWritten: 2 * MB,
    suites: [suite("a.test", { name: "a quick one", status: "passed", duration: 5 }, { texturesSwept: { count: 1, bytes: MB }, bytesWritten: MB })] }
const B = { passed: 1, failed: 1, skipped: 0, duration: 9000, textureSweep: "free", bytesWritten: 4 * MB,
    suites: [suite("b.test", { name: "the slow one that failed", status: "failed", duration: 9000, error: "Expected 0 to be greater than 2" }, { texturesSwept: { count: 7, bytes: 7 * MB }, bytesWritten: 3 * MB })] }
const C = { passed: 50, failed: 9, skipped: 0, duration: 1, bytesWritten: 50 * MB,
    suites: [suite("c.test", { name: "never whole", status: "failed", duration: 50000, error: "lost" }, { texturesSwept: { count: 50, bytes: 50 * MB }, bytesWritten: 50 * MB })] }
const D = { passed: 3, failed: 0, skipped: 0, duration: 7, textureSweep: "free", bytesWritten: 1 * MB,
    suites: [suite("d.test", { name: "after the cut", status: "passed", duration: 7 })] }

const lines = [
    "[test.ps1] shard 1/4 (pid 1, exit 0)", "Magerie Test Runner", ...block(A),
    "[test.ps1] shard 2/4 (pid 2, exit 1)", "__TEST_RESULTS_JSON__", "[FRAME-STALL] MainThreadQueue pending 248 ms while paused", JSON.stringify(B), "__END_TEST_RESULTS_JSON__",
    "[test.ps1] shard 3/4 (pid 3, exit 1)", "__TEST_RESULTS_JSON__", JSON.stringify(C).slice(0, 80),
    "[test.ps1] shard 4/4 (pid 4, exit 0)", ...block(D),
]
const WANT = { passed: 6, failed: 1, skipped: 1, blocks: [2, 1, 3] }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "runner-results-check-"))
const problems = []
const run = (name, args, input) => spawnSync(process.execPath, [script(name), ...args], { input, encoding: "utf8", cwd: ROOT })
const { runnerResults } = await import(pathToFileURL(script("runner-results.mjs")).href)

for (const [eol, label] of [["\n", "LF"], ["\r\n", "CRLF"]]) {
    const text = lines.join(eol) + eol
    const expect = (what, ok, got) => ok ? console.log(`  ok  ${label} ${what}`) : problems.push(`${label} ${what}: got ${got}`)

    const passedEach = runnerResults(text).map(b => b.passed)
    expect("runnerResults reads blocks A, B and D", JSON.stringify(passedEach) === JSON.stringify(WANT.blocks), JSON.stringify(passedEach))

    const input = path.join(tmp, `output-${label}.txt`), out = path.join(tmp, `verdict-${label}.json`)
    fs.writeFileSync(input, text)
    const v = run("run-verdict.mjs", ["test", "--out", out, "--input", input, "--mode", "full", "--parallel", "4", "--reason", "tests"])
    let verdict = null
    try { verdict = JSON.parse(fs.readFileSync(out, "utf8")) } catch { /* no verdict written */ }
    const c = verdict?.counts
    expect("run-verdict counts every whole block", c && c.passed === WANT.passed && c.failed === WANT.failed && c.skipped === WANT.skipped, JSON.stringify(c ?? `exit ${v.status}: ${v.stderr.trim()}`))
    const failed = verdict?.reasons?.find(r => r.kind === "tests")?.failed ?? []
    expect("run-verdict names B's failed test", failed.length === 1 && failed[0].name === "the slow one that failed" && failed[0].file === "js/tests/b.test.tsx", JSON.stringify(failed))

    const slow = run("slow-tests.mjs", ["2"], text).stdout
    expect("slow-tests ranks B's test first", /Slowest 2 of 3 tests/.test(slow) && slow.split("\n")[1]?.includes("the slow one that failed"), JSON.stringify(slow.trim().split("\n").slice(0, 2)))

    const swept = run("swept-textures.mjs", ["5"], text).stdout
    expect("swept-textures totals A and B", /freed by the runner: 8 in 2 files, 8 MB/.test(swept), JSON.stringify(swept.split("\n")[0]))

    const writes = run("test-writes.mjs", [], text).stdout
    expect("test-writes totals A, B and D", /Disk writes \(#1158\): 7\.0 MB over 3 shard\(s\); largest shard 4\.0 MB/.test(writes), JSON.stringify(writes.split("\n")[0]))
}
// A gates-only run (test.sh --affected with no test to run, #1425): a verdict of its gates, never ranNothing.
{
    const expect = (what, ok, got) => ok ? console.log(`  ok  gates ${what}`) : problems.push(`gates ${what}: got ${got}`)
    const empty = path.join(tmp, "empty.txt"), out = path.join(tmp, "verdict-gates.json")
    fs.writeFileSync(empty, "")
    const read = () => { try { return JSON.parse(fs.readFileSync(out, "utf8")) } catch { return null } }
    run("run-verdict.mjs", ["test", "--out", out, "--input", empty, "--mode", "gates"])
    let v = read()
    expect("green gates: mode gates, green, no ranNothing", v?.mode === "gates" && v.green === true && !v.ranNothing, JSON.stringify(v && { mode: v.mode, green: v.green, ranNothing: v.ranNothing }))
    run("run-verdict.mjs", ["test", "--out", out, "--input", empty, "--mode", "gates", "--reason", "gate", "label=comment-hygiene"])
    v = read()
    expect("a red gate: red with the gate reason, no ranNothing", v?.green === false && !v.ranNothing && v.reasons?.[0]?.kind === "gate", JSON.stringify(v && { green: v.green, ranNothing: v.ranNothing, reasons: v.reasons }))
    run("run-verdict.mjs", ["test", "--out", out, "--input", empty, "--mode", "filtered", "--reason", "aborted", "code=2"])
    v = read()
    expect("an aborted filtered run with no test stays ranNothing", v?.ranNothing === true && v.green === false, JSON.stringify(v && { green: v.green, ranNothing: v.ranNothing }))
    // test.ps1 -Affected: more names than a Windows command line holds.
    const many = Array.from({ length: 1500 }, (_, i) => `js/tests/some-feature-${i}.test.tsx`).join(",")
    const list = `${empty}.filter.txt`
    fs.writeFileSync(list, many)
    run("run-verdict.mjs", ["test", "--out", out, "--input", empty, "--mode", "filtered", "--filter-file", list, "--reason", "aborted", "code=2"])
    v = read()
    expect("a long filter comes whole from its file", v?.filter === many, `${v?.filter?.length} of ${many.length} characters`)
}
// test.ps1's shards in waves (run-verdict.mjs wavesProblem).
{
    const input = path.join(tmp, "waves.txt"), out = path.join(tmp, "verdict-waves.json")
    const results = shards => shards.flatMap(i => block({ passed: 1, failed: 0, skipped: 0, shardPlan: `${i - 1}/4 1/4 abcd`,
        suites: [suite(`w${i}.test`, { name: "one", status: "passed", duration: i * 1000 })] })).join("\n")
    const wave = (shards, build = "b1", ...more) => ["--wave", `shards=${shards.map(i => `${i}/4`).join(",")}`, "seconds=60", `build=${build}`, ...more]
    const cases = [
        ["both waves, one build", [1, 2, 3, 4], [...wave([1, 2]), ...wave([3, 4])], null],
        ["the second wave never ran", [1, 2], wave([1, 2]), /1 of 2 waves/],
        ["the second wave is the first again", [1, 2, 1, 2], [...wave([1, 2]), ...wave([1, 2])], /not 1\/4, 2\/4, 3\/4, 4\/4/],
        ["the second wave wrote no results", [1, 2], [...wave([1, 2]), ...wave([3, 4])], /results came from shards 1\/4, 2\/4,/],
        ["rebuilt between the waves", [1, 2, 3, 4], [...wave([1, 2]), ...wave([3, 4], "b2")], /different builds/],
        ["a shard cut at the deadline", [1, 2, 3, 4], [...wave([1, 2], "b1", "cut=2/4"), ...wave([3, 4])], /cut at the deadline: 2\/4/],
    ]
    for (const [what, wrote, args, want] of cases) {
        fs.writeFileSync(input, results(wrote))
        run("run-verdict.mjs", ["test", "--out", out, "--input", input, "--mode", "full", "--parallel", "4", "--waves", "2", ...args])
        const v = JSON.parse(fs.readFileSync(out, "utf8")), why = v.reasons.find(r => r.kind === "waves")?.message
        const ok = want ? v.green === false && want.test(why ?? "") : v.green === true && v.waves.length === 2 && v.waves[1].seconds === 60 && v.slowestSuites[0].file === "js/tests/w4.test.tsx"
        if (ok) console.log(`  ok  waves ${what}`)
        else problems.push(`waves ${what}: got ${JSON.stringify({ green: v.green, reasons: v.reasons, waves: v.waves })}`)
    }
    // A wave stopped for a hot PC and run again (shard-waves.ps1): its results are the second run's, all green.
    const held = (what, wrote, args, ok) => {
        fs.writeFileSync(input, results(wrote))
        run("run-verdict.mjs", ["test", "--out", out, "--input", input, "--mode", "full", "--parallel", "4", "--waves", "2", ...args])
        const v = JSON.parse(fs.readFileSync(out, "utf8"))
        if (ok(v)) console.log(`  ok  held ${what}`)
        else problems.push(`held ${what}: got ${JSON.stringify({ green: v.green, ranNothing: v.ranNothing, reasons: v.reasons, waves: v.waves })}`)
    }
    const rerun = [...wave([1, 2]), ...wave([3, 4], "b1", "held=2")]
    held("a wave run again counts its stops, the other has none", [1, 2, 3, 4], rerun, v => v.green === true && v.waves[1].held === 2 && !("held" in v.waves[0]))
    held("a red from before the stop stays red", [1, 2, 3, 4], [...rerun, "--reason", "held-red", "shard=3/4", "stop=1", "test=planted (5ms)"],
        v => v.green === false && v.counts.failed === 0 && v.reasons[0].kind === "held-red" && v.reasons[0].test === "planted (5ms)" && v.reasons[0].stop === 1)
    held("the run it ended is red, its first wave counted", [1, 2], [...wave([1, 2]), "--reason", "held", "shards=3/4,4/4", "stops=3"], v => v.green === false && !v.ranNothing && v.counts.passed === 2)
    held("a run it ended before any test judged nothing", [], ["--reason", "held", "shards=1/4,2/4", "stops=3"], v => v.green === false && v.ranNothing === true)
    held("a red from before the stop is a verdict, though no test counted", [], ["--reason", "held-red", "shard=1/4", "stop=1", "test=planted", "--reason", "held", "shards=1/4", "stops=3"], v => v.green === false && !v.ranNothing)
}
fs.rmSync(tmp, { recursive: true, force: true })
if (problems.length) {
    for (const m of problems) console.error(`  FAIL ${m}`)
    process.exit(1)
}
