// strokeActive — "a paint stroke is in progress", as a channel, not NodeGraph state.
//
// It was `useState` in NodeGraph, so every pen-down re-rendered the whole board
// to hand one boolean to the BrushCursor (crosshair while stroking) and the
// debug probe. On the Windows Balanced plan that render ran at the CPU's floor
// clock, 20-25 ms (#784; docs/pen-down-render-design.md). Its readers now
// subscribe and re-render on their own; the board does not (the #267 pattern).

import { useSyncExternalStore } from "react"
import type { StrokeActiveChannel } from "./types"

export function createStrokeActiveChannel(): StrokeActiveChannel {
    let active = false
    const listeners = new Set<() => void>()
    return {
        get: () => active,
        set: (next: boolean) => {
            if (next === active) return
            active = next
            for (const listener of [...listeners]) listener()
        },
        subscribe: (listener: () => void) => {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
        },
    }
}

const NEVER_ACTIVE: StrokeActiveChannel = {
    get: () => false,
    set: () => {},
    subscribe: () => () => {},
}

/** The channel's value; re-renders only the calling component on a change.
 *  No channel reads as "not stroking". */
export function useStrokeActive(channel: StrokeActiveChannel | undefined): boolean {
    const ch = channel ?? NEVER_ACTIVE
    return useSyncExternalStore(ch.subscribe, ch.get)
}
