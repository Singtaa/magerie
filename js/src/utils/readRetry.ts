import type { ReadRetry, RetryTimers } from "./types"
// The one retry policy for reads that can fail for a while and then work (a
// decode, a file on a slow disk, an upload): a failed read is never an answer
// (#901). It reads "not yet" and is asked again after a wait, so one transient
// failure does not blank its consumer for good. Each cache keeps its own
// answers and asks through this; the policy owns the waits and their timers.

/** The waits after each failure in a row. Each wakes the consumer when it
 *  ends; past the last, the next ask waits out the last wait and nothing
 *  wakes on the policy's say. */
export const READ_RETRY_WAITS_MS = [250, 1000, 4000]

const REAL_TIMERS: RetryTimers = {
    set: (fire, ms) => setTimeout(fire, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

interface Waiting {
    /** Failures in a row. */
    failures: number
    /** The running wait, or null once it ended. */
    timer: unknown
    /** The running wait ends in a wake. */
    wakes: boolean
}

export function createReadRetry(timers: RetryTimers = REAL_TIMERS): ReadRetry {
    const keys = new Map<string, Waiting>()
    const stop = (w: Waiting) => {
        if (w.timer !== null) timers.clear(w.timer)
        w.timer = null
    }
    const drop = (key: string) => {
        const w = keys.get(key)
        if (!w) return
        stop(w)
        keys.delete(key)
    }
    return {
        failed(key, wake) {
            let w = keys.get(key)
            if (!w) {
                w = { failures: 0, timer: null, wakes: false }
                keys.set(key, w)
            }
            stop(w)
            const wait = READ_RETRY_WAITS_MS[Math.min(w.failures, READ_RETRY_WAITS_MS.length - 1)]
            const wakes = w.failures < READ_RETRY_WAITS_MS.length
            w.failures++
            w.wakes = wakes
            const armed = w
            armed.timer = timers.set(() => {
                armed.timer = null
                if (wakes) wake()
            }, wait)
            return wait
        },
        due(key) {
            return (keys.get(key)?.timer ?? null) === null
        },
        waking(key) {
            const w = keys.get(key)
            return !!w && w.timer !== null && w.wakes
        },
        succeeded: drop,
        forget: drop,
        reset() {
            for (const w of keys.values()) stop(w)
            keys.clear()
        },
    }
}
