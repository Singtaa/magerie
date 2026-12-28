// A listener set with a live mode (#1321): during a gesture a subscriber
// that can write its own element natively does so, and React hears once,
// when the gesture ends. Contract in types.ts.

import type { LiveBatch, LiveListeners, LiveWriter } from "./types"

/** `batch` is read at each notify: the owner may set it after creating the set. */
export function createLiveListeners(batch: () => LiveBatch | null): LiveListeners {
    const writers = new Map<() => void, LiveWriter | undefined>()
    // Listeners whose React update waits for live to end, in subscribe order.
    const waiting = new Set<() => void>()
    let live = false

    const run = (work: () => void): void => {
        const b = batch()
        if (b) b(work)
        else work()
    }

    return {
        subscribe(listener, write) {
            writers.set(listener, write)
            return () => {
                writers.delete(listener)
                waiting.delete(listener)
            }
        },
        notify() {
            if (!live) {
                run(() => { for (const l of writers.keys()) l() })
                return
            }
            const now: Array<() => void> = []
            for (const [l, write] of writers) {
                if (write && write()) waiting.add(l)
                else now.push(l)
            }
            if (now.length > 0) run(() => { for (const l of now) l() })
        },
        setLive(on) {
            if (on === live) return
            live = on
            if (on || waiting.size === 0) return
            const due = [...waiting]
            waiting.clear()
            run(() => { for (const l of due) l() })
        },
        get live() { return live },
    }
}
