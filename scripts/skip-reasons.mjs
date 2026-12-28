#!/usr/bin/env node
// skip-reasons.mjs: the run's skip(reason) tally across shards (a sharded
// run's shard output never reaches the console), held against the platform's
// baseline on a full run (#922 M12). A skip that says a seam or a hook is
// missing on the platform the test is for is a test that is not testing (#899).
//
//   echo "$OUTPUT" | node scripts/skip-reasons.mjs [--baseline <file>]
//       exit 2: a new reason, or more skips of one than the baseline holds
//   node scripts/skip-reasons.mjs --update-baseline <file> [<verdict>]
//       a full run's tally (default build/test-verdict.json) as the baseline
//
// Keys that depend on the launch or the box, not the tree, are reported,
// never held: "run: " (runState), "not in this run: " (notInRun, the shard
// plan) and "not built: " (notBuilt, a local fixture). js/tests/framework/skips.ts.

import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { skipReasons } from "./run-verdict.mjs"
import { runnerResults } from "./runner-results.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")

const args = process.argv.slice(2)
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null }
const total = tally => Object.values(tally).reduce((a, n) => a + n, 0)
const held = reason => !/^(run|not in this run|not built): /.test(reason)

const update = option("--update-baseline")
if (update) {
    const from = args[args.indexOf("--update-baseline") + 2] ?? join(ROOT, "build", "test-verdict.json")
    const verdict = JSON.parse(readFileSync(from, "utf8"))
    if (verdict.mode !== "full") {
        console.error(`${from} is a ${verdict.mode} run: a baseline takes a full run's tally.`)
        process.exit(1)
    }
    const tally = Object.fromEntries(Object.entries(verdict.skips ?? {}).filter(([r]) => held(r)).sort((a, b) => a[0].localeCompare(b[0])))
    writeFileSync(update, JSON.stringify(tally, null, 4) + "\n")
    console.log(`${update}: ${total(tally)} skip(s), ${Object.keys(tally).length} reason(s), from ${from} (${verdict.sha?.slice(0, 9)}).`)
    process.exit(0)
}

const tally = skipReasons(runnerResults(readFileSync(0, "utf8")))
const rows = Object.entries(tally).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
if (rows.length) {
    console.log(`  ${total(tally)} test(s) skipped via skip(reason), ${rows.length} reason(s): ${rows.map(([r, n]) => `${r} x${n}`).join("; ")}`)
}

const baselineFile = option("--baseline")
if (!baselineFile) process.exit(0)
let baseline
try {
    baseline = JSON.parse(readFileSync(baselineFile, "utf8"))
} catch (e) {
    console.log(`  Skip baseline: cannot read ${baselineFile} (${e.message}).`)
    process.exit(2)
}
const fix = `node scripts/skip-reasons.mjs --update-baseline ${relative(ROOT, resolve(baselineFile))}`
const over = rows.filter(([r, n]) => held(r) && n > (baseline[r] ?? 0))
if (over.length) {
    console.log(`  Skips over the baseline: ${over.map(([r, n]) => `${r} x${n} (baseline ${baseline[r] ?? 0})`).join("; ")}`)
    console.log(`  A test that skips where it ran is not testing (#899): make it run. A skip that is right: ${fix}`)
    process.exit(2)
}
const under = Object.entries(baseline).filter(([r, n]) => (tally[r] ?? 0) < n)
if (under.length) {
    console.log(`  Fewer skips than the baseline: ${under.map(([r, n]) => `${r} x${tally[r] ?? 0} (baseline ${n})`).join("; ")}. Lock it in: ${fix}`)
}
