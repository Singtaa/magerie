// User Library — types
//
// Each `.mage` file directly inside `~/.magerie/user-library/` is loaded
// as its own library — same shape MAL implements, just per-file. The
// `libId` field on each registry is derived from the filename (no
// extension) and is what `userLib:<libId>|<id>` refs match against in
// `resolveLibraryRef`.
//
// User Library is read-only at the registry level. Curation happens by
// file management: the user drops `.mage` files into the folder, opens
// one as a regular document to edit, deletes it, etc. There is no
// in-app `addAsset` / `removeAsset` surface.

import type { LibraryAssetType, LibraryRegistry } from "../library"

/** Filename extension every User Library file must use. */
export const USER_LIBRARY_FILE_EXT = ".mage"

/**
 * One per-file registry, identical in shape to MAL except every
 * instance carries a `libId` for the resolver to dispatch on.
 */
export interface UserLibraryRegistry extends LibraryRegistry {
    /** Stable id derived from the file's name (no extension). */
    readonly libId: string
}

/** Re-export the asset family enum for convenience. */
export type UserLibraryAssetType = LibraryAssetType

export interface LoadUserLibrariesOptions {
    /**
     * Override the canonical directory. Tests use this to point at a
     * temp-dir fixture so they don't read from the real
     * `~/.magerie/user-library/` directory.
     */
    dir?: string
    /**
     * Path of a `.mage` file the App is currently editing. The loader
     * skips this exact path so re-opening it through the singleton
     * doesn't fight the live `DocumentHandle` for the SQLite
     * connection. Other libraries in the same directory still load.
     */
    skipPath?: string
}

export interface LoadUserLibrariesSuccess {
    ok: true
    /** One registry per readable `.mage` file in the directory. */
    registries: readonly UserLibraryRegistry[]
    /** Filenames that failed to open, with the error message. */
    skipped: readonly { path: string; error: string }[]
}

export interface LoadUserLibrariesFailure { ok: false; error: string }

export type LoadUserLibrariesResult = LoadUserLibrariesSuccess | LoadUserLibrariesFailure

export interface UserLibraryContextValue {
    /** Every loaded library registry — `[]` when none are present. */
    registries: readonly UserLibraryRegistry[]
    /** Load failure message — null on success (including empty success). */
    error: string | null
    /** Always true with the singleton-backed provider — load is sync. */
    ready: boolean
}
