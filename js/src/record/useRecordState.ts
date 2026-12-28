// The recorder's state, re-rendering only the component that reads it.

import { useEffect, useState, useSyncExternalStore } from "react"
import { getRecordState, subscribeRecordState } from "./store"
import type { RecordState } from "./types"

export function useRecordState(): RecordState {
    return useSyncExternalStore(subscribeRecordState, getRecordState)
}

/** Whole seconds since `startedAt`, ticking while it is set: one timer, due
 *  at each next whole second, so the text changes (and the window draws)
 *  once a second and never between. Mount it only where the time shows. */
export function useElapsedSeconds(startedAt: number): number {
    const secondsAt = (now: number) => (startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0)
    const [seconds, setSeconds] = useState(() => secondsAt(Date.now()))
    useEffect(() => {
        if (!startedAt) return
        let timer: ReturnType<typeof setTimeout> | null = null
        const next = () => {
            const now = Date.now()
            setSeconds(secondsAt(now))
            const intoSecond = (now - startedAt) % 1000
            timer = setTimeout(function tickRecordingClock() { next() }, 1000 - intoSecond + 5)
        }
        next()
        return () => { if (timer) clearTimeout(timer) }
    }, [startedAt])
    return seconds
}

/** 0:07, 12:34, 1:02:03. */
export function formatElapsed(seconds: number): string {
    const h = Math.floor(seconds / 3600)
    const m = Math.floor((seconds % 3600) / 60)
    const s = seconds % 60
    const ss = String(s).padStart(2, "0")
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`
}
