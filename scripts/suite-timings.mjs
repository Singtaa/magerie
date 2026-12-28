#!/usr/bin/env node
// suite-timings.mjs: refresh js/tests/framework/suite-timings.json, the
// per-suite estimates the runner shards a parallel run by (shard-plan.ts).
//
//   node scripts/suite-timings.mjs --update            from build/last-suite-times.txt
//   node scripts/suite-timings.mjs --update <log...>   from raw test output (shard logs)
//   node scripts/suite-timings.mjs <log...>            print what it would write, change nothing
//   ... --windows                                      the Windows column instead of macOS's
//   node scripts/suite-timings.mjs --local [--windows]  this machine's own timings, build/suite-timings.local.json
//
// Input: build/last-suite-times.txt, the runner's per-suite lines from a full
// run (test.sh, test.ps1). One column per platform (#822 item 29): `suites`
// (Mac), `windows` (--windows); a refresh leaves the other column alone.
// A column names every suite, fast ones too, and is listed under `complete`:
// a suite it lacks is new and planned at its mean suite time (shard-plan.ts).
// --local: build/suite-timings.local.json, merged over its prior content;
// test.sh and test.ps1 write it after every full run, and build.js lays it
// over the committed table. Refresh the committed column when the slowest
// shard drifts well past the others, and commit it.

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const TABLE = path.join(ROOT, "js", "tests", "framework", "suite-timings.json")
const DEFAULT_INPUT = path.join(ROOT, "build", "last-suite-times.txt")
// The least a suite is recorded at: the runner's default for a suite.
const MIN_MS = 10
const LOCAL = path.join(ROOT, "build", "suite-timings.local.json")
// A full run has thousands of suites; fewer means a filtered or broken run.
const MIN_SUITES = 1000

const args = process.argv.slice(2)
const update = args.includes("--update")
const local = args.includes("--local")
const column = args.includes("--windows") ? "windows" : "suites"
const inputs = args.filter(a => a !== "--update" && a !== "--windows" && a !== "--local")
if (inputs.length === 0) inputs.push(DEFAULT_INPUT)

// The runner's top-level suite line (runner.ts runTests): a pass or a fail.
// A suite with no tests prints "  · <suite> (no tests, Xms)" and is timed too.
// A native stderr line with no newline can land in front of it ("[FRAME-STALL]
// ... while   ✓ <suite> ..."), so the start is not anchored.
const LINE = /(?:^|\s)(?:[✓✗] (.+) \(\d+(?:\/\d+)? passed(?:, \d+ skipped)?|· (.+) \(no tests), (\d+)ms\)$/
const seen = new Map()
let lines = 0
for (const file of inputs) {
    if (!fs.existsSync(file)) {
        console.error(`suite-timings: no ${file} (run a full ./test.sh first, or name raw test output)`)
        process.exit(1)
    }
    // test.ps1 writes the file with CRLF line ends.
    for (const l of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        const m = LINE.exec(l)
        if (!m) continue
        lines++
        const name = m[1] ?? m[2]
        const s = seen.get(name) ?? { sum: 0, n: 0 }
        s.sum += Number(m[3])
        s.n++
        seen.set(name, s)
    }
}
if (lines < MIN_SUITES) {
    console.error(`suite-timings: only ${lines} suite lines in ${inputs.join(", ")}; a full run has thousands. Not writing.`)
    process.exit(1)
}

const suites = {}
for (const name of [...seen.keys()].sort()) {
    const { sum, n } = seen.get(name)
    suites[name] = Math.max(MIN_MS, Math.round(sum / n / 10) * 10)
}
const total = Object.values(suites).reduce((a, b) => a + b, 0)
const label = column === "windows" ? "Windows" : "macOS"
if (local) {
    // Merged over what the file had: a suite this run did not reach keeps its
    // last measured time.
    let prior = {}
    try { if (fs.existsSync(LOCAL)) prior = JSON.parse(fs.readFileSync(LOCAL, "utf8")) } catch { prior = {} }
    const out = { [column]: { ...(prior[column] ?? {}), ...suites }, complete: [column] }
    fs.mkdirSync(path.dirname(LOCAL), { recursive: true })
    fs.writeFileSync(LOCAL, JSON.stringify(out) + "\n")
    console.log(`suite-timings: ${Object.keys(suites).length} suites measured (${Math.round(total / 1000)} s), ${Object.keys(out[column]).length} in ${path.relative(ROOT, LOCAL)}, the ${label} column`)
    process.exit(0)
}
// The other platform's column stays as it is.
const prior = fs.existsSync(TABLE) ? JSON.parse(fs.readFileSync(TABLE, "utf8")) : {}
const table = {
    about: "Per-suite estimates (ms) for sharding a parallel run, one column per platform: suites (macOS) and windows. js/tests/framework/shard-plan.ts reads them; scripts/suite-timings.mjs writes them (--windows for the Windows column). A column listed under complete names every suite its run measured, so a suite it lacks is new and is planned at its mean suite time; in another column a suite not named gets 10 ms.",
    suites: prior.suites ?? {},
    windows: prior.windows ?? {},
    complete: [...new Set([...(prior.complete ?? []), column])].sort(),
}
table[column] = suites
console.log(`suite-timings: ${lines} suite lines, ${seen.size} names (${Math.round(total / 1000)} s), the ${label} column`)
if (update) {
    fs.writeFileSync(TABLE, JSON.stringify(table, null, 1) + "\n")
    console.log(`suite-timings: wrote ${path.relative(ROOT, TABLE)}`)
}
