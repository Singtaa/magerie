// Brush settings as a live source (#912). The board reads them when a stroke
// starts and only the ring subscribes, so a change re-renders what shows the
// settings instead of the whole board: a [ / ] press commits the size once
// per key repeat, and as a prop each press re-rendered NodeGraph.

import { useLayoutEffect, useState } from "react"
import type { BrushSettings, BrushSettingsSource, WritableBrushSettingsSource } from "./types"

export function createBrushSettingsSource(initial: BrushSettings): WritableBrushSettingsSource {
    let current = initial
    const listeners = new Set<() => void>()
    return {
        get: () => current,
        subscribe(listener) {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
        },
        set(settings) {
            if (settings === current) return
            current = settings
            for (const l of listeners) l()
        },
    }
}

/** One source for this component's life, following `settings`. It is set
 *  after the render that produced the value (a layout effect, so before the
 *  frame shows): a subscriber hears it then, never during another
 *  component's render. */
export function useBrushSettingsSource(settings: BrushSettings): BrushSettingsSource {
    const [source] = useState(() => createBrushSettingsSource(settings))
    useLayoutEffect(() => { source.set(settings) }, [source, settings])
    return source
}
