import type { BrushSizeLimitHit } from "./types"
// The `[` / `]` brush-size step: 1 for a small brush, 10 for a large one.
// Shared with the demo recorder, which must grow the brush the way the app
// does. Up and down compare differently at the boundaries (`< 10` vs
// `<= 10`), so 10 steps up by 5 and down by 1; that is deliberate.

export const MIN_BRUSH_SIZE = 1
export const MAX_BRUSH_SIZE = 200

export function nextBrushSize(current: number, dir: 1 | -1): number {
    if (dir === 1) {
        const step = current < 10 ? 1 : current < 50 ? 5 : 10
        return Math.min(MAX_BRUSH_SIZE, current + step)
    }
    const step = current <= 10 ? 1 : current <= 50 ? 5 : 10
    return Math.max(MIN_BRUSH_SIZE, current - step)
}

let limitHit: BrushSizeLimitHit | null = null
const limitListeners = new Set<() => void>()

/** The size control shows presses at the limit, so none is silent. */
export function subscribeBrushSizeLimit(listener: () => void): () => void {
    limitListeners.add(listener)
    return () => { limitListeners.delete(listener) }
}

export function getBrushSizeLimitHit(): BrushSizeLimitHit | null {
    return limitHit
}

/** `update` steps the CURRENT size (a state updater), so presses landing
 *  before a re-render each take their own step instead of all computing one
 *  next size from a stale value. */
export function nudgeBrushSize(dir: 1 | -1, latestSize: number, update: (step: (size: number) => number) => void): void {
    if (nextBrushSize(latestSize, dir) === latestSize) {
        limitHit = { limit: dir === 1 ? "max" : "min", seq: (limitHit?.seq ?? 0) + 1 }
        for (const l of limitListeners) l()
        return
    }
    update(size => nextBrushSize(size, dir))
}
