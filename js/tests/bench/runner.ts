// Benchmark Runner
// Provides bench() and benchSuite() for registering benchmarks,
// runBenchmarks() to execute them with warmup + iterations,
// and outputBenchResults() to emit JSON + formatted table.

export interface BenchResult {
    name: string
    samples: number[]
    min: number
    median: number
    max: number
    mean: number
    /** The row's whole wall time: setups, warmups and measured runs. A saved baseline keeps it, and
     *  scripts/bench-watch.mjs gives the row a multiple of it before it stops a launch (#1303). */
    wallMs: number
    /** The row's ceiling on its median, every machine (scripts/bench-budget.mjs). */
    budgetMs?: number
}

export interface BenchComparison {
    name: string
    baseline: { median: number }
    current: { median: number }
    change: number  // percentage change
    regression: boolean  // true if >20% slower
}

export interface BenchOutput {
    benchmarks: BenchResult[]
    totalDuration: number
    comparisons?: BenchComparison[]  // Present when comparing against baseline
}

interface BenchEntry {
    name: string
    fn: () => void
    setup?: () => void
    warmup: number
    iterations: number
    budgetMs?: number
}

const benchmarks: BenchEntry[] = []
let currentSuite = ""

export function bench(name: string, fn: () => void, opts?: { warmup?: number, iterations?: number, setup?: () => void, budgetMs?: number }): void {
    const fullName = currentSuite ? `${currentSuite} ${name}` : name
    benchmarks.push({
        name: fullName,
        fn,
        setup: opts?.setup,
        warmup: opts?.warmup ?? 2,
        iterations: opts?.iterations ?? 5,
        budgetMs: opts?.budgetMs,
    })
}

export function benchSuite(name: string, fn: () => void): void {
    const prev = currentSuite
    currentSuite = prev ? `${prev} ${name}` : name
    fn()
    currentSuite = prev
}

function computeStats(samples: number[]): { min: number, median: number, max: number, mean: number } {
    const sorted = [...samples].sort((a, b) => a - b)
    const min = sorted[0]
    const max = sorted[sorted.length - 1]
    const mean = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length)
    const mid = Math.floor(sorted.length / 2)
    const median = sorted.length % 2 === 0
        ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
        : sorted[mid]
    return { min, median, max, mean }
}

declare const __BENCH_FILTER__: string | undefined

export function runBenchmarks(): BenchOutput {
    const filter = typeof __BENCH_FILTER__ !== "undefined" ? __BENCH_FILTER__ : ""

    const filtered = filter
        ? benchmarks.filter(b => b.name.toLowerCase().includes(filter.toLowerCase()))
        : benchmarks

    const totalStart = Date.now()
    const results: BenchResult[] = []

    for (const [index, entry] of filtered.entries()) {
        // One line before and one after each row, flushed as written: scripts/bench-watch.mjs reads
        // them live and stops a launch whose row runs past its own cap (#1303).
        const row = `${index + 1}/${filtered.length}`
        console.log(`[bench-row] ${row} begin ${entry.name}`)
        const rowStart = Date.now()

        // Warmup runs (discarded)
        for (let i = 0; i < entry.warmup; i++) {
            entry.setup?.()
            entry.fn()
        }

        // Measured runs
        const samples: number[] = []
        for (let i = 0; i < entry.iterations; i++) {
            entry.setup?.()
            const start = Date.now()
            entry.fn()
            const end = Date.now()
            samples.push(end - start)
        }

        const stats = computeStats(samples)
        const wallMs = Date.now() - rowStart
        console.log(`[bench-row] ${row} end ${wallMs}ms ${entry.name}`)
        results.push({
            name: entry.name,
            samples,
            ...stats,
            wallMs,
            ...(entry.budgetMs !== undefined ? { budgetMs: entry.budgetMs } : {}),
        })
    }

    const totalDuration = Date.now() - totalStart

    return { benchmarks: results, totalDuration }
}

export function compareWithBaseline(
    current: BenchOutput,
    baseline: BenchOutput,
    threshold = 0.2  // 20% regression threshold
): BenchComparison[] {
    const baselineMap = new Map(baseline.benchmarks.map(b => [b.name, b]))

    return current.benchmarks.map(bench => {
        const base = baselineMap.get(bench.name)
        if (!base) {
            return { name: bench.name, baseline: { median: 0 }, current: { median: bench.median }, change: 0, regression: false }
        }
        const change = base.median > 0 ? (bench.median - base.median) / base.median : 0
        return {
            name: bench.name,
            baseline: { median: base.median },
            current: { median: bench.median },
            change,
            regression: change > threshold,
        }
    })
}

export function outputBenchResults(output: BenchOutput): void {
    // Formatted table for console
    const nameWidth = Math.max(30, ...output.benchmarks.map(b => b.name.length + 4))

    const pad = (s: string, w: number) => s + " ".repeat(Math.max(0, w - s.length))
    const rpad = (s: string, w: number) => " ".repeat(Math.max(0, w - s.length)) + s

    console.log("")
    console.log("Magerie Benchmark Results")
    console.log("=".repeat(nameWidth + 30))

    console.log(pad("  Benchmark", nameWidth) + rpad("min", 8) + rpad("median", 8) + rpad("max", 8))
    console.log("-".repeat(nameWidth + 30))

    for (const b of output.benchmarks) {
        console.log(
            pad("  " + b.name, nameWidth) +
            rpad(b.min + "ms", 8) +
            rpad(b.median + "ms", 8) +
            rpad(b.max + "ms", 8)
        )
    }

    console.log("=".repeat(nameWidth + 30))
    const totalSec = (output.totalDuration / 1000).toFixed(1)
    console.log(`  ${output.benchmarks.length} benchmarks completed in ${totalSec}s`)

    // Baseline comparison table
    if (output.comparisons?.length) {
        console.log("")
        console.log("Baseline Comparison (threshold: 20%)")
        console.log("-".repeat(60))
        for (const c of output.comparisons) {
            const sign = c.change >= 0 ? "+" : ""
            const pct = `${sign}${Math.round(c.change * 100)}%`
            const status = c.regression ? "REGRESSION" : "OK"
            console.log(`  ${pad(c.name, nameWidth)} ${rpad(c.baseline.median + "ms", 8)} -> ${rpad(c.current.median + "ms", 8)}  ${pct}  ${status}`)
        }
    }

    console.log("")

    // JSON output between markers for shell script parsing
    console.log("__BENCH_RESULTS_JSON__")
    console.log(JSON.stringify(output))
    console.log("__END_BENCH_RESULTS_JSON__")
}
