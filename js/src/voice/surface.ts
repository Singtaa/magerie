// The editor open over the board (docs/design/voice-notes.md section 10.2i):
// while one is, the acts (capture.ts) and the track (track.ts) are its own.
// Each asks here, so one press gets one answer, and a press open when the
// editor opens or closes ends on what it was made on.

import type { VoiceSurface, VoiceSurfacePick } from "./types"

type Change = (next: VoiceSurface | null, was: VoiceSurface | null) => void

let surface: VoiceSurface | null = null
const listeners = new Set<Change>()
/** What each press named, by its pointer event: the acts and the track both ask. */
const answers = new WeakMap<object, VoiceSurfacePick | null>()

export function voiceSurface(): VoiceSurface | null {
    return surface
}

/** The editor that took the board's place; null: the board again. */
export function setVoiceSurface(next: VoiceSurface | null): void {
    if (next === surface) return
    const was = surface
    // Told first: what is open closes while `was` still answers.
    for (const listener of [...listeners]) listener(next, was)
    surface = next
}

export function onVoiceSurface(listener: Change): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

/** What the press `down` began names on `on`. */
export function surfacePick(on: VoiceSurface, down: object, kind: Parameters<VoiceSurface["pick"]>[0], win: { x: number; y: number }[]): VoiceSurfacePick | null {
    const known = answers.get(down)
    if (known !== undefined) return known
    const pick = on.pick(kind, win)
    answers.set(down, pick)
    return pick
}
