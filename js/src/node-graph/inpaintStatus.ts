// In-flight registry for the zero-wiring Content-Aware Fill, a module
// singleton (as usePainting's activePaintingNodeIds). The async fill marks
// begin/end, ImageNode shows an indeterminate busy pill (the on-device model
// takes seconds at large sizes and has no progress callback), and the action
// swallows repeat triggers while a run is in flight, from either entry point
// (selection menu, layer-row menu).

import { useEffect, useReducer } from "react"

const inFlight = new Set<string>()
const listeners = new Set<() => void>()

function emit(): void {
    // Copy before iterating — a listener may unsubscribe during dispatch.
    for (const listener of [...listeners]) listener()
}

export function beginInpaint(nodeId: string): void {
    if (inFlight.has(nodeId)) return
    inFlight.add(nodeId)
    emit()
}

/** Mark a node's fill as finished (success or error). */
export function endInpaint(nodeId: string): void {
    if (!inFlight.delete(nodeId)) return
    emit()
}

/** Non-reactive read — the action-level repeat-trigger guard. */
export function isInpaintInFlight(nodeId: string): boolean {
    return inFlight.has(nodeId)
}

/** Reactive read for node chrome (the ImageNode busy pill). */
export function useInpaintInFlight(nodeId: string): boolean {
    const [, force] = useReducer((c: number) => c + 1, 0)
    useEffect(() => {
        const listener = () => force()
        listeners.add(listener)
        return () => { listeners.delete(listener) }
    }, [])
    return inFlight.has(nodeId)
}
