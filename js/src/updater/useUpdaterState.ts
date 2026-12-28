// useUpdaterState — subscribe to magerie.updater.state.
//
// Returns the live state ("idle" | "downloading" | "ready") and re-renders
// the calling component on every transition. Safe to call when the native
// binding isn't available (test harness, non-Sparkle build) — returns
// "idle" forever and skips the subscription.

import { useEffect, useState } from "react"
import type { UpdaterState } from "./types"

function readInitialState(): UpdaterState {
    if (typeof magerie === "undefined" || !magerie.updater) return "idle"
    return magerie.updater.state
}

export function useUpdaterState(): UpdaterState {
    const [state, setState] = useState<UpdaterState>(readInitialState)

    useEffect(() => {
        if (typeof magerie === "undefined" || !magerie.updater) return
        const sub = magerie.updater.onStateChanged(s => setState(s))
        return () => sub.unsubscribe()
    }, [])

    return state
}
