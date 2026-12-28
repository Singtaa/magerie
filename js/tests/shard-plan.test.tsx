// The shard planner (js/tests/framework/shard-plan.ts): a parallel run's
// shards split the suites by measured duration. Whatever the table says, and
// whether it names a suite or not, every suite must run in exactly one shard.

import { describe, test, expect, skip, getTests, planShards, suiteEstimateMs, suiteTimingsFor, estimatesFor, mergeLocalTimings, overrunNote, pastPlanNote, DEFAULT_SUITE_MS, SUITE_TIMINGS as TABLE, notInRun } from "./framework"

/** Each shard's suites, by position: the parts of the plan. */
function parts(shardOf: number[], total: number): number[][] {
    const out: number[][] = Array.from({ length: total }, () => [])
    shardOf.forEach((s, i) => out[s].push(i))
    return out
}

/** The parts are disjoint and their union is every suite. */
function expectPartition(shardOf: number[], count: number, total: number): void {
    expect(shardOf.length).toBe(count)
    const all = parts(shardOf, total).flat().sort((a, b) => a - b)
    expect(all).toEqual(Array.from({ length: count }, (_, i) => i))
}

describe("shard plan: every suite runs in exactly one shard", () => {
    test("1 to 8 shards over named, unnamed and duplicate-named suites", () => {
        const names = ["slow", "medium", "unknown-a", "fast", "slow", "unknown-b", "x", "constructor", "__proto__"]
        const timings = { slow: 5000, medium: 800, fast: 30, x: 0 }
        for (let total = 1; total <= 8; total++) {
            const plan = planShards(names, total, timings)
            expectPartition(plan.shardOf, names.length, total)
        }
    })

    test("suites the table does not name still run, at the default estimate", () => {
        const names = ["a", "b", "c", "d", "e"]
        const plan = planShards(names, 4, {})
        expectPartition(plan.shardOf, names.length, 4)
        expect(plan.load.reduce((a, b) => a + b, 0)).toBe(names.length * DEFAULT_SUITE_MS)
        expect(suiteEstimateMs("toString", {})).toBe(DEFAULT_SUITE_MS)
    })

    test("more shards than suites, and no suites", () => {
        expectPartition(planShards(["a", "b"], 4, { a: 10 }).shardOf, 2, 4)
        expectPartition(planShards([], 3, {}).shardOf, 0, 3)
        expect(() => planShards(["a"], 0, {})).toThrow()
    })

    test("the plan is a pure function of its inputs, and the hash says when they differ", () => {
        const names = ["p", "q", "r", "s", "t", "u"]
        const timings = { p: 300, q: 300, r: 100, s: 900, t: 20 }
        const a = planShards(names, 3, timings)
        const b = planShards([...names], 3, { ...timings })
        expect(b.shardOf).toEqual(a.shardOf)
        expect(b.hash).toBe(a.hash)
        expect(planShards([...names, "v"], 3, timings).hash).not.toBe(a.hash)
        expect(planShards(names, 2, timings).hash).not.toBe(a.hash)
    })

    test("the two longest suites land in different shards, and no shard runs more than one suite past the lightest", () => {
        const names = ["a", "long-1", "b", "c", "long-2", "d", "e", "f"]
        const timings: Record<string, number> = { "long-1": 30000, "long-2": 28000, a: 900, b: 800, c: 700, d: 600, e: 500, f: 400 }
        const plan = planShards(names, 4, timings)
        expect(plan.shardOf[1]).not.toBe(plan.shardOf[4])
        expect(Math.max(...plan.load) - Math.min(...plan.load)).toBeLessThanOrEqual(30000)
    })

    test("this bundle's own suites, with the committed table, at 2 to 8 shards", () => {
        const suites = getTests().suites
        const names = suites.map(s => s.name)
        const files = suites.map(s => s.file)
        expect(names.length).toBeGreaterThan(0)
        expect(Object.keys(TABLE).length).toBeGreaterThan(0)
        // The planner places whole files, so the bound is the largest file.
        const fileMs = new Map<string, number>()
        names.forEach((n, i) => fileMs.set(files[i] ?? `#${i}`, (fileMs.get(files[i] ?? `#${i}`) ?? 0) + suiteEstimateMs(n, TABLE)))
        const biggest = Math.max(DEFAULT_SUITE_MS, ...fileMs.values())
        for (let total = 2; total <= 8; total++) {
            const plan = planShards(names, total, TABLE, files)
            expectPartition(plan.shardOf, names.length, total)
            // Greedy onto the least-loaded shard: no shard ends more than the
            // largest single file above the lightest.
            expect(Math.max(...plan.load) - Math.min(...plan.load)).toBeLessThanOrEqual(biggest)
        }
    })
})

