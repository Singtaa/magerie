// User Library — public surface
//
// User Library is a folder (`~/.magerie/user-library/`) of `.mage`
// files. Each file becomes its own read-only library on app boot —
// same shape MAL implements, just per-file. Curation is by file
// management; there is no in-app `addAsset` surface.

export { loadUserLibraries } from "./loader"

export { buildUserLibraryRegistry } from "./registry"

export {
    resolveUserLibraryDir,
    userLibraryOpenOptions,
    isUserLibraryPath,
    deriveLibIdFromPath,
} from "./paths"

export {
    UserLibraryProvider,
    useUserLibraryOptional,
} from "./UserLibraryProvider"
export type { UserLibraryProviderProps } from "./UserLibraryProvider"

export {
    getUserLibrarySingletons,
    getUserLibrarySingletonByLibId,
    getUserLibrarySingletonError,
    getUserLibrarySingletonsVersion,
    resetUserLibrarySingletons,
    setUserLibraryDirOverride,
    getUserLibraryDir,
    setUserLibrarySkipPath,
    subscribeToUserLibrarySingletons,
} from "./singleton"

export type { UserLibraryRegistry, UserLibraryAssetType, LoadUserLibrariesOptions, LoadUserLibrariesResult, LoadUserLibrariesSuccess, LoadUserLibrariesFailure, UserLibraryContextValue } from "./types"
export { USER_LIBRARY_FILE_EXT } from "./types"

// Self-register with the polymorphic library access layer (#316 — the
// registration direction keeps library/ below user-library/ in the DAG).
import { registerLibraryProviders } from "../library"
import { getUserLibrarySingletonByLibId as _ulByLibId } from "./singleton"
registerLibraryProviders({
    getUserLibraryByLibId: _ulByLibId,
})
