// Addons: React hook bridging an AddonsController to AddonsPanel. It sits
// beside the panel so addons/ stays a React-free domain engine (#926 A3).
//
// Owns: registry load status, the joined entry list (refreshed when the
// installed inventory changes), per-addon install progress, and the disk-usage
// snapshot for the cache meter. Exposes stable install / cancel / remove /
// pin / enable / enable-anyway / rollback / refresh actions. The UI is
// presentational on top.

import { useCallback, useEffect, useRef, useState } from "react"
import { AddonInUseError } from "../addons"
import type { AddonEntry, AddonsController, CancelSignal, InstallProgress } from "../addons"

export type AddonsLoadStatus = "idle" | "loading" | "ready" | "error"

/** Disk usage snapshot for the cache meter (#371). `maxBytes` 0 = no cap. */
export interface AddonsDiskUsage {
    totalBytes: number
    maxBytes: number
}

export interface UseAddonsResult {
    status: AddonsLoadStatus
    entries: AddonEntry[]
    error?: string
    /** In-flight / terminal install progress, keyed by addon id. */
    installs: Record<string, InstallProgress>
    /** Why an addon's last action did nothing, in plain words, by addon id. */
    notices: Record<string, string>
    /** Installed bytes vs the LRU cap, for the disk meter. */
    usage: AddonsDiskUsage
    refresh: () => void
    install: (id: string) => void
    cancel: (id: string) => void
    remove: (id: string) => void
    setPinned: (id: string, pinned: boolean) => void
    setEnabled: (id: string, enabled: boolean) => void
    enableAnyway: (id: string) => void
    rollback: (id: string) => void
}

function dropKey<T>(obj: Record<string, T>, key: string): Record<string, T> {
    if (!(key in obj)) return obj
    const next = { ...obj }
    delete next[key]
    return next
}

export function useAddons(controller: AddonsController): UseAddonsResult {
    const [status, setStatus] = useState<AddonsLoadStatus>("idle")
    const [entries, setEntries] = useState<AddonEntry[]>([])
    const [error, setError] = useState<string | undefined>(undefined)
    const [installs, setInstalls] = useState<Record<string, InstallProgress>>({})
    const [notices, setNotices] = useState<Record<string, string>>({})
    const [usage, setUsage] = useState<AddonsDiskUsage>({ totalBytes: 0, maxBytes: 0 })
    const signalsRef = useRef<Record<string, CancelSignal>>({})
    // Guards setState from async continuations after unmount (fetchRegistry /
    // install promises outlive the panel when the user closes Settings).
    const mountedRef = useRef(true)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
        }
    }, [])

    const syncFromController = useCallback(() => {
        if (!mountedRef.current) return
        setEntries(controller.list())
        setUsage({ totalBytes: controller.totalBytes(), maxBytes: controller.maxCacheBytes })
    }, [controller])

    const clearNotice = useCallback((id: string) => setNotices(prev => dropKey(prev, id)), [])
    const setNotice = useCallback((id: string, text: string) => {
        if (mountedRef.current) setNotices(prev => ({ ...prev, [id]: text }))
    }, [])

    const refresh = useCallback(() => {
        setStatus("loading")
        setError(undefined)
        controller
            .fetchRegistry()
            .then(() => {
                if (!mountedRef.current) return
                syncFromController()
                setStatus("ready")
            })
            .catch((e: unknown) => {
                if (!mountedRef.current) return
                // Registry unreachable: degrade to the locally-known list so the
                // manager surface keeps its controls offline (#371).
                syncFromController()
                setError((e as Error).message)
                setStatus("error")
            })
    }, [controller, syncFromController])

    useEffect(() => {
        refresh()
        // Installed-inventory changes (install / remove / pin / enable / GC)
        // refresh the joined list + disk usage.
        const sub = controller.subscribe(() => syncFromController())
        return () => sub.unsubscribe()
    }, [controller, refresh, syncFromController])

    const install = useCallback(
        (id: string) => {
            // In-flight guard: a second install for the same id (double-click,
            // Update All re-fire) would race two downloads into the same
            // version dir. First one wins; later requests no-op.
            if (signalsRef.current[id]) return
            clearNotice(id)
            const signal: CancelSignal = { cancelled: false }
            signalsRef.current[id] = signal
            controller
                .install(id, {
                    signal,
                    onProgress: p => {
                        if (mountedRef.current) setInstalls(prev => ({ ...prev, [id]: p }))
                    },
                })
                .then(() => {
                    // Success: subscribe() already refreshed entries to "installed".
                    // Drop the transient progress so the row shows its installed control.
                    delete signalsRef.current[id]
                    if (mountedRef.current) setInstalls(prev => dropKey(prev, id))
                })
                .catch((e: unknown) => {
                    if (e instanceof AddonInUseError) setNotice(id, e.message)
                    // Keep the terminal (error / cancelled) progress so the row can
                    // surface a retry; just release the signal.
                    delete signalsRef.current[id]
                    if (!mountedRef.current) return
                    setInstalls(prev => {
                        const p = prev[id]
                        // A cancelled install reverts to its status control; an errored
                        // one keeps the error so the row can show it.
                        return p && p.phase === "cancelled" ? dropKey(prev, id) : prev
                    })
                })
        },
        [controller, clearNotice, setNotice],
    )

    const cancel = useCallback((id: string) => {
        const sig = signalsRef.current[id]
        if (sig) sig.cancelled = true
    }, [])

    const remove = useCallback(
        (id: string) => {
            setInstalls(prev => dropKey(prev, id))
            clearNotice(id)
            controller.remove(id).catch((e: unknown) => {
                setNotice(id, e instanceof AddonInUseError ? e.message : "Could not remove this addon. Try again.")
            })
        },
        [controller, clearNotice, setNotice],
    )

    const setPinned = useCallback(
        (id: string, pinned: boolean) => {
            controller.setPinned(id, pinned).catch(() => {})
        },
        [controller],
    )

    const setEnabled = useCallback(
        (id: string, enabled: boolean) => {
            controller.setEnabled(id, enabled).catch(() => {})
        },
        [controller],
    )

    const enableAnyway = useCallback(
        (id: string) => {
            controller.enableAnyway(id).catch(() => {})
        },
        [controller],
    )

    const rollback = useCallback(
        (id: string) => {
            clearNotice(id)
            controller.rollback(id).catch((e: unknown) => {
                setNotice(id, e instanceof AddonInUseError ? e.message : "Could not go back to the version before. Try again.")
            })
        },
        [controller, clearNotice, setNotice],
    )

    return {
        status,
        entries,
        error,
        installs,
        notices,
        usage,
        refresh,
        install,
        cancel,
        remove,
        setPinned,
        setEnabled,
        enableAnyway,
        rollback,
    }
}
