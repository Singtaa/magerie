// User Library — Singleton accessor
//
// The pipeline-side asset resolver runs once at the top of `App()`,
// before any provider mounts. To bridge that gap we lazy-load the set
// of registries into a module-level slot the first time anyone asks,
// and have the provider + the pipeline share the same instances.
//
// The User Library is a *set* of registries (one per `.mage` in the
// folder), not a single registry. Callers that need to dispatch a
// `userLib:<libId>` ref do so by libId match through
// `getUserLibrarySingletonByLibId(libId)`.

import { notifyLibrariesChanged } from "../library"
import { loadUserLibraries } from "./loader"
import { resolveUserLibraryDir } from "./paths"
import type { UserLibraryRegistry, LoadUserLibrariesOptions } from "./types"

let cachedRegistries: UserLibraryRegistry[] = []
let loadAttempted = false
let lastError: string | null = null

let dirOverride: string | null = null
let skipPathOverride: string | null = null

// Version + subscriber set so `UserLibraryProvider` (and any other
// consumer using `useSyncExternalStore`) re-derives when the
// underlying registry set changes — chiefly after
// `resetUserLibrarySingletons()` fires because the user opened or
// closed a library file as a regular doc.
let version = 0
const listeners = new Set<() => void>()

function notifyChanged(): void {
    version++
    for (const listener of listeners) {
        try { listener() } catch { /* swallow — one subscriber must not break others */ }
    }
    // Instances resolve their sources again (#77).
    notifyLibrariesChanged()
}

/** Monotonic counter; bumped whenever the cached registries are dropped. */
export function getUserLibrarySingletonsVersion(): number {
    return version
}

/** Subscribe to reset notifications. Returns an unsubscribe function. */
export function subscribeToUserLibrarySingletons(listener: () => void): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

/**
 * Override the canonical User Library directory for the rest of this
 * process — tests point this at a temp dir so the singleton doesn't
 * read from `~/.magerie/user-library/`. Pass `null` to clear. Always
 * reset the singleton after changing this.
 */
export function setUserLibraryDirOverride(dir: string | null): void {
    dirOverride = dir
}

/** The folder the singleton reads: the override, else the app's. Null: none. */
export function getUserLibraryDir(): string | null {
    return dirOverride ?? resolveUserLibraryDir()
}

/**
 * Tell the loader to skip a specific `.mage` path (because it's been
 * opened as a regular doc in this app session). Other libraries in
 * the same directory still load. Pass `null` to clear.
 */
export function setUserLibrarySkipPath(path: string | null): void {
    skipPathOverride = path
}

/**
 * Returns every loaded User Library registry. Lazy-loads on first call.
 * Returns `[]` when the load failed entirely (no fs, no dir, etc.) or
 * when no `.mage` files were found.
 */
export function getUserLibrarySingletons(
    loadOptions?: LoadUserLibrariesOptions,
): readonly UserLibraryRegistry[] {
    if (loadAttempted) return cachedRegistries
    loadAttempted = true
    const effective: LoadUserLibrariesOptions = {
        ...loadOptions,
        dir: loadOptions?.dir ?? dirOverride ?? undefined,
        skipPath: loadOptions?.skipPath ?? skipPathOverride ?? undefined,
    }
    const result = loadUserLibraries(effective)
    if (result.ok) {
        cachedRegistries = result.registries.slice()
        lastError = null
    } else {
        cachedRegistries = []
        lastError = result.error
    }
    return cachedRegistries
}

/** Find a loaded library by its `libId`, or null when none matches. */
export function getUserLibrarySingletonByLibId(libId: string): UserLibraryRegistry | null {
    for (const reg of getUserLibrarySingletons()) {
        if (reg.libId === libId) return reg
    }
    return null
}

/** Last load error message, or null when load succeeded / hasn't run. */
export function getUserLibrarySingletonError(): string | null {
    return lastError
}

/**
 * Drop the cached registries (closes each underlying handle) so the
 * next `getUserLibrarySingletons` call re-scans from disk, then notify
 * subscribers so the React provider re-derives and consumers see the
 * fresh set. Tests use this between cases that want different fixture
 * contents; the app uses it when the user opens / closes a library
 * file as a regular doc.
 */
export function resetUserLibrarySingletons(): void {
    for (const reg of cachedRegistries) {
        try { reg.close() } catch { /* already closed */ }
    }
    cachedRegistries = []
    loadAttempted = false
    lastError = null
    notifyChanged()
}