// #785: a leak-pair file (suite-globals-*) has a suite that leaves a global
// changed and a later suite that checks the runner put it back. Split across
// shards, the check skips and the pin proves nothing; the planner keeps a
// file's suites in one shard, in registration order.
describe("shard plan: a file's suites run in one shard", () => {
    test("a file stays whole where longest-first would split it", () => {
        const names = ["leaks", "checks", "other"]
        const timings = { leaks: 1000, checks: 1000, other: 10 }
        // Liveness: by suite, the two long ones go to different shards.
        const bySuite = planShards(names, 2, timings)
        expect(bySuite.shardOf[0]).not.toBe(bySuite.shardOf[1])
        const byFile = planShards(names, 2, timings, ["pair.test", "pair.test", "other.test"])
        expectPartition(byFile.shardOf, names.length, 2)
        expect(byFile.shardOf[1]).toBe(byFile.shardOf[0])
        expect(byFile.shardOf[2]).not.toBe(byFile.shardOf[0])
    })

    test("suites without a file are placed one by one, and a short file list throws", () => {
        const names = ["a", "b", "c"]
        const timings = { a: 500, b: 500, c: 500 }
        expect(planShards(names, 3, timings, [undefined, undefined, undefined]).shardOf).toEqual(planShards(names, 3, timings).shardOf)
        expect(() => planShards(names, 3, timings, ["x.test"])).toThrow()
    })

    test("this bundle: every top-level suite names its file, and each file's suites share a shard at 2 to 8 shards", () => {
        const suites = getTests().suites
        const unnamed = suites.filter(s => !s.file).map(s => s.name)
        expect(`suites without a file: ${unnamed.length} ${JSON.stringify(unnamed.slice(0, 5))}`).toBe("suites without a file: 0 []")
        const names = suites.map(s => s.name)
        const files = suites.map(s => s.file)
        for (let total = 2; total <= 8; total++) {
            const plan = planShards(names, total, TABLE, files)
            const shardOfFile = new Map<string, number>()
            const split: string[] = []
            files.forEach((f, i) => {
                const at = shardOfFile.get(f!)
                if (at === undefined) shardOfFile.set(f!, plan.shardOf[i])
                else if (at !== plan.shardOf[i] && !split.includes(f!)) split.push(f!)
            })
            expect(`${total} shards, files split: ${JSON.stringify(split)}`).toBe(`${total} shards, files split: []`)
        }
    })

    test("the leak pairs are registered as one file each", () => {
        const suites = getTests().suites
        for (const [file, prefix] of [["suite-globals-registry.test", "node registry: "], ["suite-globals-text-raster.test", "text raster scale: "]]) {
            const pair = suites.filter(s => s.name.startsWith(prefix))
            if (pair.length === 0) return skip(notInRun(file))
            expect(`${file}: ${pair.length >= 2 ? "two or more suites" : "one suite"}, files ${JSON.stringify([...new Set(pair.map(s => s.file))])}`)
                .toBe(`${file}: two or more suites, files ${JSON.stringify([file])}`)
        }
    })
})

describe("shard plan: each platform plans by its own timings (#822 item 29)", () => {
    test("Windows plans by the Windows column, macOS by the macOS one; an empty or missing Windows column falls back", () => {
        const table = { suites: { a: 100 }, windows: { a: 900 } }
        expect(suiteTimingsFor("windows", table)).toEqual({ a: 900 })
        expect(suiteTimingsFor("macos", table)).toEqual({ a: 100 })
        expect(suiteTimingsFor("unknown", table)).toEqual({ a: 100 })
        expect(suiteTimingsFor("windows", { suites: { a: 100 }, windows: {} })).toEqual({ a: 100 })
        expect(suiteTimingsFor("windows", { suites: { a: 100 } })).toEqual({ a: 100 })
        expect(suiteTimingsFor("macos")).toBe(TABLE)
    })

    test("suites that are slow only on Windows go to different Windows shards (13 Oct: three in one, 296 s)", () => {
        // The 13 Oct shape: a suite far slower on Windows and two Win32 suites
        // that skip on the Mac (the macOS column times all three near 0),
        // among suites both platforms time alike. Seven even suites leave one
        // macOS shard light, and longest-first fills it with all three.
        const names = ["remount", "win32-wrap", "win32-resume", "a", "b", "c", "d", "e", "f", "g"]
        const even = { a: 40000, b: 40000, c: 40000, d: 40000, e: 40000, f: 40000, g: 40000 }
        const table = {
            suites: { ...even },
            windows: { ...even, remount: 98000, "win32-wrap": 65000, "win32-resume": 60000 },
        }
        const heavy = [0, 1, 2]
        const byMac = planShards(names, 4, suiteTimingsFor("macos", table))
        const byWindows = planShards(names, 4, suiteTimingsFor("windows", table))
        // Liveness: on the macOS column the three share one shard, the case this fixes.
        expect(new Set(heavy.map(i => byMac.shardOf[i])).size).toBe(1)
        expect(new Set(heavy.map(i => byWindows.shardOf[i])).size).toBe(3)
        expectPartition(byWindows.shardOf, names.length, 4)
    })
})

