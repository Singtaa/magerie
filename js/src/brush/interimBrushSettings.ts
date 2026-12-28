// Toolbar slider drags write here per move instead of to React state, which
// would re-render the whole board at pen rate. Only per-move readers (the
// cursor ring) subscribe; the gesture's end commits once through the normal
// settings path and clears this.

import type { BrushSettings } from "./types"

type Listener = () => void

let overlay: Partial<BrushSettings> | null = null
const listeners = new Set<Listener>()

function notify(): void {
    for (const l of listeners) l()
}

export function setInterimBrushSettings(partial: Partial<BrushSettings>): void {
    overlay = { ...overlay, ...partial }
    notify()
}

export function clearInterimBrushSettings(): void {
    if (overlay === null) return
    overlay = null
    notify()
}

/** null outside a gesture. Identity-stable between mutations, so it is a
 *  valid useSyncExternalStore snapshot. */
export function getInterimBrushSettings(): Partial<BrushSettings> | null {
    return overlay
}

export function subscribeInterimBrushSettings(fn: Listener): () => void {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
}
