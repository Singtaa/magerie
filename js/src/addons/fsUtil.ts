// Addons — small fs helpers.
//
// `js/src/fs`'s `mkdir` does not create intermediate dirs (it forwards to
// `magerie.fs.mkdir` without the recursive flag), so the manager needs its own
// recursive mkdir. Defensive against "already exists" so concurrent/repeat
// installs don't fail.

import type { FileSystemAPI } from "../fs"

export async function mkdirp(fs: FileSystemAPI, dir: string): Promise<void> {
    if (await fs.exists(dir)) return
    const parent = fs.dirname(dir)
    // A filesystem / drive root (dirname(dir) === dir, e.g. "/" or "C:\") always
    // exists and cannot be created, so never attempt to mkdir it. Without this,
    // a Windows drive root whose fs.exists("C:\\") reports false (a real quirk
    // for a bare drive root) makes any path that recurses up to it fail with
    // "mkdir failed for C:\: Access denied" - the #417 addon-install/download
    // symptom. On POSIX this is a no-op (fs.exists("/") already returns true).
    if (parent === dir) return
    if (parent && !(await fs.exists(parent))) {
        await mkdirp(fs, parent)
    }
    const res = await fs.mkdir(dir)
    // Tolerate a race / non-error "already exists" by re-checking.
    if (!res.ok && !(await fs.exists(dir))) {
        throw new Error(`mkdir failed for ${dir}: ${res.error.message}`)
    }
}
