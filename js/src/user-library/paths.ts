// User Library — on-disk path resolution
//
// The User Library is `<appDataDir>/user-library/` (`~/.magerie`, or
// `~/.magerie-dev` for a dev launch; a --test process gets its own under
// tempDir, src/core/runtime/AppDataDir.h). Every top-level `.mage` file in it is
// loaded as its own library on app boot — see `loader.ts`.

import { detectLibraryFromPath } from "../library"
import { USER_LIBRARY_FILE_EXT } from "./types"

/** This process's User Library folder, or null without the native fs. */
export function resolveUserLibraryDir(): string | null {
    return magerie.fs?.userLibraryDir || null
}

/** The Open dialog's options for Open User Library…: at the folder, not
 *  held to it. Made when missing: otherwise the picker falls back to the
 *  home folder with no sign the item was the library's. */
export function userLibraryOpenOptions(): { title: string; defaultPath?: string } {
    const dir = resolveUserLibraryDir()
    if (dir && magerie.fs && !magerie.fs.exists(dir)) magerie.fs.mkdir(dir, true)
    return { title: "Open User Library File", defaultPath: dir ?? undefined }
}

/** True when `path` is a `.mage` directly inside a User Library folder
 *  (library/paths.ts owns the rule). */
export function isUserLibraryPath(path: string): boolean {
    return detectLibraryFromPath(path) === "userLib"
}

/**
 * Derive the `libId` from a `.mage` file path. Strips the directory
 * components and the trailing extension, leaving the bare filename
 * stem (e.g. `~/.magerie/user-library/oil-paints.mage` → `oil-paints`).
 * Returns null when `path` doesn't look like a `.mage`.
 */
export function deriveLibIdFromPath(path: string): string | null {
    if (!path.endsWith(USER_LIBRARY_FILE_EXT)) return null
    const fwdIdx = path.lastIndexOf("/")
    const bwdIdx = path.lastIndexOf("\\")
    const idx = Math.max(fwdIdx, bwdIdx)
    const filename = idx >= 0 ? path.slice(idx + 1) : path
    return filename.slice(0, -USER_LIBRARY_FILE_EXT.length) || null
}
