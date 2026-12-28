// A document on a network share opens through a local working copy (B1 of
// docs/working-copy-design.md, native side in src/core/storage/WorkingCopy.h).
//
// Two machines writing one .mage over SMB tore it while Magerie said every
// write went through, so SQLite never opens a share file. The open copies it
// to a local working folder and the handle opens that copy (`filePath`, the
// store path); the share file (`documentPath`) is only ever replaced whole by
// a copy-back, after a check that nobody else wrote it since. A local document
// opens in place, as before.

import type { WorkingCopyClose, WorkingCopyCopyBack, WorkingCopyOpenResult } from "../magerie"
import { openDocumentForEdit } from "./io"
import type { NodeRegistryReader } from "../nodes"
import type { DocumentUpload, DocumentHandle, DocumentResult } from "./types"

function api() {
    return typeof magerie !== "undefined" ? magerie.document?.workingCopy : undefined
}

/** Whether a document at `documentPath` opens through a working copy. On
 *  the main thread: only for a save with no prepared target (an agent's). */
export function workingCopyWanted(documentPath: string): boolean {
    return api()?.wanted(documentPath) ?? false
}

/** Whether `handle` is open on a working copy. */
export function isWorkingCopyHandle(handle: DocumentHandle | null | undefined): boolean {
    return !!handle && handle.documentPath !== handle.filePath
}

function baseName(path: string): string {
    return path.split(/[\\/]/).filter(Boolean).pop() ?? path
}

/** What to call the place a share document lives, for the title and the
 *  prompts: the server of a UNC path, the volume under /Volumes, a mapped
 *  drive's letter, else the folder it is in. */
export function shareName(documentPath: string): string {
    const unc = /^[\\/]{2}(?:\?[\\/]UNC[\\/])?([^\\/]+)/.exec(documentPath)
    if (unc) return unc[1]
    const volume = /^\/Volumes\/([^/]+)/.exec(documentPath)
    if (volume) return volume[1]
    const drive = /^([A-Za-z]:)[\\/]/.exec(documentPath)
    if (drive) return drive[1]
    const parts = documentPath.split(/[\\/]/).filter(Boolean)
    return parts.length > 1 ? parts[parts.length - 2] : documentPath
}

/** Open `documentPath` for edit: through a working copy when it is on a
 *  share (`onProgress` while it copies), else in place. A copy that fails
 *  never falls back to opening the share file in place. */
export async function openDocumentAt(
    documentPath: string,
    registry?: NodeRegistryReader,
    onProgress?: (done: number, total: number) => void,
): Promise<DocumentResult<DocumentHandle>> {
    const wc = api()
    if (!wc) return openDocumentForEdit(documentPath, registry)
    // Whether it wants one is decided on the worker too: statfs on a share
    // that stopped answering would block here.
    const copied = await new Promise<WorkingCopyOpenResult>(resolve => wc.open(documentPath, onProgress ?? null, resolve))
    if (copied.ok && copied.inPlace) return openDocumentForEdit(documentPath, registry)
    if (!copied.ok) {
        return {
            ok: false,
            error: {
                code: copied.reason === "the document is not there" ? "NOT_FOUND" : "UNKNOWN",
                message: `Could not copy ${baseName(documentPath)} from ${shareName(documentPath)}: ${copied.reason}`,
            },
        }
    }
    const opened = openDocumentForEdit(copied.storePath, registry)
    if (!opened.ok) wc.close(copied.storePath, true)
    return opened
}

/** Where a save onto `documentPath` (Save As, or a first save) creates its
 *  document: a new working copy's store path on a share, else the path. */
export async function prepareSaveTarget(documentPath: string): Promise<{ ok: true; storePath: string } | { ok: false; message: string }> {
    const wc = api()
    if (!wc) return { ok: true, storePath: documentPath }
    const made = await new Promise<WorkingCopyOpenResult>(resolve => wc.create(documentPath, resolve))
    if (made.ok && made.inPlace) return { ok: true, storePath: documentPath }
    if (!made.ok) return { ok: false, message: `Could not save to ${shareName(documentPath)}: ${made.reason}` }
    return { ok: true, storePath: made.storePath }
}

/** After a local save on a working copy: copy it back to the share. Null for
 *  a document in place. `force` skips the check (Replace Their Version). */
export function copyBackToShare(handle: DocumentHandle, force = false): Promise<WorkingCopyCopyBack> | null {
    const wc = api()
    if (!wc || !isWorkingCopyHandle(handle)) return null
    return new Promise(resolve => wc.copyBack(handle.filePath, force, resolve))
}

// Working copies on their way out, by document path: the owner file stays
// until the share holds the last save (useDocumentOwner).
const closing = new Map<string, Promise<WorkingCopyClose>>()

/** Once its handle is closed: the working copy goes when the share holds
 *  its last commit (copied back first if not). `discard`: it goes either way.
 *  A copy-back that does not land keeps the folder for recovery. Null for a
 *  store that is not a working copy. */
export function closeWorkingCopy(storePath: string, discard = false): Promise<WorkingCopyClose> | null {
    const wc = api()
    if (!wc || !wc.isWorkingCopy(storePath)) return null
    const documentPath = wc.documentPathOf(storePath)
    const done = new Promise<WorkingCopyClose>(resolve => wc.close(storePath, discard, resolve)).then(r => {
        if (closing.get(documentPath) === done) closing.delete(documentPath)
        if (!r.deleted) {
            const why = r.copyBack ? `${r.copyBack.outcome}${r.copyBack.reason ? `: ${r.copyBack.reason}` : ""}` : "not deleted"
            console.warn(`[working-copy] ${documentPath} kept at ${storePath} (${why})`)
        }
        return r
    })
    closing.set(documentPath, done)
    return done
}

/** A working copy of `documentPath` still closing (its last copy-back on
 *  the way): settles when it is done. Null when there is none. */
export function whenWorkingCopySettled(documentPath: string): Promise<void> | null {
    const pending = closing.get(documentPath)
    return pending ? pending.then(() => undefined) : null
}

/** Close `handle`, and its working copy after it. */
export function closeDocumentHandle(handle: DocumentHandle, discardWorkingCopy = false): Promise<WorkingCopyClose> | null {
    const store = handle.filePath
    handle.close()
    return closeWorkingCopy(store, discardWorkingCopy)
}

/** The title bar's words for `upload` (review before shipping). */
export function uploadStatusWords(upload: DocumentUpload): string {
    const share = shareName(upload.documentPath)
    switch (upload.kind) {
        case "copying": {
            const pct = upload.total > 0 ? Math.floor((upload.done / upload.total) * 100) : 0
            // Beside the name already, so not repeated.
            return `Copying from ${share}... ${pct}%`
        }
        case "uploading": return `Saving to ${share}...`
        case "failed":
        case "conflict": return `Not saved to ${share}`
    }
}

/** The conflict prompt's words (review before shipping). Buttons in order:
 *  Save As (Enter), Replace Their Version, Cancel (Escape). */
export function conflictPromptWords(documentPath: string): { title: string; message: string; buttons: string[] } {
    return {
        title: `Changed on ${shareName(documentPath)}`,
        message: `Someone else saved ${baseName(documentPath)} since you opened it. Your changes are still here.`,
        buttons: ["Save As...", "Replace Their Version", "Cancel"],
    }
}
