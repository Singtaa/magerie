#!/usr/bin/env node
// bench-budget.mjs: a bench row may carry a budget (bench(..., { budgetMs }),
// js/tests/bench/runner.ts): a ceiling in milliseconds on its median, on
// every machine, beside --compare's baseline. A row whose median across the
// runs is over its budget fails the bench (exit 1), so a cost that grows
// with a file's shape (a scene's material slots: 135 s on a real tile while
// the small made tile read 0.2 s) cannot pass again. bench.sh and bench.ps1
// run it on every bench.
//
// Each line on stdin is one run's results (the JSON after
// __BENCH_RESULTS_JSON__).

import { readFileSync } from "node:fs"

const lines = readFileSync(0, "utf8").split("\n").map(l => l.trim()).filter(Boolean)
const rows = new Map()   // name -> { budget, medians }
for (const line of lines) {
    let run
    try { run = JSON.parse(line) } catch { continue }
    for (const b of run.benchmarks ?? []) {
        if (typeof b.budgetMs !== "number") continue
        if (!rows.has(b.name)) rows.set(b.name, { budget: b.budgetMs, medians: [] })
        rows.get(b.name).medians.push(b.median)
    }
}
if (rows.size === 0) process.exit(0)
let over = 0
console.log("")
console.log("Budgets (a row's median across the runs, against its ceiling)")
for (const [name, { budget, medians }] of rows) {
    const sorted = [...medians].sort((a, b) => a - b)
    const median = sorted[Math.floor(sorted.length / 2)]
    const ok = median <= budget
    if (!ok) over++
    console.log(`  ${name}: ${median} ms of ${budget} ms  ${ok ? "OK" : "OVER BUDGET"}`)
}
if (over > 0) {
    console.log(`${over} row(s) over budget: find what grew (a file's shape, not the machine: budgets are set far above both platforms' times).`)
    process.exit(1)
}
