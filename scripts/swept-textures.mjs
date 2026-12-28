#!/usr/bin/env node
// swept-textures.mjs: the textures a run's suites left alive (#1271).
//
// Reads the runner's JSON blocks (runner-results.mjs) from stdin, one per
// shard. After each top-level suite's teardown the runner frees
// every texture made since the suite began and records what it freed on the
// suite (`texturesSwept`: count and bytes); a run with
// MAGERIE_TEXTURE_SWEEP=count records them and frees nothing. Prints the
// run's total and the test files that left the most. A file whose tests
// release what they make and unmount what they mount leaves nothing, so a row
// here is a test that never let go, or the app keeping a texture past the
// element or node that made it. Not a gate.
//
//   echo "$OUTPUT" | node scripts/swept-textures.mjs [N]      (default N = 10)

import { readFileSync } from "node:fs"
import { runnerResults } from "./runner-results.mjs"

const n = parseInt(process.argv[2] || "10", 10)
const MB = 1024 * 1024
const byFile = new Map()
let mode = ""
for (const out of runnerResults(readFileSync(0, "utf8"))) {
    if (out.textureSweep) mode = out.textureSweep
    for (const s of out.suites || []) {
        if (!s.texturesSwept) continue
        const file = s.file || s.name
        const sum = byFile.get(file) ?? { count: 0, bytes: 0 }
        sum.count += s.texturesSwept.count
        sum.bytes += s.texturesSwept.bytes
        byFile.set(file, sum)
    }
}
if (byFile.size === 0) process.exit(0)
const rows = [...byFile].sort((a, b) => b[1].bytes - a[1].bytes)
const total = rows.reduce((t, [, r]) => ({ count: t.count + r.count, bytes: t.bytes + r.bytes }), { count: 0, bytes: 0 })
const verb = mode === "count" ? "counted, not freed (MAGERIE_TEXTURE_SWEEP=count)" : "freed by the runner"
console.log(`Textures suites left alive, ${verb}: ${total.count} in ${rows.length} files, ${(total.bytes / MB).toFixed(0)} MB. The ${Math.min(n, rows.length)} largest:`)
for (const [file, r] of rows.slice(0, n)) console.log(`  ${(r.bytes / MB).toFixed(0).padStart(6)} MB  ${String(r.count).padStart(5)}  ${file}`)
