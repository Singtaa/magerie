// A value that changes several times a second while video plays: a session's
// time, the Timeline's playhead. The owner writes it without rendering; only
// the small leaves that show it subscribe and re-render, and everything else
// reads `current` when it renders or acts. A whole Monitor or Timeline body
// re-rendering per status poll cost 31-41 ms on the main thread each time,
// which hitched the board under Play (#1056).

import { useSyncExternalStore } from "react"

export interface LiveValue<T> {
    /** The latest value, for handlers and renders. Write it through set(). */
    current: T
    /** Notifies only on a change (Object.is). */
    set(next: T): void
    /** Stable identity, so it can go straight to useSyncExternalStore. */
    subscribe(listener: () => void): () => void
}

export function createLiveValue<T>(initial: T): LiveValue<T> {
    const listeners = new Set<() => void>()
    const value: LiveValue<T> = {
        current: initial,
        set(next) {
            if (Object.is(next, value.current)) return
            value.current = next
            for (const listener of [...listeners]) listener()
        },
        subscribe(listener) {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
        },
    }
    return value
}

const NO_SUBSCRIPTION = () => () => {}

/** The current value, re-rendering the caller on every change while
 *  `follow` (default true). An owner that needs the value only in some states
 *  passes `follow` false otherwise: it still reads the latest value whenever
 *  it renders for another reason. */
export function useLiveValue<T>(value: LiveValue<T>, follow = true): T {
    return useSyncExternalStore(follow ? value.subscribe : NO_SUBSCRIPTION, () => value.current)
}
