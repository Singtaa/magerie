// One value a gesture holds, over a live listener set (#1321): a control's
// drag sets it per move, turns live on at the drag's start and off at every
// end. Its readers take it through useLiveValue.

import { createLiveListeners } from "./liveListeners"
import type { LiveCell, LiveWriter } from "./types"

export function createLiveCell<T>(initial: T): LiveCell<T> {
    let held = initial
    const listeners = createLiveListeners(() => null)
    return {
        get: () => held,
        set: (value) => {
            if (value === held) return
            held = value
            listeners.notify()
        },
        subscribe: (listener: () => void, write?: LiveWriter) => listeners.subscribe(listener, write),
        setLive: (on) => listeners.setLive(on),
    }
}
