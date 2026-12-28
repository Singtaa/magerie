// A job's turns: work that
// runs across event-loop turns (a drop, a fetch's fill, a probe, a bake)
// lands among the take's input rows wherever its turns fell at Record. Each
// turn goes to record/ at Record, and in a replay waits until the rows
// before it at Record have played, so a bake that met an edit at frame k
// meets it there again, and a drop's commit lands before or after the same
// clicks.

import { forkInTake } from "./takeStream"
import type { JobTurnSink, JobTurnSource, TakeFork } from "./types"

let sink: JobTurnSink | null = null
let source: JobTurnSource | null = null

/** Record Mode: every turn a job in the take reaches goes to `fn`. */
export function setJobTurnSink(fn: JobTurnSink | null): void {
    sink = fn
}

/** Record Mode replay: each turn waits for `fn`'s promise. Null: at once. */
export function setJobTurnSource(fn: JobTurnSource | null): void {
    source = fn
}

/** The job on `fork` is at its turn `k` (from 0, the same turns in the
 *  same order on every run). Null: go on now; else go on once it resolves. */
export function jobTurn(fork: TakeFork, k: number): Promise<void> | null {
    if (!forkInTake(fork)) return null
    sink?.(fork.job!, k)
    return source?.(fork.job!, k) ?? null
}

/** `fn` at the job's turn `k`: now, or once a replay reaches it. */
export function atJobTurn(fork: TakeFork, k: number, fn: () => void): void {
    const wait = jobTurn(fork, k)
    if (wait) void wait.then(fn)
    else fn()
}
