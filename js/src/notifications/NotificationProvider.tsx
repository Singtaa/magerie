// NotificationProvider — owns the live notification list and the enter/exit
// lifecycle. Rendering lives in NotificationArea; the split is deliberate so
// the host can mount the provider high (anything can publish) and the area
// low (paint order relative to the titlebar and modals).
//
// Lifecycle, per entry:
//   notify()  → inserted with shown:false → one tick later shown:true
//               (the opacity/transform transition needs a committed "before"
//               value to interpolate from, so the enter can't be a single
//               commit)
//   dismiss() → shown:false + exiting:true, slot held for EXIT_MS so the card
//               can actually fade, then removed
//
// Contract for publishers: call notify/dismiss from an effect or an event
// handler, never from a render body. Both setState, so a render-body call is
// an infinite loop — same rule as any useState setter.

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react"

import type { NotificationEntry, NotificationSpec, NotificationsApi } from "./types"

/**
 * Delay between inserting a card and flipping it visible. One tick is enough
 * to get the opacity:0 state committed natively; the transition then runs off
 * the change. Exported so tests don't hardcode it.
 */
const NOTIFICATION_ENTER_DELAY_MS = 16

/** Exit fade duration. Must match the card's transition. */
export const NOTIFICATION_EXIT_MS = 200

interface NotificationContextValue extends NotificationsApi {
    entries: readonly NotificationEntry[]
}

const NotificationContext = createContext<NotificationContextValue | null>(null)

export function NotificationProvider({ children }: { children?: React.ReactNode }) {
    const [entries, setEntries] = useState<NotificationEntry[]>([])

    // Mirror of `entries` for the imperative API. Synced in the render body on
    // purpose: this is local state, so the ref never lags the way a debounced
    // prop would.
    const entriesRef = useRef<NotificationEntry[]>(entries)
    entriesRef.current = entries

    const seqRef = useRef(0)
    // id → pending removal timer. Doubles as the "already exiting" guard so
    // two dismiss() calls in one tick can't fire onDismiss twice.
    const removalTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

    const notify = useCallback((spec: NotificationSpec) => {
        const pending = removalTimersRef.current.get(spec.id)
        if (pending !== undefined) {
            clearTimeout(pending)
            removalTimersRef.current.delete(spec.id)
        }
        setEntries(prev => {
            const i = prev.findIndex(e => e.id === spec.id)
            if (i === -1) {
                return [...prev, { ...spec, seq: seqRef.current++, revision: 0, shown: false, exiting: false }]
            }
            // Full replace of the spec fields, keeping lifecycle state: an
            // update in place must not replay the enter animation. A new
            // revision: the countdown starts again at the full durationMs.
            const next = prev.slice()
            next[i] = { ...spec, seq: prev[i].seq, revision: prev[i].revision + 1, shown: prev[i].shown, exiting: false }
            return next
        })
    }, [])

    const dismiss = useCallback((id: string) => {
        if (removalTimersRef.current.has(id)) return
        const entry = entriesRef.current.find(e => e.id === id)
        if (!entry || entry.exiting) return

        setEntries(prev => prev.map(e => (e.id === id ? { ...e, shown: false, exiting: true } : e)))
        removalTimersRef.current.set(id, setTimeout(() => {
            removalTimersRef.current.delete(id)
            setEntries(prev => prev.filter(e => e.id !== id))
        }, NOTIFICATION_EXIT_MS))

        entry.onDismiss?.()
    }, [])

    const clear = useCallback(() => {
        for (const entry of entriesRef.current) dismiss(entry.id)
    }, [dismiss])

    // Enter: flip freshly-inserted entries visible on the next tick. Returning
    // `prev` unchanged when there is nothing to do keeps React from
    // re-rendering (and re-running this effect) forever.
    useEffect(() => {
        if (!entries.some(e => !e.shown && !e.exiting)) return
        const t = setTimeout(() => {
            setEntries(prev => {
                if (!prev.some(e => !e.shown && !e.exiting)) return prev
                return prev.map(e => (e.shown || e.exiting ? e : { ...e, shown: true }))
            })
        }, NOTIFICATION_ENTER_DELAY_MS)
        return () => clearTimeout(t)
    }, [entries])

    useEffect(() => {
        const timers = removalTimersRef.current
        return () => {
            for (const t of timers.values()) clearTimeout(t)
            timers.clear()
        }
    }, [])

    // Callbacks are stable, so the value only changes when `entries` does.
    const value: NotificationContextValue = { entries, notify, dismiss, clear }

    return (
        <NotificationContext.Provider value={value}>
            {children}
        </NotificationContext.Provider>
    )
}

/**
 * Publish notifications. Throws outside a provider — a swallowed notification
 * is worse than a loud mount bug. Use `useNotificationsOptional()` in
 * components that legitimately render in bare test harnesses.
 */
export function useNotifications(): NotificationsApi {
    const ctx = useContext(NotificationContext)
    if (!ctx) throw new Error("useNotifications must be used inside a NotificationProvider")
    return ctx
}

/** Same, but returns null instead of throwing when no provider is mounted. */
export function useNotificationsOptional(): NotificationsApi | null {
    return useContext(NotificationContext)
}

/** Live entry list. For NotificationArea (and tests). */
export function useNotificationEntries(): readonly NotificationEntry[] {
    const ctx = useContext(NotificationContext)
    return ctx ? ctx.entries : EMPTY
}

const EMPTY: readonly NotificationEntry[] = []
