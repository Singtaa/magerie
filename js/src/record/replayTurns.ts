// A replay's job turns (determinism/jobTurns.ts; docs/design/record-mode.md
// section 4): work that runs across event-loop turns (a drop, a paste's
// fills, a probe, a bake) reached each turn at Record between two input rows,
// and the take has a JOB_TURN ui note there. In a replay a turn goes on only
// once every row before it at Record has played, and the player's gate holds
// the rows after it until the job is there: a bake that met an edit at frame
// k meets it there again, from whichever side the job runs faster.
//
// A turn the take does not have goes on at once; one the job never reaches
// holds the player for HOLD_MAX_MS, then lifts. Both are drift in the report.

import type { ReplayReportLine } from "./types"

/** A ui row kind: one job's turn, as `d: { job, k }`. */
export const JOB_TURN = "jobTurn"

/** How long a turn the job never reaches holds the player. */
const HOLD_MAX_MS = 10_000

interface Turn {
    job: string
    k: number
    t: number
    /** The job got here in this play. */
    reached: boolean
    /** The job went on from here, or the turn was lifted. */
    done: boolean
    go: (() => void) | null
    /** The wall clock when the player first stood at this turn. */
    heldSince: number | null
}

let turns = new Map<string, Turn>()
let report: ReplayReportLine[] = []

const keyOf = (job: string, k: number) => `${job}:${k}`

/** The turn notes of a take's ui rows. */
export function readTurns(ui: readonly { t: number; k: string; d?: unknown }[]): { t: number; job: string; k: number }[] {
    const out: { t: number; job: string; k: number }[] = []
    for (const u of ui) {
        if (u.k !== JOB_TURN) continue
        const d = u.d as { job?: unknown; k?: unknown } | undefined
        if (!d || typeof d.job !== "string" || typeof d.k !== "number") continue
        out.push({ t: u.t, job: d.job, k: d.k })
    }
    return out
}

/** A play from `fromMs`: turns before it are past (the board holds the take
 *  as of there). */
export function startTurns(list: readonly { t: number; job: string; k: number }[], fromMs: number): void {
    stopTurns()
    for (const n of list) {
        const past = n.t < fromMs
        turns.set(keyOf(n.job, n.k), { job: n.job, k: n.k, t: n.t, reached: past, done: past, go: null, heldSince: null })
    }
}

export function stopTurns(): void {
    for (const turn of turns.values()) turn.go?.()
    turns = new Map()
    report = []
}

/** Every row up to `t` has played. */
function passed(t: number): boolean {
    const s = magerie.record?.playStatus()
    if (!s?.loaded) return true
    return s.nextMs < 0 || s.nextMs > t
}

/** The job turn source (setJobTurnSource): null to go on now, else a promise
 *  that resolves once the rows before the turn have played. */
export function turnSource(job: string, k: number): Promise<void> | null {
    const turn = turns.get(keyOf(job, k))
    if (!turn) {
        // A turn this play made and the take did not: the job's own way. A
        // take with no turns at all (from before them) has nothing to say.
        if (turns.size > 0) {
            const t = magerie.record?.playNowMs() ?? 0
            report.push({ t, kind: "drift", text: `drift: job ${job} turn ${k} is not in the take` })
        }
        return null
    }
    if (turn.done) return null
    turn.reached = true
    if (passed(turn.t)) {
        turn.done = true
        return null
    }
    return new Promise<void>((resolve) => {
        turn.go = () => {
            turn.go = null
            turn.done = true
            resolve()
        }
    })
}

/** A step of the check: a waiting turn whose rows have played goes on, and a
 *  turn the player stands at past HOLD_MAX_MS lifts. `now` is the wall clock. */
export function stepTurns(now: number): void {
    const s = magerie.record?.playStatus()
    for (const turn of turns.values()) {
        if (turn.done) continue
        if (turn.go && passed(turn.t)) {
            turn.go()
            continue
        }
        if (turn.reached || !s) continue
        // The player stands at this turn (the gate holds it there) and the
        // job has not come.
        if (s.nowMs < turn.t || (s.nextMs >= 0 && s.nextMs <= turn.t)) continue
        turn.heldSince ??= now
        if (now - turn.heldSince >= HOLD_MAX_MS) {
            turn.done = true
            report.push({ t: turn.t, kind: "drift", text: `drift: job ${turn.job} turn ${turn.k} never came; lifted` })
        }
    }
}

/** Where the player waits for a job: the earliest turn not done, -1 for none. */
export function turnGate(): number {
    let gate = -1
    for (const turn of turns.values()) {
        if (!turn.done && (gate < 0 || turn.t < gate)) gate = turn.t
    }
    return gate
}

/** A turn is still to come or waiting. */
export function turnsPending(): boolean {
    for (const turn of turns.values()) if (!turn.done) return true
    return false
}

/** What this play's turns found, in take order. */
export function turnReport(): ReplayReportLine[] {
    return report
}
