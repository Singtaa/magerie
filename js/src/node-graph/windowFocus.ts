// The window's focus (magerie.isWindowFocused / onWindowFocusChange): the one
// native listener, fanned out here, registered while anyone listens.

const listeners = new Set<(focused: boolean) => void>()

export function isWindowFocused(): boolean {
    return magerie.isWindowFocused?.() ?? true
}

/** Calls `fn` on each change of the window's focus; returns the unsubscribe. */
export function onWindowFocusChange(fn: (focused: boolean) => void): () => void {
    if (listeners.size === 0) magerie.onWindowFocusChange?.(focused => { for (const l of [...listeners]) l(focused) })
    listeners.add(fn)
    return () => {
        listeners.delete(fn)
        if (listeners.size === 0) magerie.onWindowFocusChange?.(null)
    }
}
