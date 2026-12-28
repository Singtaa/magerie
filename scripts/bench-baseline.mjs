#!/usr/bin/env node
// bench-baseline.mjs: the bench baseline, saved and compared, for bench.sh and
// bench.ps1 alike (one comparator, the same output on both).
//
//   <results JSON lines> | node scripts/bench-baseline.mjs save <baseline file>
//   <results JSON lines> | node scripts/bench-baseline.mjs compare <baseline file>
//
// Each line on stdin is one run's results (the line after
// __BENCH_RESULTS_JSON__); a row's time is its median across them. A save
// stamps the commit and the time, and gives each row a threshold from how far
// its runs spread (#651): a row on identical code moves by different amounts,
// so one 20% for all of them both cried wolf on the noisy rows and slept
// through regressions on the steady ones. A compare says where its baseline is
// from before it says anything else: the baseline is per machine and
// gitignored, and a Windows box once compared against one from months before
// and read 13 regressions that were not there. It also says when the baseline
// was taken under another --filter (BENCH_FILTER): a row's time depends on what
// ran before it in the process, and a filtered run's cold rows measured about
// twice a full run's. Exits 1 when a row moves past its threshold.

import { readFileSync, realpathSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
/** The threshold of a row with no spread recorded, and the least any row gets. */
const THRESHOLD = 0.2
/** A row's threshold is this many times its run-to-run spread, over the floor. */
const SPREAD_MULT = 3
/** A baseline older than this is worth re-taking before a regression is read. */
const STALE_DAYS = 2

const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
const tryGit = (...args) => { try { return git(...args) } catch { return null } }

/** Why this baseline may not be a fair comparison, or null. */
export function staleness(baseline, head, isAncestor, behind, now = Date.now()) {
    if (!baseline.commit) return "it names no commit (saved before #651)"
    if (!isAncestor) return `${baseline.commit.slice(0, 9)} is not in this tree's history`
    const days = baseline.savedAt ? (now - Date.parse(baseline.savedAt)) / 86400000 : Infinity
    if (days > STALE_DAYS) return `it was taken ${Number.isFinite(days) ? `${Math.floor(days)} days` : "at an unknown time"} ago, ${behind} commits before HEAD`
    return null
}

const median = xs => {
    const s = [...xs].sort((a, b) => a - b)
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}

/** Runs (each a results object) folded into one: per row, the median of the
 *  runs' medians, the runs themselves, their spread ((max - min) / median)
 *  and the threshold that spread earns, and the longest of the runs' whole
 *  wall times (wallMs), which bench-watch.mjs caps that row's next run by
 *  (#1303). Rows keep the first run's order. */
export function combineRuns(runs) {
    const byName = new Map()
    for (const run of runs) for (const b of run.benchmarks) {
        if (!byName.has(b.name)) byName.set(b.name, { medians: [], walls: [] })
        const row = byName.get(b.name)
        row.medians.push(b.median)
        if (Number.isFinite(b.wallMs)) row.walls.push(b.wallMs)
    }
    const benchmarks = [...byName].map(([name, { medians, walls }]) => {
        const m = median(medians)
        const spread = medians.length > 1 && m > 0 ? (Math.max(...medians) - Math.min(...medians)) / m : 0
        return {
            name, median: m, runs: medians,
            ...(medians.length > 1 ? { spread, threshold: Math.max(THRESHOLD, SPREAD_MULT * spread) } : {}),
            ...(walls.length ? { wallMs: Math.max(...walls) } : {}),
        }
    })
    return { ...runs[runs.length - 1], benchmarks }
}

/** The comparison table and whether any row regressed: each row against its
 *  own threshold, or THRESHOLD for a baseline that recorded none. */
export function compareRows(current, baseline) {
    const baselineMap = new Map(baseline.benchmarks.map(b => [b.name, b]))
    const lines = []
    let regressed = false
    for (const bench of current.benchmarks) {
        const base = baselineMap.get(bench.name)
        if (!base) {
            lines.push("  " + bench.name.padEnd(35) + "(new)")
            continue
        }
        const threshold = base.threshold ?? THRESHOLD
        const change = base.median > 0 ? (bench.median - base.median) / base.median : 0
        const regression = change > threshold
        if (regression) regressed = true
        const pct = (change >= 0 ? "+" : "") + Math.round(change * 100) + "%"
        lines.push("  " + bench.name.padEnd(35) + (base.median + "ms").padStart(8) + " -> " + (bench.median + "ms").padStart(8)
            + "  " + pct.padStart(5) + " of " + ("+" + Math.round(threshold * 100) + "%").padEnd(6) + (regression ? "REGRESSION" : "OK"))
    }
    return { lines, regressed }
}

function main() {
    const [verb, file] = process.argv.slice(2)
    if ((verb !== "save" && verb !== "compare") || !file) {
        console.error("usage: <results JSON> | node scripts/bench-baseline.mjs save|compare <baseline file>")
        process.exit(2)
    }
    const runs = readFileSync(0, "utf8").split("\n").map(l => l.trim()).filter(Boolean).map(l => JSON.parse(l))
    if (runs.length === 0) {
        console.error(verb === "save" ? "No benchmark results to save" : "No benchmark results to compare")
        process.exit(1)
    }
    const current = combineRuns(runs)
    const head = tryGit("rev-parse", "HEAD")
    const filter = process.env.BENCH_FILTER ?? ""

    if (verb === "save") {
        writeFileSync(file, JSON.stringify({ ...current, commit: head ?? undefined, savedAt: new Date().toISOString(), filter }) + "\n")
        console.log(`Baseline saved to ${file.split(/[\\/]/).pop()}${head ? ` (${head.slice(0, 9)})` : ""}, ${runs.length} run(s)`)
        for (const b of current.benchmarks) {
            if (b.threshold === undefined) continue
            console.log("  " + b.name.padEnd(35) + (b.median + "ms").padStart(8) + "  runs " + b.runs.join(" ")
                + "  spread " + Math.round(b.spread * 100) + "%  threshold +" + Math.round(b.threshold * 100) + "%")
        }
        return
    }

    let baseline
    try {
        baseline = JSON.parse(readFileSync(file, "utf8"))
    } catch {
        console.error("No baseline file found. Run with --save-baseline (-SaveBaseline) first.")
        process.exit(1)
    }
    const isAncestor = !!(baseline.commit && head && tryGit("merge-base", "--is-ancestor", baseline.commit, head) !== null)
    const behind = isAncestor ? Number(tryGit("rev-list", "--count", `${baseline.commit}..${head}`) ?? 0) : 0
    const where = baseline.commit
        ? `${baseline.commit.slice(0, 9)}${baseline.savedAt ? `, saved ${baseline.savedAt.slice(0, 16).replace("T", " ")} UTC` : ""}${isAncestor ? `, ${behind} commits before HEAD` : ""}`
        : "no commit recorded"
    console.log(`Baseline: ${where}`)
    const why = staleness(baseline, head, isAncestor, behind)
    if (why) {
        console.log(`WARNING: this baseline may not compare fairly: ${why}. Take one on the base of what you compare`)
        console.log("         (--save-baseline there), and rerun beside it: a row on identical code can move 2-3x.")
    }
    if ((baseline.filter ?? "") !== filter) {
        const what = f => (f ? `--filter ${f}` : "the full set")
        console.log(`WARNING: this baseline ran ${what(baseline.filter ?? "")} and this run ${what(filter)}: a row's time depends on`)
        console.log("         what ran before it in the process, so save one with the same filter to compare.")
    }
    console.log("")
    console.log(`Baseline Comparison (each row against its own threshold, at least ${Math.round(THRESHOLD * 100)}%; ${runs.length} run(s) now)`)
    console.log("---------------------------------------------------------")
    const { lines, regressed } = compareRows(current, baseline)
    for (const l of lines) console.log(l)
    process.exit(regressed ? 1 : 0)
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main()
