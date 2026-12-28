// The undo history outlives the board (GraphContentArea owns it; NodeGraph
// remounts under it), so a step recorded on one mount may apply on a later
// one and must not close over the mount that made it. Each mount binds what
// its steps act on under a name; a step reads it at apply time through the
// getter.
//
// The newest mount wins: it binds in a layout effect, after the old mount's
// cleanup. With none bound the getter returns the caller's own value.

import { useCallback, useLayoutEffect, useRef } from "react"
import type { ActionLog } from "../../actions"

const bound = new WeakMap<ActionLog, Map<string, { current: unknown }>>()

export function useLogBound<T>(log: ActionLog, name: string, value: T): () => T {
    const own = useRef(value)
    own.current = value
    useLayoutEffect(() => {
        let names = bound.get(log)
        if (!names) {
            names = new Map()
            bound.set(log, names)
        }
        names.set(name, own)
        return () => {
            if (names.get(name) === own) names.delete(name)
        }
    }, [log, name])
    return useCallback(() => (bound.get(log)?.get(name) ?? own).current as T, [log, name])
}
