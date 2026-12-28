// Library access — polymorphic entry points
//
// Consumers that need *a* library (or "the library that owns this ref")
// go through these helpers instead of reaching for any concrete library
// singleton. Adding a new library is a matter of registering it here;
// all call sites pick it up automatically.
//
// Providers self-register at module-evaluation time (mal/index.ts and
// user-library/index.ts call registerLibraryProviders) instead of this
// file value-importing them — that import direction made library↔mal and
// library↔user-library mutual pairs (#316). Load-order is safe: both
// provider modules already value-import library/ (paths + blob helpers),
// so the bundler initializes this module before either registrant runs.

import { parseRef } from "../assets"
import type { AssetRef } from "../assets"
import type { GraphNode } from "../graph-model"
import type { LibraryRegistry, LibraryProviders } from "./types"

const providers: Partial<LibraryProviders> = {}

/** Called by each library module at import time. Partial so mal and
 *  user-library register independently. */
export function registerLibraryProviders(p: Partial<LibraryProviders>): void {
    Object.assign(providers, p)
}

/**
 * Given an AssetRef pointing at a cross-doc library asset (`mal` or
 * `userLib`), return the library that should resolve it. Returns null
 * for in-document refs (`embedded`, `external`, `proxy`) or when no
 * loaded library matches the ref's identity.
 *
 * For `userLib` refs, the `libId` is matched against the loaded set —
 * each `.mage` file in the User Library folder owns its own libId.
 */
export function resolveLibraryRef(ref: AssetRef): LibraryRegistry | null {
    if (ref.kind === "mal") {
        return providers.getMal?.() ?? null
    }
    if (ref.kind === "userLib") {
        return providers.getUserLibraryByLibId?.(ref.libId) ?? null
    }
    return null
}

/**
 * The node a cross-doc `instanceOf` ref (`mal:<id>`, `userLib:<libId>|<id>`)
 * names, from whichever library owns it. Null for a local ref (a bare node
 * id), an unknown scheme, a library that is not loaded, or an id the library
 * does not hold: an instance whose source is gone (#77).
 */
export function resolveInstanceSource(instanceOf: string): GraphNode | null {
    const ref = parseRef(instanceOf)
    if (!ref) return null
    const lib = resolveLibraryRef(ref)
    if (!lib) return null
    const id = ref.kind === "mal" || ref.kind === "userLib" ? ref.id : null
    return id ? lib.getNode(id) : null
}

const changeListeners = new Set<() => void>()

/**
 * Called by a library module when what it holds may have changed (MAL
 * reset, a User Library file opened, closed or reloaded), so whatever
 * resolved refs against it resolves them again. #77: the missing-source
 * badge on an instance clears once its source is back.
 */
export function notifyLibrariesChanged(): void {
    for (const listener of changeListeners) {
        try { listener() } catch { /* one subscriber must not break the others */ }
    }
}

/** Subscribe to `notifyLibrariesChanged`. Returns the unsubscribe. */
export function subscribeToLibraries(listener: () => void): () => void {
    changeListeners.add(listener)
    return () => { changeListeners.delete(listener) }
}
