// MAL Singleton Accessor
//
// `MalProvider` is the React-friendly way to get at the asset library —
// but the pipeline's asset-path resolver runs ONCE per app boot at the
// top of `App()`, before `MalProvider` mounts as a child. To bridge that
// gap we lazy-load the registry into a module-level slot the first time
// anyone asks for it, and have both `MalProvider` and the pipeline
// wiring share the same instance, loaded once per process.

import { loadMal } from "./loader"
import type { MalRegistry, LoadMalOptions } from "./types"

let cachedRegistry: MalRegistry | null = null
let loadAttempted = false
let lastError: string | null = null

/**
 * Returns the bundled MAL registry. Lazy-loads on first call. Returns
 * null when the bundle isn't installed (e.g. fresh CI environment) or
 * the load failed; subsequent calls re-use the cached null instead of
 * re-attempting on every poll.
 */
export function getMalSingleton(loadOptions?: LoadMalOptions): MalRegistry | null {
    if (loadAttempted) return cachedRegistry
    loadAttempted = true
    const result = loadMal(loadOptions)
    if (result.ok) {
        cachedRegistry = result.registry
        lastError = null
    } else {
        cachedRegistry = null
        lastError = result.error
    }
    return cachedRegistry
}

/** Last load error message, or null when the load succeeded / hasn't run. */
export function getMalSingletonError(): string | null {
    return lastError
}
