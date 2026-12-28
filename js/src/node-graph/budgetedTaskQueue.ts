// Budgeted task queue — deferred, per-tick-budgeted work off the render path.
//
// Extracted from the #557 Omni Library live-preview pump so the brush picker
// (and future thumbnail surfaces) can share the exact drain policy instead of
// re-growing their own queue:
//
//   - Requests are deduped by key; callbacks fan out to every subscriber
//     waiting on that key (N mounted tiles, one render).
//   - The pump always makes progress (>= 1 task per tick) and yields once it
//     has spent `tickBudgetMs`, so one heavy task can't stall input for more
//     than ~a frame.
//   - Unsubscribing removes only that callback; a request whose callbacks all
//     unsubscribe is skipped entirely (no wasted render for unmounted tiles).
//     Once no queued request has a subscriber left, the queue empties and
//     its pump timer goes too, so none outlives the tiles (#897).
//   - A throwing task delivers `null` to its subscribers and the pump keeps
//     draining — one bad task must not strand everything queued behind it.
//
// Scheduling uses setTimeout(0) — tests drain it by advancing native time
// (an advanceTime + flushAll loop, or mock timers; plain flushAll does NOT
// fire it).

export interface BudgetedTaskQueue<P, R> {
    /**
     * Enqueue `payload` under `key` (deduped) and call `onReady` with the
     * result once the pump runs it (`null` if the task threw). Returns an
     * unsubscribe that detaches `onReady`; the task itself is skipped if no
     * subscribers remain.
     */
    request(key: string, payload: P, onReady: (result: R | null) => void): () => void
    /** Number of requests still waiting (skipped-cancelled ones included). */
    size(): number
}

export function createBudgetedTaskQueue<P, R>(
    run: (payload: P) => R,
    tickBudgetMs: number,
): BudgetedTaskQueue<P, R> {
    interface Request {
        key: string
        payload: P
        callbacks: Set<(result: R | null) => void>
    }

    const queue: Request[] = []
    const queuedByKey = new Map<string, Request>()
    let pumpTimer: ReturnType<typeof setTimeout> | null = null

    function schedulePump(): void {
        if (pumpTimer !== null) return
        pumpTimer = setTimeout(pump, 0)
    }

    /** Nothing queued is wanted any more: drop it all, and the pump. */
    function dropIfUnwanted(): void {
        if (queue.some(req => req.callbacks.size > 0)) return
        queue.length = 0
        queuedByKey.clear()
        if (pumpTimer !== null) {
            clearTimeout(pumpTimer)
            pumpTimer = null
        }
    }

    function pump(): void {
        pumpTimer = null
        const start = Date.now()
        while (queue.length > 0) {
            const req = queue.shift()!
            queuedByKey.delete(req.key)
            // Fully-cancelled requests skip the work entirely.
            if (req.callbacks.size > 0) {
                // Guard the task AND the fan-out: pumpTimer is already
                // null here, so an escaped exception would skip the tail
                // reschedule and freeze every queued request until some
                // unrelated request() re-arms the pump.
                let result: R | null = null
                try { result = run(req.payload) } catch { /* delivered as null */ }
                for (const cb of req.callbacks) {
                    try { cb(result) } catch { /* one bad subscriber must not strand the rest */ }
                }
            }
            // Always make progress (>=1 per tick); yield once over budget.
            if (Date.now() - start >= tickBudgetMs) break
        }
        if (queue.length > 0) schedulePump()
    }

    return {
        request(key, payload, onReady) {
            let req = queuedByKey.get(key)
            if (!req) {
                req = { key, payload, callbacks: new Set() }
                queuedByKey.set(key, req)
                queue.push(req)
            }
            req.callbacks.add(onReady)
            schedulePump()
            return () => {
                req.callbacks.delete(onReady)
                if (req.callbacks.size === 0) dropIfUnwanted()
            }
        },
        size() {
            return queue.length
        },
    }
}
