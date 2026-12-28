// Magerie Asset Library — Types
//
// MAL is the read-only, app-bundled implementation of `LibraryRegistry`
// (see `js/src/library/types.ts`). The .mage source lives at
// `assets/mal/library.mage`; CMake copies it into the app bundle's
// Resources at build time.
//
// Consumers see a `MalRegistry` populated at app startup. Brushes are
// loaded eagerly (so BrushPicker can list them); image and subgraph
// asset bytes / interior graphs are fetched lazily.
//
// `MalRegistry` / `MalAssetType` / `MalAssetMeta` are aliases of the
// library-agnostic shapes in `js/src/library` — new code should depend
// on the `LibraryRegistry` interface there.

import type { LibraryAssetMeta, LibraryAssetType, LibraryRegistry } from "../library"

export type MalAssetType = LibraryAssetType
export type MalAssetMeta = LibraryAssetMeta
export type MalRegistry = LibraryRegistry

export interface LoadMalOptions {
    /**
     * Override the search list (used by tests that want to point at a
     * fixture file). When absent, falls back to the bundled-resource
     * search above.
     */
    candidatePaths?: readonly string[]
}

export interface LoadMalSuccess { ok: true; registry: MalRegistry }

export interface LoadMalFailure { ok: false; error: string }

export type LoadMalResult = LoadMalSuccess | LoadMalFailure

export interface MalContextValue {
    /** The loaded registry, or null on failure. */
    registry: MalRegistry | null
    /** Load failure message — null on success. */
    error: string | null
    /** Always true with the singleton-backed provider — load is sync. */
    ready: boolean
}