// m134 (5 Nov): the Windows column was three weeks old and lacked the 153 s
// Image-sequence export suite, which the plan counted at 10 ms; shard 2/4 drew
// it with the other heavy suites and ran out of its 600 s. Each full on the
// box now refreshes its own timings, so a suite is unknown for one run, and a
// column that names every suite its run measured (`complete`) plans a suite
// it lacks at its mean suite time.
describe("shard plan: a suite the timings have never measured is planned at the column's mean", () => {
    const table = { suites: { a: 100 }, windows: { a: 1000, slow: 150000, fast: 10 }, complete: ["windows"] }

    test("a complete column plans a suite it lacks at its mean suite time, not 10 ms", () => {
        const e = estimatesFor("windows", table)
        expect(e.column).toBe("windows")
        expect(e.unknownMs).toBe(50337)
        const plan = planShards(["a", "slow", "new"], 2, e.ms, undefined, e.unknownMs)
        expect(plan.estimateMs).toEqual([1000, 150000, 50337])
    })

    // 5 Nov: a merge added a file of new suites, each planned at the slowest
    // known suite (146 s). The file became one phantom unit, its shard ran
    // 85 s of real work, and two others ran 512 and 508 s against 600 s.
    test("a file of new suites does not take a shard's share of the real work", () => {
        const windows: Record<string, number> = { slow: 150000 }
        for (let i = 0; i < 8; i++) windows[`mid${i}`] = 60000
        for (let i = 0; i < 30; i++) windows[`small${i}`] = 100
        const e = estimatesFor("windows", { suites: {}, windows, complete: ["windows"] })
        const names = [...Object.keys(windows), "new0", "new1", "new2", "new3", "new4"]
        const files = names.map(n => n.startsWith("new") ? "record-mode.test" : `${n}.test`)
        const plan = planShards(names, 4, e.ms, files, e.unknownMs)
        const known = [0, 0, 0, 0]
        names.forEach((n, i) => { if (n in windows) known[plan.shardOf[i]] += windows[n] })
        expect(Math.min(...known) >= 100000).toBe(true)
    })

    test("a column that left fast suites out keeps the 10 ms default (control)", () => {
        expect(estimatesFor("macos", table).unknownMs).toBe(DEFAULT_SUITE_MS)
        expect(estimatesFor("windows", { suites: {}, windows: { a: 5000 } }).unknownMs).toBe(DEFAULT_SUITE_MS)
    })

    test("a machine's own measured timings win over the committed ones, entry by entry", () => {
        const merged = mergeLocalTimings(table, { windows: { slow: 160000, added: 20 }, complete: ["windows"] })
        expect(merged.windows).toEqual({ a: 1000, slow: 160000, fast: 10, added: 20 })
        expect(merged.suites).toEqual({ a: 100 })
        expect(merged.complete).toEqual(["windows"])
        const fresh = mergeLocalTimings({ suites: { a: 100 }, windows: { a: 1000 } }, { windows: { b: 30000 }, complete: ["windows"] })
        expect(estimatesFor("windows", fresh).unknownMs).toBe(15500)
        expect(mergeLocalTimings(table, null)).toEqual(table)
    })

    test("a suite well past its estimate, and a shard well past its plan, are named", () => {
        const late = overrunNote("Image-sequence export composes on the GPU (#1052)", 10, 153000)
        expect(late !== null && late.includes("Image-sequence export") && late.includes("153 s")).toBe(true)
        // A 10 ms plan reads as 10 ms, not "0.0 s" (the Mac gate, 5 Nov).
        expect(late !== null && late.includes("planned at 10 ms")).toBe(true)
        expect(overrunNote("mid", 400, 8500)).toBe("[shard-budget] \"mid\" took 8.5 s, planned at 400 ms")
        expect(overrunNote("near", 10000, 14000)).toBe(null)
        const past = pastPlanNote("2/4", 202000, 569000, "an animated fill repaints during playback")
        expect(past !== null && past.includes("2/4") && past.includes("202 s") && past.includes("an animated fill")).toBe(true)
        expect(pastPlanNote("2/4", 202000, 230000, "x")).toBe(null)
    })
})
