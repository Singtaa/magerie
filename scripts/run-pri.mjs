#!/usr/bin/env node
// run-pri.mjs: each test process's scheduling priority across a full run
// test.sh samples `ps` pri of every harness process every 5 s
// from spawn to exit, as "<pid> <label> <pri>" lines (label: the shard, 1/4,
// from its bundle name); this reads them back per process: samples, min, max.
// A process held below the normal band (pri 31: an agent session's launch at 4,
// a background task policy), or an expected shard never sampled, is a red
// reason, so a timing red can be read against the priority it ran at. The
// run context's spawn sample comes before the app holds its activity (main.mm),
// so it cannot show a drop that comes later.
//
//   node scripts/run-pri.mjs --samples <file> --expect <label,...> --out <json>
//       Prints one summary line and one line per problem; writes the per
//       process list (the verdict's `pri`); exits 1 on a problem.
//   node scripts/run-pri.mjs --self-check
//       Planted samples: a normal run passes; a process at 4, one at 30, an
//       expected shard with no sample and an empty file are each refused.

import { readFileSync, realpathSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export const NORMAL_PRI = 31

/** Per process, in label order: { label, pid, samples, min, max }. */
export function summarize(text) {
    const byPid = new Map()
    for (const line of text.split(/\r?\n/)) {
        const m = line.trim().match(/^(\d+)\s+(\S+)\s+(\d+)$/)
        if (!m) continue
        const [, pid, label, p] = m, pri = Number(p)
        const s = byPid.get(pid) ?? { label, pid: Number(pid), samples: 0, min: pri, max: pri }
        s.samples++
        s.min = Math.min(s.min, pri)
        s.max = Math.max(s.max, pri)
        byPid.set(pid, s)
    }
    return [...byPid.values()].sort((a, b) => a.label.localeCompare(b.label, "en", { numeric: true }) || a.pid - b.pid)
}

/** The red reasons in a summary: a process below the band, an expected label never sampled. */
export function problems(procs, expect) {
    const out = []
    for (const p of procs) if (p.min < NORMAL_PRI) out.push(`${p.label} (pid ${p.pid}) ran at pri ${p.min}, below ${NORMAL_PRI}`)
    for (const label of expect) if (!procs.some(p => p.label === label)) out.push(`${label} was never sampled`)
    return out
}

export const line = procs => procs.length
    ? procs.map(p => `${p.label} ${p.min === p.max ? p.min : `${p.min}-${p.max}`} (${p.samples})`).join(", ")
    : "no samples"

function selfCheck() {
    const sample = rows => rows.map(r => r.join(" ")).join("\n") + "\n"
    const normal = sample([[11, "1/2", 31], [12, "2/2", 31], [11, "1/2", 46], [12, "2/2", 46], [11, "1/2", 55], [12, "2/2", 46]])
    const cases = [
        ["a normal run passes", normal, ["1/2", "2/2"], 0],
        ["the band's edge, pri 31, passes", sample([[11, "1/1", 31]]), ["1/1"], 0],
        ["a shard at pri 4 is refused", normal + sample([[12, "2/2", 4]]), ["1/2", "2/2"], 1],
        ["a shard at pri 30 is refused", normal + sample([[11, "1/2", 30]]), ["1/2", "2/2"], 1],
        ["an expected shard with no sample is refused", sample([[11, "1/2", 46]]), ["1/2", "2/2"], 1],
        ["an empty file is refused", "", ["1/1"], 1],
    ]
    let red = 0
    for (const [name, text, expect, want] of cases) {
        const got = problems(summarize(text), expect).length
        const ok = want === 0 ? got === 0 : got >= want
        if (!ok) red++
        console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : ` (problems: ${got})`}`)
    }
    const s = summarize(normal)
    if (s.length !== 2 || s[0].min !== 31 || s[0].max !== 55 || s[0].samples !== 3) { red++; console.log("✗ per process min, max and samples") }
    else console.log("✓ per process min, max and samples")
    return red ? 1 : 0
}

function option(args, name) {
    const i = args.indexOf(name), v = args[i + 1]
    return i === -1 || v === undefined || v.startsWith("--") ? undefined : v
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2)
    if (args.includes("--self-check")) process.exit(selfCheck())
    const file = option(args, "--samples"), out = option(args, "--out")
    if (!file || !out) {
        console.error("usage: run-pri.mjs --samples <file> --expect <label,...> --out <json> | --self-check")
        process.exit(2)
    }
    let text = ""
    try { text = readFileSync(file, "utf8") } catch { /* no file: no samples, refused below */ }
    const procs = summarize(text)
    const expect = (option(args, "--expect") ?? "").split(",").filter(Boolean)
    writeFileSync(out, JSON.stringify(procs) + "\n")
    console.log(`Test process pri across the run: ${line(procs)}`)
    const bad = problems(procs, expect)
    for (const b of bad) console.log(`  ${b}`)
    process.exit(bad.length ? 1 : 0)
}
