// User Library — loader
//
// Scans `~/.magerie/user-library/` (or an override path for tests) for
// top-level `.mage` files and opens each as its own read-only registry.
// The user curates by file management — drop a `.mage` here, it becomes
// a library; rename it to change its `libId`; delete it to remove the
// library. Subdirectories are ignored in v1.
//
// Failures degrade gracefully: a missing folder, an unreadable file,
// or a corrupt `.mage` returns an empty / partial result without
// throwing. The rest of the app keeps working without User Library,
// and consumers see typed warnings.

import { openDocumentReadOnly, type DocumentHandle } from "../document"
import { hasNativeFS } from "../fs"
import { getNodeRegistry } from "../nodes"
import { resolveUserLibraryDir, deriveLibIdFromPath } from "./paths"
import { buildUserLibraryRegistry } from "./registry"
import { USER_LIBRARY_FILE_EXT, type UserLibraryRegistry } from "./types"
import type { LoadUserLibrariesOptions, LoadUserLibrariesResult } from "./types"

declare const magerie: {
    fs?: {
        exists(path: string): boolean
        readDir(path: string, options?: { includeHidden?: boolean }): {
            ok: boolean
            value?: { name: string; path: string; isFile: boolean; isDirectory: boolean }[]
            error?: { code: string; message: string }
        }
        join(...segments: string[]): string
        mkdir(path: string, recursive?: boolean): { ok: boolean }
    }
}

/**
 * Load every readable `.mage` directly inside the User Library
 * directory. A missing or empty directory is success-with-empty; a
 * filesystem error (permission denied, etc.) is a typed failure.
 */
export function loadUserLibraries(
    options: LoadUserLibrariesOptions = {},
): LoadUserLibrariesResult {
    if (!hasNativeFS() || !magerie.fs) {
        return { ok: false, error: "Native filesystem unavailable" }
    }
    const dir = options.dir ?? resolveUserLibraryDir()
    if (!dir) return { ok: false, error: "Cannot resolve User Library directory" }

    if (!magerie.fs.exists(dir)) {
        // No folder yet: no libraries, and the rest of the app keeps working
        // with just MAL. The app's own folder is made here, at the launch's
        // load, so a copy to its path (the agent README's route) lands
        // inside it rather than making a file of that name (#1346). A
        // caller's override is left as the caller has it.
        if (options.dir === undefined) magerie.fs.mkdir(dir, true)
        return { ok: true, registries: [], skipped: [] }
    }

    const dirResult = magerie.fs.readDir(dir, { includeHidden: false })
    if (!dirResult.ok || !dirResult.value) {
        return {
            ok: false,
            error: `Failed to read ${dir}: ${dirResult.error?.message ?? "unknown error"}`,
        }
    }

    const entries = dirResult.value
    const registries: UserLibraryRegistry[] = []
    const skipped: { path: string; error: string }[] = []

    for (const entry of entries) {
        if (!entry.isFile) continue
        if (!entry.path.endsWith(USER_LIBRARY_FILE_EXT)) continue
        if (options.skipPath && entry.path === options.skipPath) continue

        const libId = deriveLibIdFromPath(entry.path)
        if (!libId) {
            skipped.push({ path: entry.path, error: "Cannot derive libId" })
            continue
        }

        // Read-only / immutable open — User Library files are never
        // mutated through the registry (curation happens by opening a
        // file as a regular doc and saving from there). The immutable
        // mode suppresses `-wal` / `-shm` sidecar creation entirely so
        // the user's `~/.magerie/user-library/` stays clean.
        const opened = openDocumentReadOnly(entry.path, getNodeRegistry())
        if (!opened.ok) {
            skipped.push({ path: entry.path, error: opened.error.message })
            continue
        }
        const handle: DocumentHandle = opened.value
        const registry = buildUserLibraryRegistry(handle, entry.path, libId)
        registries.push(registry)
    }

    return { ok: true, registries, skipped }
}
