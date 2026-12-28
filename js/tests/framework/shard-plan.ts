// Shard planning for a parallel run (test.sh --parallel N): which top-level
// suites each shard runs.
//
// Shards used to take suites round-robin by index, which put the two longest
// suites in one shard on both platforms (the slowest shard 13% above the mean
// on Windows, 10 Oct). Now the suites are assigned longest first, each to the
// least-loaded shard (LPT), by the estimates in suite-timings.json. Within a
// shard the suites still run in registration order.
//
// The unit placed is a FILE, not a suite (#785): a file's suites go to one
// shard together. A leak-pair file (suite-globals-*) has a suite that leaves
// a global changed and a later one that checks the runner put it back; split
// across shards, the check skipped and the pin proved nothing. A file's
// estimate is the sum of its suites'.
//
// Every shard process computes the WHOLE plan from the same inputs (the
// bundle's suite list and the committed table), then runs its own part, so
// the shards partition the suite set by construction. That is checked twice:
// planShards asserts it per process, and each shard reports its part and the
// plan's hash (TestOutput.shardPlan) so test.sh can check across processes
// that every shard ran the same plan and the parts add up to every suite.
//
// A suite missing from the table (new, renamed) is still assigned: a stale
// table costs balance, never coverage. A column marked `complete` names every
// suite its run measured, fast ones too, so a suite it lacks is new and is
// planned at the column's mean suite time; a column that left fast suites out
// plans it at DEFAULT_SUITE_MS. Refresh a column from a full run with
// `node scripts/suite-timings.mjs --update`. Every full run (test.sh, test.ps1)
// also writes its own measurements to build/suite-timings.local.json, which
// build.js lays over the committed table (mergeLocalTimings), so the plan
// follows the box between refreshes (m134, 5 Nov: a three-week-old column
// planned a 153 s suite at 10 ms and one shard ran out of its 600 s). A suite
// or shard well past its estimate is named in the shard's log
// (`[shard-budget]`), which test.ps1 prints.
//
// The table has one column per platform (#822 item 29). The macOS column
// alone balanced Windows runs badly: the Win32 suites skip on the Mac and
// history-remount is several times slower on Windows, so on 13 Oct three such
// suites (172 s) landed in one Windows shard, 296 s against 119-213 s for the
// others. A run plans by its own platform's column (suiteTimingsFor), and
// falls back to the macOS column while the Windows one is empty.

import suiteTimingsTable from "./suite-timings.json"

declare const __TEST_SHARD__: string | undefined

/** The `__TEST_SHARD__` define: "i/N" in a shard bundle, "" otherwise. The
 *  ONE place that reads it: `build.js --shards` builds once and writes each
 *  shard's value into the built text, and refuses a bundle where the value
 *  does not appear exactly once. Read the shard through this. */
export function testShardDefine(): string {
    return typeof __TEST_SHARD__ !== "undefined" ? __TEST_SHARD__ : ""
}

/** Estimate for a suite the table does not name. */
export const DEFAULT_SUITE_MS = 10

/** The committed timings table: per-suite estimates (ms) by top-level suite
 *  name, measured on macOS (`suites`) and on Windows (`windows`). */
export interface SuiteTimingsTable {
    suites: Record<string, number>
    windows?: Record<string, number>
    /** The columns that name every suite their run measured, fast ones too:
     *  a suite such a column lacks is new to it, not fast. */
    complete?: string[]
}

/** What a run plans by: its platform's column, and the estimate for a suite
 *  that column does not name. */
export interface SuiteEstimates {
    column: "suites" | "windows"
    ms: Readonly<Record<string, number>>
    unknownMs: number
}

/** The committed table with a machine's own measured timings over it
 *  (`build/suite-timings.local.json`, which build.js passes in): each column
 *  the local file has wins entry by entry. */
export function mergeLocalTimings(committed: SuiteTimingsTable, local: Partial<SuiteTimingsTable> | null | undefined): SuiteTimingsTable {
    if (!local) return committed
    const merged: SuiteTimingsTable = { ...committed, suites: { ...committed.suites, ...(local.suites ?? {}) } }
    if (committed.windows || local.windows) merged.windows = { ...(committed.windows ?? {}), ...(local.windows ?? {}) }
    const complete = [...new Set([...(committed.complete ?? []), ...(local.complete ?? [])])]
    if (complete.length) merged.complete = complete
    return merged
}

declare const __SUITE_TIMINGS_LOCAL__: Partial<SuiteTimingsTable> | null | undefined
const TABLE = mergeLocalTimings(suiteTimingsTable as SuiteTimingsTable, typeof __SUITE_TIMINGS_LOCAL__ !== "undefined" ? __SUITE_TIMINGS_LOCAL__ : null)

/** The committed per-suite estimates (ms) measured on macOS. */
export const SUITE_TIMINGS: Readonly<Record<string, number>> = TABLE.suites

/** The estimates a run on `platform` plans by: Windows' own column on
 *  Windows when it has any, else the macOS column. */
export function estimatesFor(platform: string, table: SuiteTimingsTable = TABLE): SuiteEstimates {
    const windows = table.windows
    const column = platform === "windows" && windows && Object.keys(windows).length > 0 ? "windows" : "suites"
    const ms = column === "windows" ? windows! : table.suites
    // A column that names every suite it measured lacks a suite only when
    // the suite is new to it: planned at the column's mean suite time, so the
    // plan's total stays honest. Not its slowest: a merge's new suites share
    // a file, and at the slowest (146 s each, 5 Nov) that file was one
    // phantom unit whose shard ran 85 s while two others neared the
    // deadline. Not its median: most suites round to 10 ms, the old default.
    // A full refreshes the box's timings, so a suite is unknown for one run.
    // A column that left its fast suites out cannot tell new from fast.
    let unknownMs = DEFAULT_SUITE_MS
    if (table.complete?.includes(column)) {
        const known = Object.values(ms).filter(v => typeof v === "number" && v > 0)
        if (known.length) unknownMs = Math.max(DEFAULT_SUITE_MS, Math.round(known.reduce((a, b) => a + b, 0) / known.length))
    }
    return { column, ms, unknownMs }
}

