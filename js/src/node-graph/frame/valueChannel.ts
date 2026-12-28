// A value held outside React, set as a useState value is: the components that
// show it subscribe and re-render on their own, so a gesture that sets it per
// move renders them, not NodeGraph (the #267 pattern). A set that leaves the
// same value notifies no one. The member store's session state is made of
// these (the drag offsets, the live member transform).

import { useSyncExternalStore } from "react"
import type { SetStateAction } from "react"
import type { ValueChannel } from "./types"

export function createValueChannel<T>(initial: T): ValueChannel<T> {
    let value = initial
    const listeners = new Set<() => void>()
    return {
        get: () => value,
        set: (update: SetStateAction<T>) => {
            const next = typeof update === "function" ? (update as (prev: T) => T)(value) : update
            if (next === value) return
            value = next
            for (const listener of [...listeners]) listener()
        },
        subscribe: listener => {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
        },
    }
}

const NO_SUBSCRIBE = () => () => {}

/** The channel's value; re-renders only the calling component. Without a
 *  channel, `fallback`. */
export function useValueChannel<T>(channel: Pick<ValueChannel<T>, "get" | "subscribe"> | undefined, fallback: T): T {
    return useSyncExternalStore(channel?.subscribe ?? NO_SUBSCRIBE, channel ? channel.get : () => fallback)
}
