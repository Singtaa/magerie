// Async chunked iteration with progress reporting.
//
// QuickJS is single-threaded; a tight loop processing N items synchronously
// freezes the UI for the duration. runChunked breaks the work into chunks
// of `chunkSize` items and yields to the event loop between chunks (via
// setTimeout(0)) so React / the native renderer can paint progress
// updates. setTimeout — not RAF — is intentional: we want to yield
// immediately to whatever's queued, not wait for the next paint tick.
//
// Returns the array of results in input order. If the caller cancels the
// progress entry mid-iteration, runChunked breaks out of the loop and
// resolves with whatever results it had collected so far.

import type { ProgressHandle, ProgressOptions, ChunkOptions } from "./types"
import { runWithProgress } from "./runWithProgress"

function yieldToEventLoop(): Promise<void> {
    return new Promise(resolve => { setTimeout(resolve, 0) })
}

/**
 * Iterate `items`, calling `fn(item, index, handle)` for each. Reports
 * progress as `i+1 / items.length` after each chunk; yields to the event
 * loop between chunks so progress UI paints. Honors cancellation: if
 * `handle.cancelled()` flips true, the loop exits and the partial result
 * array is returned.
 *
 * Errors thrown by `fn` propagate out of runChunked — the progress entry
 * is marked failed via runWithProgress, and the partial results are lost.
 * Catch inside `fn` if per-item failures should be skipped instead.
 *
 * Example:
 *   const results = await runChunked(
 *       files,
 *       async (file, i) => embedFile(file),
 *       { label: "Importing images" }
 *   )
 */
export async function runChunked<T, R>(
    items: T[],
    fn: (item: T, index: number, handle: ProgressHandle) => Promise<R> | R,
    options: ChunkOptions,
): Promise<R[]> {
    const chunkSize = Math.max(1, options.chunkSize ?? 1)
    return runWithProgress<R[]>(
        { label: options.label, total: items.length },
        async (handle) => {
            const out: R[] = []
            for (let i = 0; i < items.length; i += chunkSize) {
                if (handle.cancelled()) break
                const end = Math.min(i + chunkSize, items.length)
                for (let j = i; j < end; j++) {
                    if (handle.cancelled()) break
                    out.push(await fn(items[j], j, handle))
                }
                handle.update(out.length)
                if (out.length < items.length) {
                    await yieldToEventLoop()
                }
            }
            return out
        },
    )
}
