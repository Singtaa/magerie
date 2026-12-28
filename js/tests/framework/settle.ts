// settle: the one wait for a condition (audit H5). Throws naming what, budget,
// stage snapshot, the native counters' movement over the wait (#961); a local
// pollUntil returned false: "Expected false to be true".
// A check that throws is "not yet" (an element not mounted yet); the timeout
// carries its last error.
//
// Pump, between checks:
//   wall    (default) wall time: native frames, timers, workers run; then flush
//   frames  forceRender now: work an idle app advances only when it draws
//   clock   advanceTime(intervalMs) + flush; no wall time, blind to native
//           threads; budget is clock time, not shard-scaled
//   none    wall time only
// Wall budget x shard count (pollBudget, #590), never past the running test's
// timeout: cut off by it, a wait names nothing (#901). Fixed wait: wallSleep (a
// setTimeout sleep can end early, #671).

import { flushAll, pollBudget, shardCount } from "./utils"
import { wallSleep } from "./timers"
import { watchSettle } from "./settle-diagnostics"
import type { StageSnapshot } from "./settle-diagnostics"

export type SettlePump = "wall" | "frames" | "clock" | "none"

export interface SettleOptions {
    /** Serial ms: wall (x shards), or clock with pump "clock". Default 4000. */
    budgetMs?: number
    /** Default "wall". */
    pump?: SettlePump
    /** Default 4 (16 with pump "clock"). */
    intervalMs?: number
    /** Stage snapshot for the timeout and slow-wait breadcrumbs; called only then. */
    diagnose?: () => StageSnapshot | string
}

const DEFAULT_BUDGET_MS = 4000
// Room for the throw to beat the test's timeout timer.
const DEADLINE_MARGIN_MS = 250

// Every running test race's deadline: a race inside a test can arm before
// the runner's own, which arms only once the body first awaits.
const deadlines: number[] = []
/** Runner only: a race's real-clock deadline (Date.now() ms) while it runs;
 *  settle gives up before the nearest. Returns its removal. */
export function holdTestDeadline(at: number): () => void {
    deadlines.push(at)
    return () => {
        const i = deadlines.indexOf(at)
        if (i >= 0) deadlines.splice(i, 1)
    }
}

/** Until `check` (may be async) holds; throws naming `what` on timeout. */
export async function settle(
    what: string,
    check: () => boolean | Promise<boolean>,
    options: SettleOptions = {},
): Promise<void> {
    const pump = options.pump ?? "wall"
    const serialMs = options.budgetMs ?? DEFAULT_BUDGET_MS
    const diagnose = options.diagnose
    const snapshot = diagnose && (() => {
        const s = diagnose()
        return typeof s === "string" ? { state: s } : s
    })
    const watch = watchSettle(`settle("${what}")`, snapshot)
    let lastError: unknown
    const holds = async () => {
        try { return await check() } catch (e) { lastError = e; return false }
    }
    const tail = () => (snapshot ? ` | stage snapshot: ${watch.report()}` : "")
        + ` | ${watch.counters()}`
        + (lastError !== undefined ? ` | last error: ${lastError instanceof Error ? lastError.message : String(lastError)}` : "")

    if (pump === "clock") {
        const interval = options.intervalMs ?? 16
        const rounds = Math.max(1, Math.ceil(serialMs / interval))
        for (let i = 0; i < rounds; i++) {
            flushAll()
            if (await holds()) return
            magerie.advanceTime(interval)
            // Continuations run; the real timer does not.
            await Promise.resolve()
        }
        flushAll()
        if (await holds()) return
        throw new Error(`settle("${what}") timed out after ${serialMs} ms of clock time (pump clock)${tail()}`)
    }

    const interval = options.intervalMs ?? 4
    const budget = pollBudget(serialMs)
    const start = Date.now()
    let cut = false
    for (;;) {
        if (pump === "frames") magerie.forceRender()
        if (pump !== "none") flushAll()
        if (await holds()) return
        const now = Date.now()
        const elapsed = now - start
        // Read each round: a test's first wait starts before its race arms.
        const left = deadlines.length ? Math.min(...deadlines) - DEADLINE_MARGIN_MS - now : Infinity
        if (elapsed >= budget) break
        if (left <= 0) { cut = true; break }
        watch.tick(elapsed)
        await wallSleep(Math.min(interval, budget - elapsed, left))
    }
    const shards = shardCount()
    const scaled = shards > 1 ? ` (${serialMs} ms x${shards} shards)` : ""
    const spent = cut ? `${Date.now() - start} ms, at the test's timeout (budget ${budget} ms${scaled})` : `${budget} ms${scaled}`
    throw new Error(`settle("${what}") timed out after ${spent} (pump ${pump})${tail()}`)
}

/** settle on pump "clock". */
export async function waitFor(
    condition: () => boolean,
    options: { timeout?: number; interval?: number; label?: string } = {},
): Promise<void> {
    await settle(options.label ?? "waitFor condition", condition, {
        pump: "clock", budgetMs: options.timeout ?? 1000, intervalMs: options.interval ?? 16,
    })
}

/** settle on pump "clock" until no animation runs. */
export async function waitForAnimations(timeout = 2000): Promise<void> {
    await settle("animations to finish", () => !magerie.hasActiveAnimations(), { pump: "clock", budgetMs: timeout })
}
