/**
 * Route B's timing (#770, docs/native-stroke-engine.md § "Route B timing"):
 * one queue of births, release slices and their grid evaluations, keyed on the
 * stroke clock so the committed stream is a function of the input alone. A
 * display frame decides only where the stream is cut into batches.
 *
 *  - Births: a dab fires once at its own sample time (key b).
 *  - Grid: G(k) = t0 + (k * 1000) / 60, from k, never accumulated. At G(k) the
 *    owner evaluates R(k), the re-fires of every dab still growing, with their
 *    size, opacity and final flag fixed there.
 *  - Release: R(k) (newest dab first) is cut into 12 contiguous slices; slice j
 *    holds items ceil(j * n / 12) up to ceil((j + 1) * n / 12) and is keyed at
 *    S(12k + j), S(m) = t0 + (m * 1000) / 720. Ceil, so slice 0 is never empty:
 *    a lone re-fire (the tip's growth) runs at G(k) itself.
 *  - Order: by key; at an equal key slices run before births, then emission
 *    order. An evaluation runs before any event at or after its instant.
 *
 * The schedule knows nothing about dabs: the owner hands it births, evaluates
 * R(k) on request, and fires what comes out.
 */

import type { RefireEvaluator } from "./types"

/** Grid evaluations per second (the catch-up's 60 Hz grid). */
export const REFIRE_GRID_HZ = 60
/** Release slices per grid period: 720 Hz, the least common multiple of 60,
 *  120, 144 and 240, so those displays carry 12, 6, 5 and 3 slices a frame. */
export const REFIRE_SLICES = 12

const enum Rank { Slice = 0, Birth = 1 }

interface Entry<P> {
    key: number
    rank: Rank
    seq: number
    items: P[]
}

export class RefireSchedule<P> {
    private queue: Array<Entry<P>> = []
    private seq = 0
    /** The next grid instant to evaluate is G(nextK). */
    private nextK = 1

    constructor(readonly t0: number) {}

    /** G(k): grid instant k on the stroke clock (ms). */
    gridTime(k: number): number {
        return this.t0 + (k * 1000) / REFIRE_GRID_HZ
    }

    /** S(m): release instant m on the 720 Hz sub-grid (ms). S(12k) === G(k):
     *  both are the correctly rounded quotient of the same rational. */
    releaseTime(m: number): number {
        return this.t0 + (m * 1000) / (REFIRE_GRID_HZ * REFIRE_SLICES)
    }

    /** Queued births and slices not yet run. */
    get pending(): number {
        return this.queue.length
    }

    /** Queue one birth fire at its sample time. */
    birth(key: number, item: P): void {
        this.insert({ key, rank: Rank.Birth, seq: this.seq++, items: [item] })
    }

    /** Run, in order, every evaluation and queued event with a key up to
     *  `limit` (inclusive or strict). `evaluate(k, g)` returns R(k), newest dab
     *  first; null skips evaluations (a barrier's flush runs only what is
     *  already queued). */
    run(limit: number, inclusive: boolean, evaluate: RefireEvaluator<P> | null, fire: (item: P) => void): void {
        const within = (key: number) => inclusive ? key <= limit : key < limit
        for (;;) {
            const head = this.queue[0]
            if (evaluate) {
                const g = this.gridTime(this.nextK)
                if (within(g) && (!head || g <= head.key)) {
                    this.release(this.nextK, evaluate(this.nextK, g))
                    this.nextK++
                    continue
                }
            }
            if (!head || !within(head.key)) return
            this.queue.shift()
            for (const item of head.items) fire(item)
        }
    }

    /** Run everything queued, in order, with no further evaluation: a
     *  barrier's flush. */
    drain(fire: (item: P) => void): void {
        this.run(Infinity, true, null, fire)
    }

    private release(k: number, items: P[]): void {
        const n = items.length
        for (let j = 0; j < REFIRE_SLICES; j++) {
            // ceil(m / 12) in integers: floor((m + 11) / 12).
            const from = Math.floor((j * n + REFIRE_SLICES - 1) / REFIRE_SLICES)
            const to = Math.floor(((j + 1) * n + REFIRE_SLICES - 1) / REFIRE_SLICES)
            if (to > from) {
                this.insert({ key: this.releaseTime(k * REFIRE_SLICES + j), rank: Rank.Slice, seq: this.seq++, items: items.slice(from, to) })
            }
        }
    }

    /** Sorted insert by (key, rank, seq). Entries mostly arrive in order, so
     *  search from the back. */
    private insert(e: Entry<P>): void {
        const q = this.queue
        let i = q.length
        while (i > 0) {
            const p = q[i - 1]
            if (p.key < e.key || (p.key === e.key && (p.rank < e.rank || (p.rank === e.rank && p.seq < e.seq)))) break
            i--
        }
        q.splice(i, 0, e)
    }
}