/** The per-suite estimates alone (estimatesFor's `ms`). */
export function suiteTimingsFor(platform: string, table: SuiteTimingsTable = TABLE): Readonly<Record<string, number>> {
    return estimatesFor(platform, table).ms
}

/** A suite that ran well past its estimate, named for the shard's log, or
 *  null when it kept near it. */
export function overrunNote(suite: string, plannedMs: number, actualMs: number): string | null {
    if (actualMs <= Math.max(2 * plannedMs, plannedMs + OVERRUN_SLACK_MS)) return null
    return `[shard-budget] "${suite}" took ${duration(actualMs)}, planned at ${duration(plannedMs)}`
}

/** How far past its estimate a suite may run before it is named. */
const OVERRUN_SLACK_MS = 5000

/** "10 ms", "8.5 s", "153 s": a plan under a second in ms, not "0.0 s". */
function duration(ms: number): string {
    if (ms < 1000) return `${Math.round(ms)} ms`
    return ms >= 10000 ? `${Math.round(ms / 1000)} s` : `${(ms / 1000).toFixed(1)} s`
}

/** A shard that has run well past its planned load, named once, at the suite
 *  it was in; null while it is near its plan. */
export function pastPlanNote(shard: string, plannedMs: number, elapsedMs: number, suite: string): string | null {
    if (elapsedMs <= Math.max(1.25 * plannedMs, plannedMs + 30000)) return null
    return `[shard-budget] shard ${shard} is past its plan: ${duration(elapsedMs)} against ${duration(plannedMs)}, at "${suite}"`
}

export interface ShardPlan {
    /** The shard each suite runs in, by position in the `names` passed. */
    shardOf: number[]
    /** Estimated milliseconds per shard. */
    load: number[]
    /** Estimated milliseconds per suite, by position. */
    estimateMs: number[]
    /** FNV-1a of the suite names and the assignment: equal across shards
     *  only when they planned over the same suites the same way. */
    hash: string
}

function fnv1a(text: string): string {
    let h = 0x811c9dc5
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i)
        h = Math.imul(h, 0x01000193) >>> 0
    }
    return h.toString(16).padStart(8, "0")
}

/** Estimated milliseconds for one suite. */
export function suiteEstimateMs(name: string, timings: Readonly<Record<string, number>>, unknownMs: number = DEFAULT_SUITE_MS): number {
    if (!Object.prototype.hasOwnProperty.call(timings, name)) return unknownMs
    const ms = timings[name]
    return typeof ms === "number" && ms > 0 ? ms : DEFAULT_SUITE_MS
}

/** Assign suites (by position) to `total` shards. `files[i]` names the file
 *  that registered suite i: a file's suites are placed together, as one unit
 *  (a suite with no file is a unit of its own). Units go longest first, each
 *  to the least-loaded shard; ties go to the unit whose first suite comes
 *  earlier and to the lower shard, so the plan is a pure function of its
 *  inputs. Throws unless every suite lands in exactly one shard. */
export function planShards(
    names: readonly string[],
    total: number,
    timings: Readonly<Record<string, number>>,
    files?: readonly (string | undefined)[],
    unknownMs: number = DEFAULT_SUITE_MS,
): ShardPlan {
    if (!Number.isInteger(total) || total < 1) throw new Error(`planShards: shard count must be a positive integer, got ${total}`)
    if (files && files.length !== names.length) throw new Error(`planShards: ${files.length} files for ${names.length} suites`)
    const unitOf: number[] = []
    const unitMs: number[] = []
    const unitOfFile = new Map<string, number>()
    const estimateMs = names.map(n => suiteEstimateMs(n, timings, unknownMs))
    for (let i = 0; i < names.length; i++) {
        const file = files?.[i]
        let unit = file !== undefined ? unitOfFile.get(file) : undefined
        if (unit === undefined) {
            unit = unitMs.length
            unitMs.push(0)
            if (file !== undefined) unitOfFile.set(file, unit)
        }
        unitOf.push(unit)
        unitMs[unit] += estimateMs[i]
    }
    const order = unitMs.map((_, u) => u).sort((a, b) => unitMs[b] - unitMs[a] || a - b)
    const load: number[] = new Array(total).fill(0)
    const shardOfUnit: number[] = new Array(unitMs.length).fill(-1)
    for (const u of order) {
        let best = 0
        for (let s = 1; s < total; s++) if (load[s] < load[best]) best = s
        shardOfUnit[u] = best
        load[best] += unitMs[u]
    }
    const shardOf = unitOf.map(u => shardOfUnit[u])
    // A partition, checked rather than assumed: every suite has exactly one
    // shard in range, and the parts add up to the whole.
    const counts: number[] = new Array(total).fill(0)
    for (let i = 0; i < shardOf.length; i++) {
        const s = shardOf[i]
        if (!Number.isInteger(s) || s < 0 || s >= total) throw new Error(`planShards: suite ${i} ("${names[i]}") has no shard`)
        counts[s]++
    }
    if (counts.reduce((a, b) => a + b, 0) !== names.length) throw new Error("planShards: the shards do not add up to the suites")
    return { shardOf, load, estimateMs, hash: fnv1a(`${total}\n${names.join("\n")}\n${shardOf.join(",")}`) }
}
