// Imperative helper around magerie.progress.*. Handles start / done /
// fail bookkeeping so callers can focus on their work. The body receives
// a ProgressHandle for update() + cancelled() checks.

import type { ProgressHandle, ProgressOptions } from "./types"

/**
 * Run an async op while a progress entry is live. The entry is created
 * before `body` runs and resolved (done / fail) automatically based on
 * how `body` returns or throws. Returns whatever `body` returns.
 *
 * Cancellation: callers must check `handle.cancelled()` themselves and
 * unwind cleanly. If the body returns without finishing, the registry
 * entry stays in whatever terminal state the registry picked (cancelled
 * was already set when cancel() ran).
 *
 * Example:
 *   await runWithProgress({ label: "Importing", total: files.length },
 *     async (handle) => {
 *         for (let i = 0; i < files.length; i++) {
 *             if (handle.cancelled()) break
 *             await processFile(files[i])
 *             handle.update(i + 1)
 *         }
 *     })
 */
export async function runWithProgress<T>(
    options: ProgressOptions,
    body: (handle: ProgressHandle) => Promise<T> | T,
): Promise<T> {
    const id = magerie.progress.start(options.label, options.total ?? 0)
    const handle: ProgressHandle = {
        id,
        update(current: number) {
            magerie.progress.update(id, current)
        },
        cancelled() {
            return magerie.progress.isCancelled(id)
        },
    }
    try {
        const result = await body(handle)
        // If the caller already cancelled the entry, leave it cancelled —
        // don't promote a cancelled-mid-work op back to done.
        if (!magerie.progress.isCancelled(id)) {
            magerie.progress.done(id)
        }
        return result
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        magerie.progress.fail(id, message)
        throw err
    }
}
