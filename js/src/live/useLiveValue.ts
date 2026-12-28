// A React value fed by a live listener set (#1321). Out of a gesture it is a
// plain subscription: each notify that changes `read()` sets state. During
// one, `write` puts each new value straight on the subscriber's element and
// React's state holds; when the gesture ends, React takes the last value once.
// What the element shows is kept apart from React's value, so a value that
// comes back to React's mid-gesture is written again: React sees no change and
// would leave the writer's last one on screen.

import { useEffect, useRef, useState } from "react"
import type { LiveSubscribe } from "./types"

/** `key` re-subscribes when what `read` reads changes (a node id). */
export function useLiveValue<T>(
    subscribe: LiveSubscribe | undefined,
    read: () => T,
    write: ((value: T) => boolean) | undefined,
    key?: unknown,
): T {
    const [value, setValue] = useState(read)
    const valueRef = useRef(value)
    // What the element shows: React's value, or the writer's last.
    const shownRef = useRef(value)
    const readRef = useRef(read)
    readRef.current = read
    const writeRef = useRef(write)
    writeRef.current = write
    const hasWriter = write !== undefined

    useEffect(() => {
        if (!subscribe) return
        const current = () => readRef.current()
        const initial = current()
        if (initial !== valueRef.current) {
            valueRef.current = initial
            shownRef.current = initial
            setValue(() => initial)
        }
        const writeLive = (): boolean => {
            const next = current()
            if (next === shownRef.current) return true
            if (!(writeRef.current?.(next) ?? false)) return false
            shownRef.current = next
            return true
        }
        return subscribe(() => {
            const next = current()
            if (next === valueRef.current) {
                // Back to React's value after the writer showed others: React
                // would not render, so the element takes it here.
                if (next !== shownRef.current && writeLive()) return
                shownRef.current = next
                return
            }
            valueRef.current = next
            shownRef.current = next
            setValue(() => next)
        }, hasWriter ? writeLive : undefined)
    }, [subscribe, key, hasWriter])

    return value
}
