// MAL Context Provider
//
// Loads the bundled Magerie Asset Library once on mount and exposes
// the resulting registry through React context. Components that want MAL
// data go through `useMalOptional()` rather than calling
// `loadMal()` themselves — keeps load-cost (and the underlying
// DocumentHandle) singletons inside the provider's lifecycle.
//
// MAL is read-only and loads once per process (the singleton): remounting
// the provider does not reload it.

import React, { createContext, useContext, useMemo } from "react"
import { getMalSingleton, getMalSingletonError } from "./singleton"
import type { MalContextValue, LoadMalOptions } from "./types"
import { detectLibraryFromPath } from "../library"

declare const magerie: {
    document?: { getInitialFilePath?(): string | null }
}

const DEFAULT_VALUE: MalContextValue = { registry: null, error: null, ready: false }

const MalContext = createContext<MalContextValue>(DEFAULT_VALUE)

export interface MalProviderProps {
    /**
     * Forwarded to the first `getMalSingleton()` call. Once the
     * singleton is loaded these are ignored.
     */
    loadOptions?: LoadMalOptions
    children: React.ReactNode
}

export function MalProvider({ loadOptions, children }: MalProviderProps) {
    const value = useMemo<MalContextValue>(() => {
        // When the user is launching the app to *edit* MAL itself
        // (`./run.sh --mal` or opening assets/mal/library.mage from
        // the Finder / Open Recent), don't load the read-only singleton.
        // The working DocumentHandle on this same file already owns the
        // SQLite connection; opening MAL twice in the same process
        // through different code paths is the source of the "I edited
        // MAL but my changes didn't show up" / "second open looks
        // empty" failure modes. The doc itself is the source of truth
        // for the picker — its exported brushes surface through the
        // document asset registry.
        const initialPath = magerie?.document?.getInitialFilePath?.() ?? null
        if (detectLibraryFromPath(initialPath) === "mal") {
            return {
                registry: null,
                error: "MAL is being edited as a document - singleton suppressed",
                ready: true,
            }
        }
        const registry = getMalSingleton(loadOptions)
        return {
            registry,
            error: registry ? null : getMalSingletonError(),
            ready: true,
        }
    // The singleton de-dupes loads internally; passing different
    // `loadOptions` after the first call is intentionally a no-op.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    return (
        <MalContext.Provider value={value}>
            {children}
        </MalContext.Provider>
    )
}

/** Returns the default empty value when called outside an `MalProvider`. */
export function useMalOptional(): MalContextValue {
    return useContext(MalContext)
}
