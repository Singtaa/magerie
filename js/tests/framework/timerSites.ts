// timerSites.ts: where each pending timer was made (#897), for the runner's
// leftover report. Most leftovers are an arrow in 0 or 16 ms, so the name
// alone places nothing; the frames of the call that made the timer do.
//
// Loaded first by the framework (index.ts), so it wraps setTimeout and
// setInterval before React's scheduler and the app's modules take their own
// references to them. A timer made through a reference taken earlier, or
// through magerie.setRealTimeout, has no site.
//
// The frames are the minified bundle's ("bundle.js:<line>:<col>"); test.sh and
// test.ps1 map them through the bundle's sourcemap (scripts/map-test-stack.mjs).
//
// A record lasts while its timer is pending: a timeout's goes when it fires or
// is cleared, an interval's when it is cleared (#1321: kept until the next
// test, they grew a 30 s slider drag's heap by 5 MB, about two timers a
// move). The stack is kept as the host gives it and read into frames only
// when a site is asked for, so a timer costs its Error and little more.

/** The globals as the host defines them, for the framework's own timers. */
export const realSetTimeout = globalThis.setTimeout
export const realClearTimeout = globalThis.clearTimeout
const realSetInterval = globalThis.setInterval

/** Frames kept per timer: the call that made it and two callers above it. */
const SITE_FRAMES = 3

const realClearInterval = globalThis.clearInterval

interface Made {
    /** The host's stack at the wrapper: [0] is the wrapper itself. */
    stack: string
    callback: (...args: any[]) => void
    args: unknown[]
}

const made = new Map<number, Made>()

function callerFrames(stack: string): string {
    const frames = stack.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("at "))
    // [0] is the wrapper; the caller's frames follow.
    return frames.slice(1, 1 + SITE_FRAMES).map((l) => l.slice(3)).join(" < ")
}

type Make = (callback: (...args: any[]) => void, ms?: number, ...args: unknown[]) => number

;(globalThis as { setTimeout: unknown }).setTimeout = function setTimeout(callback: (...args: any[]) => void, ms?: number, ...args: unknown[]): number {
    const stack = new Error().stack ?? ""
    let id = 0
    // The host names a timer by its callback (the leftover report, the
    // MAGERIE_TIMER_SPIKE_US log), so the one that forgets the record carries
    // the callback's name.
    const fire = function (this: unknown, ...fireArgs: unknown[]) {
        made.delete(id)
        return callback.apply(this, fireArgs)
    }
    Object.defineProperty(fire, "name", { value: callback.name })
    id = (realSetTimeout as Make)(fire, ms, ...args)
    made.set(id, { stack, callback, args })
    return id
}

;(globalThis as { setInterval: unknown }).setInterval = function setInterval(callback: (...args: any[]) => void, ms?: number, ...args: unknown[]): number {
    const stack = new Error().stack ?? ""
    const id = (realSetInterval as Make)(callback, ms, ...args)
    made.set(id, { stack, callback, args })
    return id
}

;(globalThis as { clearTimeout: unknown }).clearTimeout = function clearTimeout(id: number): void {
    made.delete(id)
    realClearTimeout(id)
}

;(globalThis as { clearInterval: unknown }).clearInterval = function clearInterval(id: number): void {
    made.delete(id)
    realClearInterval(id)
}

/** Where timer `id` was made, "" when it has no site. */
export function siteOf(id: number): string {
    const m = made.get(id)
    return m ? callerFrames(m.stack) : ""
}

/** The first frame of a site: the line that called setTimeout. */
export function firstFrame(site: string): string {
    return site.split(" < ")[0]
}

/** Run now, once, each pending timeout among `pending` made at `frame`
 *  (a site's first frame), and clear it: what its host tick would have done,
 *  without moving the timer clock or firing anything else. Returns how many. */
export function fireTimeoutsMadeAt(frame: string, pending: Iterable<number>): number {
    let fired = 0
    for (const id of pending) {
        const m = made.get(id)
        if (!m || firstFrame(callerFrames(m.stack)) !== frame) continue
        realClearTimeout(id)
        made.delete(id)
        m.callback(...m.args)
        fired++
    }
    return fired
}

/** Forget every site but the pending timers' (the runner calls it at each
 *  test's start, so the map holds one test's timers at most). */
export function keepSites(pending: Iterable<number>): void {
    const keep = new Set(pending)
    for (const id of made.keys()) if (!keep.has(id)) made.delete(id)
}
