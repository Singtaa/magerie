// Whether each Effect node's preview plays: the one place that says so
// (E1b). Playing is what the person asked for,
// node by node; whether a playing body steps this frame is `previewRuns`,
// which also pauses it off screen, with the window not focused, or when the
// body is too small to see. Not saved, no undo; an opened document starts
// with every preview stopped (releaseAllEffects clears it).

const playing = new Set<string>()
const listeners = new Set<(nodeId: string) => void>()

/** Under this many screen pixels on its short side a body does not play. */
export const PREVIEW_MIN_PX = 48

export function isEffectPlaying(nodeId: string): boolean {
    return playing.has(nodeId)
}

export function setEffectPlaying(nodeId: string, on: boolean): void {
    if (playing.has(nodeId) === on) return
    if (on) playing.add(nodeId)
    else playing.delete(nodeId)
    for (const fn of [...listeners]) fn(nodeId)
}

export function toggleEffectPlaying(nodeId: string): void {
    setEffectPlaying(nodeId, !playing.has(nodeId))
}

/** Stops every preview ("*" to the listeners). */
export function stopAllEffects(): void {
    playing.clear()
    for (const fn of [...listeners]) fn("*")
}

export function onEffectPlaybackChange(fn: (nodeId: string) => void): () => void {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
}

/** Whether a body steps its preview now. */
export function previewRuns(state: { playing: boolean; onScreen: boolean; focused: boolean; shortSidePx: number }): boolean {
    return state.playing && state.onScreen && state.focused && state.shortSidePx >= PREVIEW_MIN_PX
}
