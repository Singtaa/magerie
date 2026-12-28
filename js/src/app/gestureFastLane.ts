// During an interim gesture (a slider or light drag) the scheduler idles
// ~debounceMs between passes, capping the preview near 10 fps though a pass
// costs a few ms. Debounce 0 lets the latest-wins scheduler self-throttle to
// pass duration.
//
// The controls have NO pointer-cancel path, so a gesture that never commits
// would leak the 0: a watchdog re-armed every frame restores it once the
// gesture stops.
//
// The pipeline's gesture flag (#1314) is held for the same span: while it is
// on, an async settle leaves the nodes below it for the next slice (running
// them at once cost a drag 12% of frames); once it is off they run at once,
// so the board's end lands sooner after release. However the gesture ends (a
// commit, the pointer gone, focus lost, the node deleted, the board closed),
// restore() clears it, first.

/** `getDebounceMs()` is the live value (production runs 50, not the default
 *  100), captured on the first interim. */
export interface FastLaneEngine {
    getDebounceMs(): number
    setDebounceMs(ms: number): void
    setGestureActive(on: boolean): void
}

export interface GestureFastLane {
    onParamChange(interim: boolean): void
    /** Idempotent. */
    dispose(): void
}

const DEFAULT_FAST_LANE_WATCHDOG_MS = 250

/** For deterministic tests. */
export interface FastLaneTimers {
    set(fn: () => void, ms: number): unknown
    clear(handle: unknown): void
}

const REAL_TIMERS: FastLaneTimers = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}

export function createGestureFastLane(
    engine: FastLaneEngine,
    watchdogMs: number = DEFAULT_FAST_LANE_WATCHDOG_MS,
    timers: FastLaneTimers = REAL_TIMERS,
): GestureFastLane {
    // null = not in a gesture.
    let savedMs: number | null = null
    let watchdog: unknown = null

    const restore = (): void => {
        if (watchdog !== null) {
            timers.clear(watchdog)
            watchdog = null
        }
        if (savedMs !== null) {
            const ms = savedMs
            savedMs = null
            // Both run whichever throws: a flag left on keeps the hops off.
            try { engine.setGestureActive(false) } finally { engine.setDebounceMs(ms) }
        }
    }

    return {
        onParamChange(interim: boolean): void {
            if (interim) {
                if (savedMs === null) {
                    savedMs = engine.getDebounceMs()
                    engine.setGestureActive(true)
                    engine.setDebounceMs(0)
                }
                if (watchdog !== null) timers.clear(watchdog)
                watchdog = timers.set(restore, watchdogMs)
            } else {
                restore()
            }
        },
        dispose: restore,
    }
}
