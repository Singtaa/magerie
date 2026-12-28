// The recorder's state for the UI: one store per JS runtime (one window).
// Changes are rare (a take's start and end), so a plain listener set.

import { registerSuiteGlobal } from "../utils"
import type { RecordState } from "./types"

let state: RecordState = { recording: false, quiet: false, startedAt: 0, lastTake: null, error: null, punch: null, exportRun: null }
const listeners = new Set<() => void>()

export function getRecordState(): RecordState {
    return state
}

export function subscribeRecordState(listener: () => void): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

export function setRecordState(patch: Partial<RecordState>): void {
    state = { ...state, ...patch }
    for (const l of [...listeners]) l()
}

registerSuiteGlobal("record state", { capture: () => state, restore: (value) => setRecordState(value) })
