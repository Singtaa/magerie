import type { LibraryKind, LibraryPathPattern } from "./types"
// Library on-disk paths — central registry.
//
// Each library lives at a stable filesystem location: MAL inside the
// app bundle, User Library under the user's home directory. This
// module owns the list so providers (`MalProvider`, `UserLibraryProvider`)
// can detect "the user opened the library file as a document" without
// each provider hard-coding the other's path.

const MAL_FILENAME = "library.mage"

const LIBRARY_PATH_PATTERNS: readonly LibraryPathPattern[] = [
    {
        kind: "mal",
        matches: (path) =>
            path.endsWith(`/assets/mal/${MAL_FILENAME}`) ||
            path.endsWith(`\\assets\\mal\\${MAL_FILENAME}`),
    },
    {
        kind: "userLib",
        // Any `.mage` directly inside this process's User Library
        // (magerie.fs.userLibraryDir) or any `.magerie(-dev)/user-library`:
        // every file there is its own library.
        matches: (path) => {
            if (!path.endsWith(".mage")) return false
            const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
            if (idx < 0) return false
            const dir = path.slice(0, idx)
            const own = magerie.fs?.userLibraryDir
            return (!!own && dir === own) || /[\\/]\.magerie(-dev)?[\\/]user-library$/.test(dir)
        },
    },
]

/**
 * Which library `path` belongs to, or null if none. Useful when a
 * caller needs to decide between several library-aware code paths.
 */
export function detectLibraryFromPath(path: string | null | undefined): LibraryKind | null {
    if (!path) return null
    return LIBRARY_PATH_PATTERNS.find(p => p.matches(path))?.kind ?? null
}
