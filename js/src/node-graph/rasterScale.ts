// The board's settled raster scale: what text re-rasters at once a zoom
// stops (500 ms after the last pinch tick, or at once after a view jump).
// The two places that settle it call applyRasterScale, so a body that draws
// its own texture (the Mesh preview) can re-render at the new step instead
// of on every zoom tick (useRasterScale).

import { useEffect, useState } from "react"

const listeners = new Set<(scale: number) => void>()
let settled = 1

/** Re-rasters text at `scale` (clamped to at least 1) and tells every
 *  listener. */
export function applyRasterScale(scale: number): void {
    const next = Math.max(1, scale)
    if (typeof magerie !== "undefined" && magerie.setTextRasterScale) magerie.setTextRasterScale(next)
    if (next === settled) return
    settled = next
    for (const fn of listeners) fn(next)
}

/** The settled raster scale, re-rendering the caller when it changes. */
export function useRasterScale(): number {
    const [scale, setScale] = useState(settled)
    useEffect(() => {
        listeners.add(setScale)
        setScale(settled)
        return () => { listeners.delete(setScale) }
    }, [])
    return scale
}
