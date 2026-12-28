/** A subscriber's native writer: while live, it puts the new value straight
 *  on the subscriber's own element instead of a React render. It returns
 *  false when it cannot (no element yet), and the subscriber's React update
 *  runs at once instead. */
export type LiveWriter = () => boolean

/** A listener set with a live mode (#1321). Live (a gesture is on), a
 *  subscriber that brought a writer is written natively and its React update
 *  waits; every other subscriber is notified as always. Leaving live runs
 *  each waiting update once, so React's state catches up with the elements. */
export interface LiveListeners {
    /** `write`, when given, stands in for `listener` while live. */
    subscribe(listener: () => void, write?: LiveWriter): () => void
    notify(): void
    /** Idempotent. Leaving live runs the waiting updates in one batch. */
    setLive(on: boolean): void
    readonly live: boolean
}

/** A live set's subscribe, as useLiveValue takes it: keep it stable (one per
 *  source), or the hook re-subscribes on every render. */
export type LiveSubscribe = (listener: () => void, write?: LiveWriter) => () => void

/** One value a gesture holds (createLiveCell). A set notifies its readers; live
 *  (from the gesture's start to every end), readers with a writer write their
 *  elements and React waits. */
export interface LiveCell<T> {
    get(): T
    set(value: T): void
    subscribe: LiveSubscribe
    /** Idempotent. Off runs React's catch-up once. */
    setLive(on: boolean): void
}

/** Runs the React updates of one notify together (flushSync in production). */
export type LiveBatch = (work: () => void) => void
