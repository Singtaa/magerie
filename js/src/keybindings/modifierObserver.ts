import type { ModifierState } from "./types"
// The native modifier observer has one slot; this shares it, so the tooltip
// HUD's Alt detail mode and the paint tools' Alt eyedropper both hear a
// modifier-only press (Option alone never becomes a key event on the Mac).

const listeners = new Set<(state: ModifierState) => void>()

function dispatch(state: ModifierState): void {
    for (const listener of [...listeners]) listener(state)
}

/** Called on every modifier-mask change; returns the unsubscribe. */
export function subscribeModifiers(listener: (state: ModifierState) => void): () => void {
    if (typeof magerie === "undefined" || !magerie.setGlobalModifierObserver) return () => {}
    listeners.add(listener)
    if (listeners.size === 1) magerie.setGlobalModifierObserver(dispatch)
    return () => {
        if (!listeners.delete(listener)) return
        if (listeners.size === 0) magerie.setGlobalModifierObserver?.(null)
    }
}
