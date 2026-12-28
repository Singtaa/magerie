// React hook for the magerie.progress registry. Subscribes on mount,
// unsubscribes on unmount, returns the current entries snapshot. Re-renders
// on every change.
//
// Consumers are typically the <ProgressToasts /> UI mounted near the app
// root, but any component that wants to react to in-flight ops can use
// this — e.g. a status badge in the titlebar showing "3 ops in progress".

import { useEffect, useState } from "react"

import type { ProgressEntry } from "./types"

export function useProgressEntries(): ProgressEntry[] {
    const [entries, setEntries] = useState<ProgressEntry[]>(
        () => magerie.progress.getSnapshot()
    )

    useEffect(() => {
        // Subscribe BEFORE re-snapshotting so we can't drop a mutation that
        // lands between the two calls. If a mutation arrives during this
        // window the subscription delivers it; if it arrives during the
        // re-snapshot the subscription delivers it next, last-write-wins.
        // Reverse order would silently miss the in-between mutation.
        const sub = magerie.progress.subscribe((snap) => {
            setEntries(snap)
        })
        setEntries(magerie.progress.getSnapshot())
        return () => { sub.unsubscribe() }
    }, [])

    return entries
}
