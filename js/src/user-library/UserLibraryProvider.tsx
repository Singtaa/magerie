// User Library Context Provider
//
// Mirrors `MalProvider` but exposes an *array* of registries — one
// per `.mage` file in the User Library folder. Components that need
// User Library data go through `useUserLibrary()` /
// `useUserLibraryOptional()` instead of importing the singleton
// directly.

import React, { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react"
import {
    getUserLibrarySingletons,
    getUserLibrarySingletonError,
    getUserLibrarySingletonsVersion,
    subscribeToUserLibrarySingletons,
    setUserLibrarySkipPath,
} from "./singleton"
import type { UserLibraryRegistry, UserLibraryContextValue, LoadUserLibrariesOptions } from "./types"
import { isUserLibraryPath } from "./paths"

declare const magerie: {
    document?: { getInitialFilePath?(): string | null }
}

const DEFAULT_VALUE: UserLibraryContextValue = {
    registries: [],
    error: null,
    ready: false,
}

const UserLibraryContext = createContext<UserLibraryContextValue>(DEFAULT_VALUE)

export interface UserLibraryProviderProps {
    /** Forwarded to the first `getUserLibrarySingletons()` call. */
    loadOptions?: LoadUserLibrariesOptions
    children: React.ReactNode
}

export function UserLibraryProvider({ loadOptions, children }: UserLibraryProviderProps) {
    // Subscribe to singleton resets so the context re-derives whenever
    // `resetUserLibrarySingletons()` fires (typically because the user
    // opened or closed a library `.mage` as a regular doc). Without
    // this, consumers like the Omni Assets tab and brush picker would
    // keep showing the stale array reference until next mount.
    const subscribe = useCallback(
        (cb: () => void) => subscribeToUserLibrarySingletons(cb),
        [],
    )
    const version = useSyncExternalStore(
        subscribe,
        getUserLibrarySingletonsVersion,
        getUserLibrarySingletonsVersion,
    )

    const value = useMemo<UserLibraryContextValue>(() => {
        // If the user opened one of the User Library `.mage` files
        // directly (Finder / Open Recent), skip just that file in the
        // loader — the live `DocumentHandle` already owns the SQLite
        // connection on it. Other libraries in the same folder still
        // load through the singleton. Mid-session opens are handled
        // by `App` calling `setUserLibrarySkipPath` +
        // `resetUserLibrarySingletons()` whenever the active doc
        // becomes / stops being a library file.
        const initialPath = magerie?.document?.getInitialFilePath?.() ?? null
        if (initialPath && isUserLibraryPath(initialPath)) {
            setUserLibrarySkipPath(initialPath)
        }

        const registries = getUserLibrarySingletons(loadOptions)
        const err = getUserLibrarySingletonError()
        return {
            registries,
            error: err,
            ready: true,
        }
    // version drives re-derivation when the singleton resets.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [version])

    return (
        <UserLibraryContext.Provider value={value}>
            {children}
        </UserLibraryContext.Provider>
    )
}

/** Throws when called outside a `UserLibraryProvider`. */
function useUserLibrary(): UserLibraryContextValue {
    const ctx = useContext(UserLibraryContext)
    if (!ctx) {
        throw new Error("useUserLibrary must be used within a UserLibraryProvider")
    }
    return ctx
}

/** Returns the default empty value when called outside a `UserLibraryProvider`. */
export function useUserLibraryOptional(): UserLibraryContextValue {
    return useContext(UserLibraryContext)
}
