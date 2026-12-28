// Settle-wait diagnostics (#665, #961)
//
// A compound wait that gives up says only that its predicate never went true:
// "paint never reached src" covers "no output at all" and "the output arrived
// but the texture id never changed", which are different bugs. So a wait gets:
//
// - a STAGE SNAPSHOT: a `diagnose` callback, invoked only when something has
//   gone wrong, folded into the failure message and into a one-shot
//   breadcrumb for a wait that is slow but still running;
// - the native counters' movement: read when the wait starts (frames drawn,
//   timers and frame callbacks fired, each async lane's submitted / ran /
//   completed, the pipelines' epochs, slices and parked executors) and
//   reported beside the snapshot, so a timeout says which side stopped.
//
// Measurement only: nothing here changes whether a wait passes. Cost on the
// green path: one native counters read per wait and one integer comparison
// per poll. `diagnose` is NEVER called while a wait converges normally, so it
// may be as expensive as it likes (a texture readback, a graph walk).

/** A snapshot of the sub-conditions a compound predicate is built from.
 *  Keys are stage names in the order they are evaluated; values are whatever
 *  makes the stage legible (a boolean, an id, a count, a null). */
export type StageSnapshot = Record<string, unknown>

/** Default real-time threshold past which a still-running wait is "slow"
 *  enough to be worth a breadcrumb. Well above the ~100ms these waits take
 *  when healthy, well below every cap in use. */
const DEFAULT_SLOW_AFTER_MS = 2000

function renderStages(stages: StageSnapshot): string {
    const parts: string[] = []
    for (const [name, value] of Object.entries(stages)) {
        let rendered: string
        if (value === null) rendered = "null"
        else if (value === undefined) rendered = "undefined"
        else if (typeof value === "string") rendered = value === "" ? '""' : value
        else rendered = String(value)
        parts.push(`${name}=${rendered}`)
    }
    return parts.length > 0 ? parts.join(" ") : "(no stages reported)"
}

/** Run a caller's `diagnose` without letting it mask the real failure. A
 *  snapshot that throws is a bug in the snapshot, not in the thing under test,
 *  and it must not replace the timeout we were about to report. */
function safeDiagnose(diagnose?: () => StageSnapshot): string {
    if (!diagnose) return "(no diagnose supplied)"
    try {
        return renderStages(diagnose())
    } catch (e) {
        return `(diagnose threw: ${e instanceof Error ? e.message : String(e)})`
    }
}

type Counters = NonNullable<ReturnType<typeof magerie.getActivityCounters>>

function readCounters(): Counters | null {
    try {
        return magerie.getActivityCounters?.() ?? null
    } catch {
        return null
    }
}

const LANES = ["task", "eval", "history"] as const

/** One line: how far each counter moved between `from` and `to`, and where
 *  the live ones (queues, running work, timers) stand at `to`. */
export function renderCounterMovement(from: Counters | null, to: Counters | null): string {
    if (!from || !to) return "counters: (none: no activity probe)"
    const d = (a: number, b: number) => `+${b - a}`
    const parts = [
        `frames ${d(from.framesRendered, to.framesRendered)}`,
        `timers ${d(from.timerFires, to.timerFires)}`,
        `frame callbacks ${d(from.frameCallbackFires, to.frameCallbackFires)}`,
    ]
    const timers = to.pendingTimers
    if (timers.length > 0) {
        const soonest = timers.reduce((a, b) => (b.dueInMs < a.dueInMs ? b : a))
        parts.push(`pending timers ${timers.length} (soonest "${soonest.name || "unnamed"}" in ${Math.round(soonest.dueInMs)} ms)`)
    } else {
        parts.push("pending timers 0")
    }
    for (const name of LANES) {
        const a = from.lanes?.[name]
        const b = to.lanes?.[name]
        if (!a || !b) continue
        const running = b.running > 0
            ? `running ${b.running} (oldest "${b.oldestRunningLabel}" ${Math.round(b.oldestRunningMs)} ms)`
            : "running 0"
        parts.push(
            `${name} lane submitted ${d(a.submitted, b.submitted)} ran ${d(a.ran, b.ran)} completed ${d(a.completed, b.completed)},` +
            ` queued ${b.queued} ${running} awaiting main ${b.awaitingMain}`,
        )
    }
    const p = from.pipeline
    const q = to.pipeline
    if (p && q) {
        const outstanding = q.asyncParked - q.asyncSettled - q.asyncSuperseded
        parts.push(
            `pipelines epochs ${d(p.epochsStarted, q.epochsStarted)} slices ${d(p.slicesRun, q.slicesRun)},` +
            ` executors parked ${d(p.asyncParked, q.asyncParked)} settled ${d(p.asyncSettled, q.asyncSettled)}` +
            ` superseded ${d(p.asyncSuperseded, q.asyncSuperseded)} (unsettled now ${outstanding})`,
        )
    }
    return `counters over the wait: ${parts.join("; ")}`
}

export interface SettleWatch {
    /** Call once per poll iteration with the REAL elapsed ms. Emits a single
     *  breadcrumb the first time the wait crosses the slow threshold, so an
     *  unbounded wait that is quietly starving leaves a trace in the log even
     *  when it eventually succeeds. */
    tick(elapsedMs: number): void
    /** The error to throw when a bounded wait gives up. */
    expired(elapsedMs: number, capMs: number): Error
    /** The stage snapshot as a one-line string, for callers that report their
     *  own way (a wait that returns a boolean rather than throwing). */
    report(): string
    /** How far the native counters moved since the watch began, one line. */
    counters(): string
}

/**
 * Watch a settle wait so that, if it misbehaves, it can say which stage it was
 * stuck on rather than only that it timed out.
 *
 * @param what     what the wait is waiting for, in the caller's words
 * @param diagnose stage snapshot, called ONLY on a slow or failed wait
 */
export function watchSettle(
    what: string,
    diagnose?: () => StageSnapshot,
    slowAfterMs = DEFAULT_SLOW_AFTER_MS,
): SettleWatch {
    let notedSlow = false
    const start = readCounters()
    const movement = () => renderCounterMovement(start, readCounters())
    return {
        tick(elapsedMs: number): void {
            if (notedSlow || elapsedMs < slowAfterMs) return
            notedSlow = true
            // console.log, deliberately not console.error: a slow wait that
            // still converges is not a failure, and the runner fails a passing
            // test that produced console.error output. This is a breadcrumb.
            console.log(
                `[settle #665] slow wait ${elapsedMs}ms and still going: ${what} | ${safeDiagnose(diagnose)} | ${movement()}`,
            )
        },
        expired(elapsedMs: number, capMs: number): Error {
            // Deliberately ONE line. The runner prints only the first line of
            // a failure message (the rest is followed by its own testID dump),
            // so a snapshot on a second line is invisible exactly when it is
            // needed. Verified by injecting a failure and reading the output.
            return new Error(
                `settle wait gave up after ${elapsedMs}ms (cap ${capMs}ms) waiting for: ${what}` +
                ` | stage snapshot: ${safeDiagnose(diagnose)} | ${movement()}`,
            )
        },
        report(): string {
            return safeDiagnose(diagnose)
        },
        counters(): string {
            return movement()
        },
    }
}
