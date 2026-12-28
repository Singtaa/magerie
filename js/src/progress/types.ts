// Progress system shape file. Re-exports the native ProgressEntry from the
// magerie binding declaration so consumers import from `../progress` and
// don't reach into `../magerie.d.ts` directly.

export type { ProgressEntry } from "../magerie"

/** Options accepted by runWithProgress + runChunked. */
export interface ProgressOptions {
    /** Toast label. */
    label: string
    /** Total work units. Omit (or pass 0) for indeterminate (marquee in UI). */
    total?: number
}

/** Handle exposed to the body of `runWithProgress(...)`. */
export interface ProgressHandle {
    /** The registry id; useful if you need to pass it to other systems. */
    readonly id: number
    /** Advance progress. Monotonic; clamped to total. Throttled at the
     *  native registry layer so calling this in a tight loop is fine. */
    update(current: number): void
    /** True if cancel() was requested. Cheap (lock-free in native). */
    cancelled(): boolean
}

export interface ChunkOptions extends ProgressOptions {
    /** Items per chunk before yielding. Defaults to 1 (yield after every
     *  item). Larger values amortize the yield cost across more work but
     *  delay the first progress repaint. */
    chunkSize?: number
}
