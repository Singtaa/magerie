// A local copy of a prop value that the next prop replaces with no second
// render, held outside React so a store can own one (the Frame member store,
// docs/frame-member-store-design.md); usePropMirror is the hook over one. The
// caller writes it (optimistic edits, gestures); a write keeps the key current
// when it was made, so it wins until a newer key arrives. While `hold()` is
// true (an interim gesture owns the value), a new key does not replace it;
// a prop shown without a hold is the value a later hold keeps, so a gesture
// that starts after an edit the board made no write for (an agent's) holds
// what the board showed.
// Replaced NodeGraph's useEffect that copied each new graph into state: two
// board renders per graph, the second 7-12 ms on Windows (#922 lane8b). The
// step toward no mirror at all (#950).

import { useSyncExternalStore } from "react"
import type { SetStateAction } from "react"
import type { PropMirror } from "./types"

interface Arrival<T> {
    key: object
    prop: T
    hold: () => boolean
}

export function createPropMirror<T>(): PropMirror<T> {
    // One key per arrival: undo hands back an earlier graph object, which must
    // not revive a write made under it.
    let propKey: object | null = null
    let latest: Arrival<T> | null = null
    let state: { value: T; key: object } | null = null
    let shown: { value: T } | null = null
    const listeners = new Set<() => void>()
    return {
        sync: (nextKey, prop, hold) => {
            const key = latest && nextKey === propKey ? latest.key : {}
            propKey = nextKey
            latest = { key, prop, hold }
            if (!state) state = { value: prop, key }
            const held = hold()
            // In place: the board shows the prop already, so no new snapshot.
            if (!held && state.key !== key) { state.value = prop; state.key = key }
            shown = { value: held || state.key === key ? state.value : prop }
            return shown.value
        },
        set: (update: SetStateAction<T>) => {
            if (!latest || !state) return
            const prev = latest.hold() || state.key === latest.key ? state.value : latest.prop
            const value = typeof update === "function" ? (update as (prev: T) => T)(prev) : update
            state = { value, key: latest.key }
            for (const listener of [...listeners]) listener()
        },
        released: () => {
            if (!latest || !state || latest.hold() || state.key === latest.key) return
            state = { value: latest.prop, key: latest.key }
            for (const listener of [...listeners]) listener()
        },
        shown: () => shown?.value,
        showsProp: () => state !== null && latest !== null && state.value === latest.prop,
        getState: () => state,
        subscribe: listener => {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
        },
    }
}

/** What a mirror shows for this render's prop; re-renders on each write. */
export function useMirroredProp<T>(mirror: PropMirror<T>, propKey: object, prop: T, hold: () => boolean): T {
    const shown = mirror.sync(propKey, prop, hold)
    useSyncExternalStore(mirror.subscribe, mirror.getState)
    return shown
}
