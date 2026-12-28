import { useEffect, useRef, useState } from "react"
import { setGenerationStatusSink } from "../nodes"

/**
 * The addon model nodes' run status, for the `genStatus` button. The value is
 * the string ButtonControl parses:
 *  - "generating"       -> busy label (animated dots)
 *  - "generating:<n>"   -> busy label with elapsed seconds ("Generating... <n>s"),
 *                          written by the 1 s ticker below
 *  - "error:<message>"  -> persistent error message below the button
 * "idle" clears the entry. A string, because NodeParameters coerces genStatus
 * to one.
 */
export function useGenerationStatuses(): ReadonlyMap<string, string> {
    const [genStatuses, setGenStatuses] = useState<ReadonlyMap<string, string>>(() => new Map())
    // ms. A ref: it feeds the interval, not the render.
    const startMsRef = useRef<Map<string, number>>(new Map())
    const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)

    useEffect(() => {
        const tick = (): void => {
            const now = Date.now()
            setGenStatuses(prev => {
                let next: Map<string, string> | null = null
                for (const [nodeId, startMs] of startMsRef.current) {
                    const elapsed = Math.max(0, Math.floor((now - startMs) / 1000))
                    const val = `generating:${elapsed}`
                    if (prev.get(nodeId) === val) continue
                    if (!next) next = new Map(prev)
                    next.set(nodeId, val)
                }
                return next ?? prev
            })
        }
        const stopTicker = (): void => {
            if (intervalRef.current !== null) {
                clearInterval(intervalRef.current)
                intervalRef.current = null
            }
        }
        const startTicker = (): void => {
            if (intervalRef.current === null) intervalRef.current = setInterval(tick, 1000)
        }

        setGenerationStatusSink((nodeId, status, message) => {
            if (status === "generating") {
                if (!startMsRef.current.has(nodeId)) startMsRef.current.set(nodeId, Date.now())
                startTicker()
            } else {
                startMsRef.current.delete(nodeId)
                if (startMsRef.current.size === 0) stopTicker()
            }
            const nextVal =
                status === "idle" ? null
                : status === "error" ? `error:${message ?? "Generation failed"}`
                : "generating"
            setGenStatuses(prev => {
                const cur = prev.get(nodeId) ?? null
                if (cur === nextVal) return prev
                const next = new Map(prev)
                if (nextVal === null) next.delete(nodeId)
                else next.set(nodeId, nextVal)
                return next
            })
        })
        return () => {
            stopTicker()
            setGenerationStatusSink(null)
        }
    }, [])
    return genStatuses
}
