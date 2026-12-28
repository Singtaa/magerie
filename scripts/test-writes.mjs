#!/usr/bin/env node
// test-writes.mjs: where a run's disk writes go (#1158).
//
// Reads the runner's JSON blocks (runner-results.mjs) from stdin, one per
// shard. Each suite carries the bytes its process wrote while
// it ran (`bytesWritten`, macOS logical writes / Windows write transfer count,
// magerie._processBytesWrittenForTests), and each block the shard's total.
// Prints the run's total and the heaviest test files. With --budget-mb N it
// exits 1 when the run's total passes N MB, whatever its shard count. A full
// run passes --budget: this platform's BUDGET_MB, set from a measured full
// with headroom (Windows counts every write call, so it has its own).
//
//   echo "$OUTPUT" | node scripts/test-writes.mjs [--top N] [--budget-mb N | --budget]

import { readFileSync } from "node:fs"
import { runnerResults } from "./runner-results.mjs"

const args = process.argv.slice(2)
const opt = (name, dflt) => {
    const i = args.indexOf(name)
    return i >= 0 && args[i + 1] !== undefined ? Number(args[i + 1]) : dflt
}
const top = opt("--top", 15)
const BUDGET_MB = {
    // A full wrote 1109 MB after #1158's cuts (2250 MB before them); about
    // 25% over that. Most of what is left is the store's own amplification:
    // a staged MB is written four to five times on its way into a file.
    darwin: 1400,
    // Two Windows fulls wrote 910 and 904 MB (largest shard 306 MB); about
    // 25% over the higher.
    win32: 1150,
}
const budgetMB = args.includes("--budget") ? BUDGET_MB[process.platform] ?? 0 : opt("--budget-mb", 0)

const MB = 1024 * 1024
const byFile = new Map()
const shards = []
for (const out of runnerResults(readFileSync(0, "utf8"))) {
    let inSuites = 0
    for (const s of out.suites || []) {
        if (typeof s.bytesWritten !== "number") continue
        const key = s.file || s.name
        byFile.set(key, (byFile.get(key) ?? 0) + s.bytesWritten)
        inSuites += s.bytesWritten
    }
    if (typeof out.bytesWritten === "number") shards.push({ total: out.bytesWritten, inSuites })
}
if (shards.length === 0) process.exit(0)

const total = shards.reduce((a, s) => a + s.total, 0)
const mb = b => (b / MB).toFixed(1)
console.log(`Disk writes (#1158): ${mb(total)} MB over ${shards.length} shard(s); ` +
    `largest shard ${mb(Math.max(...shards.map(s => s.total)))} MB` +
    (budgetMB > 0 ? ` (budget ${budgetMB} MB)` : ""))
const outside = shards.reduce((a, s) => a + s.total - s.inSuites, 0)
console.log(`  ${mb(outside).padStart(8)} MB  (startup and between suites)`)
for (const [file, bytes] of [...byFile].sort((a, b) => b[1] - a[1]).slice(0, top)) {
    console.log(`  ${mb(bytes).padStart(8)} MB  ${file}`)
}
if (budgetMB > 0 && total > budgetMB * MB) {
    console.log(`✗ The run wrote ${mb(total)} MB, past its ${budgetMB} MB budget (#1158). ` +
        "Cut it at the files above: delete what a test writes, write smaller fixtures, keep a file the test only reads back in memory. " +
        "Raise BUDGET_MB in scripts/test-writes.mjs only with the reason.")
    process.exit(1)
}
