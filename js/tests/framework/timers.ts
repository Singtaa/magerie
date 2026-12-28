// Timer helpers for tests.
//
// Two complementary tools:
//
//   1. installMockTimers / withMockTimers — replace globalThis.setTimeout/
//      clearTimeout with a deterministic queue. Lets tests fire timer callbacks
//      explicitly via fireNext() / fireAll(). Use when you need to assert
//      "after N ms, X happens" without waiting real time.
//
//   2. flushTimers — drain real timer callbacks (and queued microtasks) for
//      a fixed number of 1 ms steps. Use when production code uses
//      setTimeout(0)/microtask scheduling and you can't easily mock.
//
// chat-service.test.tsx invented the same shape inline — that pattern is now
// shared here.

import { flushAll } from "./utils"

// Mock timers

interface PendingTimer {
    id: number
    callback: () => void
    delay: number
}

export interface MockTimerHandle {
    /** Number of pending (un-cleared) timers. */
    readonly pending: number
    /** All pending timers (read-only snapshot). */
    list(): ReadonlyArray<{ id: number; delay: number }>
    /**
     * Fire the next pending timer (FIFO). Returns the fired timer's delay.
     * Throws if no timers are pending.
     */
    fireNext(): { id: number; delay: number }
    /**
     * Fire all currently-pending timers in FIFO order. Timers scheduled during
     * firing are NOT auto-fired (call fireAll again to drain). Returns count.
     */
    fireAll(): number
    /**
     * Fire all timers whose delay is ≤ maxDelay. Useful for advancing simulated
     * time without firing far-future timers.
     */
    fireUpTo(maxDelay: number): number
    /** Discard all pending timers without firing them. */
    clearPending(): void
}

let mockState: {
    timers: PendingTimer[]
    nextId: number
    originalSetTimeout: typeof globalThis.setTimeout
    originalClearTimeout: typeof globalThis.clearTimeout
} | null = null

/**
 * Replace globalThis.setTimeout / clearTimeout with a deterministic mock.
 * Pair with `uninstallMockTimers()` (typically in afterEach).
 *
 * @example
 * beforeEach(() => { timers = installMockTimers() })
 * afterEach(uninstallMockTimers)
 *
 * test("reconnects after backoff", () => {
 *     service.disconnect()
 *     expect(timers.pending).toBe(1)
 *     timers.fireNext()
 *     expect(service.getState()).toBe("connecting")
 * })
 */
export function installMockTimers(): MockTimerHandle {
    if (mockState) {
        throw new Error("installMockTimers: already installed — call uninstallMockTimers first")
    }
    mockState = {
        timers: [],
        nextId: 1,
        originalSetTimeout: globalThis.setTimeout,
        originalClearTimeout: globalThis.clearTimeout,
    }
    const state = mockState

    ;(globalThis as { setTimeout: unknown }).setTimeout = (fn: () => void, delay: number) => {
        const id = state.nextId++
        state.timers.push({ id, callback: fn, delay })
        return id
    }
    ;(globalThis as { clearTimeout: unknown }).clearTimeout = (id: number) => {
        const idx = state.timers.findIndex(t => t.id === id)
        if (idx >= 0) state.timers.splice(idx, 1)
    }

    const handle: MockTimerHandle = {
        get pending() { return state.timers.length },
        list() {
            return state.timers.map(t => ({ id: t.id, delay: t.delay }))
        },
        fireNext() {
            const t = state.timers.shift()
            if (!t) throw new Error("fireNext: no pending timer")
            t.callback()
            return { id: t.id, delay: t.delay }
        },
        fireAll() {
            const snapshot = state.timers.slice()
            state.timers.length = 0
            for (const t of snapshot) t.callback()
            return snapshot.length
        },
        fireUpTo(maxDelay: number) {
            const fire: PendingTimer[] = []
            const keep: PendingTimer[] = []
            for (const t of state.timers) {
                (t.delay <= maxDelay ? fire : keep).push(t)
            }
            state.timers = keep
            for (const t of fire) t.callback()
            return fire.length
        },
        clearPending() {
            state.timers.length = 0
        },
    }
    return handle
}

/** Restore the real globalThis.setTimeout / clearTimeout. Safe to call when not installed. */
export function uninstallMockTimers(): void {
    if (!mockState) return
    globalThis.setTimeout = mockState.originalSetTimeout
    globalThis.clearTimeout = mockState.originalClearTimeout
    mockState = null
}

/**
 * Run `fn` with mock timers installed; restore on exit (even on throw).
 *
 * @example
 * withMockTimers(timers => {
 *     service.scheduleReconnect()
 *     expect(timers.pending).toBe(1)
 *     timers.fireNext()
 * })
 */
export function withMockTimers<T>(fn: (timers: MockTimerHandle) => T): T {
    const timers = installMockTimers()
    try {
        return fn(timers)
    } finally {
        uninstallMockTimers()
    }
}

// flushTimers — drain real-timer callbacks

/**
 * Advance native time and flush React/microtask queues for `maxIters` steps.
 * Use this when production code schedules work via `setTimeout(0)` or
 * `Promise.resolve().then(...)` and mocking is impractical.
 *
 * Each iteration: advance magerie time by 1ms, flush passive effects, flush
 * sync, yield once. Always runs every iteration (the host's pending-timer
 * count can't be queried, so there is no idle test). Defaults to 16
 * iterations (16 ms of timers).
 *
 * @example
 * pressKey("Enter", "Enter")  // schedules setTimeout(0) chain
 * await flushTimers()
 * expect(committed).toBe(true)
 */
export async function flushTimers(maxIters = 16): Promise<void> {
    for (let i = 0; i < maxIters; i++) {
        magerie.advanceTime(1)
        flushAll()
        // Yield once to let any thenables resolve.
        await Promise.resolve()
    }
}

// wallSleep: wait on wall time, not the timer clock

// setTimeout runs on the timer clock: every advanceTime moves it (a sleep ends
// early, #671), a take's setTimerClockMs freezes it (a sleep never ends, #708).
// magerie.setRealTimeout is wall time either way; mock timers do not touch it.
// It counts from the last frame, so it can fire up to a frame early.

/** Wait until `ms` of wall time has passed. One timer for the time left, set
 *  again only when it fired early, so a quiet app stays quiet. */
export async function wallSleep(ms: number): Promise<void> {
    const end = Date.now() + ms
    for (let left = ms; left > 0; left = end - Date.now()) {
        await new Promise<void>((resolve) => { magerie.setRealTimeout(() => resolve(), left) })
    }
}
