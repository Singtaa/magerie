// A folder a test can write into that the MCP path policy accepts, never in
// the user's home. The policy refuses hidden folders, system roots, ~/Library
// and (for anything but an image) Windows' AppData, where %TEMP% lives, so
// magerie.fs.tempDir does not serve a .json or a .mage on Windows. These sit
// in the checkout's build/test-output/scratch-folders: a plain folder on
// both platforms, gitignored, and outside the home the test run's gate
// watches (scripts/home-entries.mjs). A test once made one in the real home
// each run and its cleanup failed quietly: 93 were left behind.

import { repoPath } from "./repoPath"

let made = 0

/** A fresh path (not created) for a test's own folder: absolute, unique to
 *  this process and call, the label first so a leftover says whose it is. */
export function scratchFolder(label: string): string {
    const fs = magerie.fs
    const base = repoPath("build/test-output/scratch-folders")
    const mk = fs.mkdir(base, true)
    if (!mk.ok) throw new Error(`scratchFolder("${label}"): could not make ${base}: ${mk.error.message}`)
    const root = fs.resolve(base)
    if (!root) throw new Error(`scratchFolder("${label}"): ${base} does not resolve`)
    return fs.join(root, `${label}-${fs.basename(fs.tempDir)}-${Date.now()}-${++made}`)
}

/** Removes a test's folder, or throws saying what is left: a cleanup that
 *  fails is a failed test, never a folder left behind. A folder that was
 *  never made passes. */
export function removeScratchFolder(dir: string): void {
    const fs = magerie.fs
    if (!fs.exists(dir)) return
    const r = fs.deleteRecursive(dir)
    if (!r.ok || fs.exists(dir)) {
        const left = fs.readDir(dir, { includeHidden: true })
        const names = left.ok ? left.value.map(e => e.name).join(", ") : "(unreadable)"
        throw new Error(`removeScratchFolder: ${dir} is still there${r.ok ? "" : ` (${r.error.message})`}; it holds: ${names}`)
    }
}
