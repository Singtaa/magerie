// For the test runner only. An engine a test never disposes stays registered
// and ticked by App::Update for the rest of the run, holding its textures, and
// its ticks land in the next suite. The runner turns tracking on and disposes
// each top-level suite's engines (dispose() is idempotent). In the app
// tracking is never on and nothing is retained.

interface Disposable {
    dispose(): void
}

let tracked: Set<Disposable> | null = null

/** Turns tracking on; returns the engines created since. */
export function _trackEnginesForTests(): Set<Disposable> {
    tracked ??= new Set()
    return tracked
}

/** Call once the native handle exists. */
export function trackEngine(engine: Disposable): void {
    tracked?.add(engine)
}
