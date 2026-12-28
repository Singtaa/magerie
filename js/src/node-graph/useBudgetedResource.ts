// Shared React seam over a peeked cache + budgeted subscription (#563).
//
// The deferred-thumbnail hooks (brush picker chips, Omni Library live brush
// previews) share one shape: resolve synchronously from a persistent cache
// when warm (no placeholder flash), otherwise reset to null — the caller
// shows its fallback, and stale state must not outlive a deferred free of
// the old resource — and subscribe to a budgeted queue for the streamed
// result. The subtle parts of that shape (initializer peek, reset-on-miss,
// unsubscribe on deps change / unmount) live here once, so a fix lands in
// both hooks.

import { useEffect, useState } from "react"

export function useBudgetedResource<T>(
    /** Cache-only lookup; called at mount and on every deps change. */
    peek: () => T | null,
    /** Enqueue the cold resolve; returns an unsubscribe. Called only on a
     *  peek miss. */
    subscribe: (onReady: (value: T | null) => void) => () => void,
    /** Reactive inputs of peek/subscribe. The closures themselves are fresh
     *  every render and must NOT be dependencies. */
    deps: readonly unknown[],
): T | null {
    const [value, setValue] = useState<T | null>(peek)
    useEffect(() => {
        const cached = peek()
        if (cached !== null) {
            setValue(cached)
            return
        }
        // Cold (re-)resolve: drop the previous value NOW. Keeping it would
        // show the wrong resource after the inputs changed, and after an
        // invalidation the old value may be freed a tick later (the #546
        // H3.2 deferred-free contract) — state must not outlive it.
        setValue(null)
        return subscribe(setValue)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, deps)
    return value
}
