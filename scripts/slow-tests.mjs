#!/usr/bin/env node
// slow-tests.mjs — print the slowest tests of a run.
//
// Reads the runner's JSON blocks (runner-results.mjs) from stdin; every
// shard's block is parsed, so it works on --parallel output too.
// test.sh / test.ps1 pipe the run output through this after a full run so the
// cost of the suite is visible where it accrues, not just as one total.
//
//   echo "$OUTPUT" | node scripts/slow-tests.mjs [N]      (default N = 10)

import { readFileSync } from "node:fs"
import { runnerResults } from "./runner-results.mjs"

const n = parseInt(process.argv[2] || "10", 10)
const text = readFileSync(0, "utf8")
const rows = []
let totalMs = 0
for (const out of runnerResults(text)) {
    for (const t of out.standalone || []) if (t.duration) { rows.push([t.duration, t.name]); totalMs += t.duration }
    for (const s of out.suites || []) for (const t of s.tests || []) if (t.duration) { rows.push([t.duration, `${s.name} > ${t.name}`]); totalMs += t.duration }
}
if (rows.length === 0) process.exit(0)
rows.sort((a, b) => b[0] - a[0])
const top = rows.slice(0, n)
const topMs = top.reduce((a, r) => a + r[0], 0)
console.log(`Slowest ${top.length} of ${rows.length} tests (${(topMs / 1000).toFixed(1)}s of ${(totalMs / 1000).toFixed(1)}s test time):`)
for (const [ms, name] of top) console.log(`  ${String(ms).padStart(6)}ms  ${name}`)
