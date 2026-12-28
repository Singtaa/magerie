// Magerie Asset Library — Loader
//
// Locates the bundled `library.mage`, opens it via DocumentHandle, and
// builds a registry over its top-level exported assets. Brushes are pulled
// eagerly; image and subgraph entries are surfaced as metadata only and
// resolved on demand by the resolver / consumers (see registry.ts).
//
// **Path resolution mirrors `ScriptLoader::LoadBundle` in C++**: try a
// fixed list of relative paths starting from the current working directory,
// then fall back to the app-bundle Resources dir for production launches
// (Launchpad / Finder / Dock, where CWD is `/`).
//
// Dev mode launches with CWD = project root (run.sh / test.sh) so the first
// candidate (`assets/mal/library.mage`) finds the source file, and edits to
// the bundled MAL surface at the next launch without a rebuild. Test runners
// launched nested may need the `..` fallbacks.
//
// **Outside the app bundle it opens as a copy (#1061):** a pull can then
// replace the checkout's file while the app runs. `./run.sh --mal` edits the
// source through its own document handle, never the copy.
//
// Production / installed-app launches resolve via `magerie.fs.bundleResourceDir`
// (NSBundle/CFBundle on macOS, exe-dir + `\Resources` on Windows), pointing
// at the copy CMake stashes in `Magerie.app/Contents/Resources/assets/mal/`
// at build time.

import { openDocumentReadOnly, type DocumentHandle } from "../document"
import { hasNativeFS } from "../fs"
import { getNodeRegistry } from "../nodes"
import { buildMalRegistry } from "./registry"
import type { MalRegistry, LoadMalOptions, LoadMalResult } from "./types"

const DEV_RELATIVE_CANDIDATES = [
    "assets/mal/library.mage",
    "../assets/mal/library.mage",
    "../../assets/mal/library.mage",
    "../../../assets/mal/library.mage",
]

/**
 * Build the full search list at call time so the bundle path (resolved
 * once via NSBundle/CFBundle) is included when running from an installed
 * app. The bundle entry is empty in headless tests / unit harnesses; the
 * resolver skips it via the `exists` check.
 */
function buildSearchPaths(): string[] {
    const paths = [...DEV_RELATIVE_CANDIDATES]
    const bundlePath = bundleMalPath()
    if (bundlePath) paths.push(bundlePath)
    return paths
}

/** The library the app bundle carries; null outside an app bundle. */
function bundleMalPath(): string | null {
    const bundleDir = typeof magerie !== "undefined" ? magerie.fs?.bundleResourceDir : undefined
    if (!bundleDir) return null
    const sep = magerie.fs?.separator ?? "/"
    return `${bundleDir}${sep}assets${sep}mal${sep}library.mage`
}

const MAL_SEARCH_PATHS: readonly string[] = buildSearchPaths()

let copiesMade = 0

/** A copy of a source as it stood (its size and times), and the registries
 *  open on it. */
interface SourceCopy { path: string; stamp: string; users: number }
const copies = new Map<string, SourceCopy>()

function sourceStamp(source: string): string | null {
    const st = magerie.fs.stat(source)
    return st.ok ? `${st.value.size}:${st.value.modifiedAt}:${st.value.createdAt}` : null
}

/**
 * The path to open for `source` (#1061), and the call that lets it go: the
 * bundle's own file in place (it is replaced only with the whole app),
 * anything else as a copy in this process's cache folder, whose folder is
 * swept once the process is gone. Opened in place, a checkout's file can't
 * be replaced on Windows, and on the Mac its bytes change under the
 * immutable handle. Loads of an unchanged source share one copy, deleted
 * when the last of their registries closes (a load copied the whole library
 * each time, #1158); a source changed since gets a copy of its own, and an
 * earlier registry keeps reading the one it opened. Falls back to `source`
 * when no copy can be made.
 */
function openablePath(source: string): { path: string; release: () => void } {
    const inPlace = { path: source, release: () => {} }
    if (source === bundleMalPath()) return inPlace
    const dir = magerie.fs.processCacheDir("magerie-mal-source")
    const stamp = sourceStamp(source)
    if (!dir || stamp === null) return inPlace
    let shared = copies.get(source)
    if (!shared || shared.stamp !== stamp || !magerie.fs.exists(shared.path)) {
        copiesMade += 1
        const copy = magerie.fs.join(dir, `library-${copiesMade}.mage`)
        const copied = magerie.fs.copy(source, copy)
        if (!copied.ok) {
            console.warn(`[MAL] Opening ${source} in place, no copy: ${copied.error.message}`)
            return inPlace
        }
        shared = { path: copy, stamp, users: 0 }
        copies.set(source, shared)
    }
    const held = shared
    held.users += 1
    let released = false
    return {
        path: held.path,
        release: () => {
            if (released) return
            released = true
            held.users -= 1
            if (held.users > 0) return
            magerie.fs.delete(held.path)
            if (copies.get(source) === held) copies.delete(source)
        },
    }
}

/**
 * Open the bundled MAL .mage and build a registry. Returns a structured
 * failure (rather than throwing) so callers can degrade gracefully when
 * MAL isn't installed — the rest of the app keeps working.
 */
export function loadMal(options: LoadMalOptions = {}): LoadMalResult {
    const candidates = options.candidatePaths ?? MAL_SEARCH_PATHS
    const path = resolveMalPath(candidates)
    if (!path) {
        return {
            ok: false,
            error: `MAL library.mage not found in any of: ${candidates.join(", ")}`,
        }
    }

    const { path: openPath, release: dropCopy } = openablePath(path)

    // Pass the node registry so per-node `migrateParams` runs on load.
    // Without this, MAL brushes saved before a paramsVersion bump (e.g.
    // when `flow` was added in v6) keep their old shape and crash the
    // first NumberControl that hits an undefined value.
    //
    // MAL is read-only at the registry level (we never mutate it through
    // here; editing happens via opening MAL as a regular doc), so use
    // the read-only/immutable open path. The writable Open path uses
    // DELETE journal mode and so doesn't leave `-wal` / `-shm` either,
    // but the immutable handle has the additional benefit of refusing
    // any write attempt at the SQLite layer (and skipping the brief
    // `-journal` file a write transaction would otherwise produce).
    const opened = openDocumentReadOnly(openPath, getNodeRegistry())
    if (!opened.ok) {
        dropCopy()
        return { ok: false, error: `Failed to open MAL at ${path}: ${opened.error.message}` }
    }

    const handle: DocumentHandle = opened.value
    // sourcePath stays the library's own path, not the copy's.
    const registry = buildMalRegistry(handle, path)
    if (openPath === path) return { ok: true, registry }
    return {
        ok: true,
        registry: {
            ...registry,
            close(): void {
                registry.close()
                dropCopy()
            },
        },
    }
}

/** Find the first existing path from the candidate list. */
function resolveMalPath(candidates: readonly string[]): string | null {
    if (!hasNativeFS()) return null
    for (const p of candidates) {
        if (magerie.fs.exists(p)) return p
    }
    return null
}

/**
 * Pick the path the seeder should write to. Walks the candidate list and
 * returns the first one whose parent directory already exists, so we don't
 * silently create stray `assets/mal/` directories under e.g. `build/`.
 * Returns null when no candidate parent is present.
 */
export function resolveMalWritePath(candidates: readonly string[] = MAL_SEARCH_PATHS): string | null {
    if (!hasNativeFS()) return null
    for (const p of candidates) {
        const parent = magerie.fs.dirname(p)
        if (magerie.fs.exists(parent)) return p
    }
    return null
}
