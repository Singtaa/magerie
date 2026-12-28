// Open... and Open Recent, both behind the dirty-confirmation gate (Open
// Recent is reachable from the native menu with a document open). A recent
// that fails to open is pruned. Each claims the path's owner file first
// (useDocumentOwner): another machine with it open asks before the open. A
// document on a network share is copied to a local working copy first
// (document/workingCopy.ts), with the copy's progress in the title.

import { useCallback } from "react"
import type { MutableRefObject } from "react"
import { applyOpenedDocument } from "./applyOpenedDocument"
import { openDocumentAt, hasArchive } from "../document"
import type { DocumentHandle, DocumentResult, DocumentUpload } from "../document"
import { getNodeRegistry } from "../nodes"
import { isTakePath, replayAvailable, replayTakePath } from "../record"
import type { ApplyOpenedDocumentActions, UseDocumentOpenOptions, UseDocumentOpenResult } from "./types"

/** Open `path` for edit, through a working copy when it is on a share. */
export async function openForEdit(
    path: string,
    setUpload?: (upload: DocumentUpload | null) => void,
): Promise<DocumentResult<DocumentHandle>> {
    let copying = false
    const result = await openDocumentAt(path, getNodeRegistry(), (done, total) => {
        copying = true
        setUpload?.({ kind: "copying", documentPath: path, done, total })
    })
    if (copying) setUpload?.(null)
    return result
}

/** A failed open is said, or the board on screen reads as the file, empty
 *  (#1516). A headless app has nobody to answer an alert. */
export function showOpenFailed(message: string): void {
    if (magerie.window?.isHeadless?.()) console.error(`Open failed: ${message}`)
    else magerie.dialog.showAlert({ title: "Open Failed", message, buttons: ["OK"] }, () => {})
}

function applyNewlyOpenedHandle(
    handle: DocumentHandle,
    path: string,
    opts: Pick<UseDocumentOpenOptions, "applyActions" | "setDocHandle" | "docHandleRef" | "closeDocHandle">,
): void {
    opts.closeDocHandle()
    opts.setDocHandle(handle)
    opts.docHandleRef.current = handle
    applyOpenedDocument(handle.document, path, opts.applyActions)
}

/** A take opens in a window of its own, and a replay window keeps its take:
 *  true when `path` went to a new window (or could not). */
function openedElsewhere(path: string): boolean {
    if (!isTakePath(path) && !replayTakePath()) return false
    if (!magerie.window?.openFile?.(path)) {
        showOpenFailed(`${path} could not open in a new window.`)
    }
    return true
}

export function useDocumentOpen(opts: UseDocumentOpenOptions): UseDocumentOpenResult {
    const handleOpenRecent = useCallback((path: string) => {
        if (openedElsewhere(path)) return
        const performOpenRecent = async () => {
            if (opts.claimDocument && !(await opts.claimDocument(path, "open"))) return
            const result = await openForEdit(path, opts.setUpload)
            if (!result.ok) {
                opts.abandonClaim?.(path)
                // A newer Magerie's file is fine where it is: the entry stays.
                if (result.error.code !== "NEWER_VERSION") opts.removeRecentDocument(path)
                showOpenFailed(result.error.message)
                return
            }
            applyNewlyOpenedHandle(result.value, path, opts)
        }

        if (opts.isDirtyRef.current) {
            opts.setPendingAction(() => () => { void performOpenRecent() })
        } else {
            void performOpenRecent()
        }
    }, [opts])

    const handleOpenDocument = useCallback((openOptions?: { defaultPath?: string; title?: string }) => {
        const performOpen = () => {
            const dialogApi = magerie?.dialog
            if (!dialogApi?.showOpenDialog) return

            dialogApi.showOpenDialog({
                title: openOptions?.title ?? "Open Document",
                filters: replayAvailable()
                    ? [{ name: "Magerie Document", extensions: ["mage", "mgr"] }]
                    : [{ name: "Magerie Document", extensions: ["mage"] }],
                defaultPath: openOptions?.defaultPath,
            }, (paths: string[]) => {
                if (paths.length === 0) return

                const path = paths[0]
                if (openedElsewhere(path)) return
                if (!hasArchive()) {
                    console.error("Cannot open .mage files: archive API not available")
                    return
                }

                void (async () => {
                    if (opts.claimDocument && !(await opts.claimDocument(path, "open"))) return
                    // For edit: embeds write to this live handle, not a SQLite
                    // reopen per op.
                    const result = await openForEdit(path, opts.setUpload)
                    if (!result.ok) {
                        opts.abandonClaim?.(path)
                        showOpenFailed(result.error.message)
                        return
                    }
                    applyNewlyOpenedHandle(result.value, path, opts)
                })()
            })
        }

        if (opts.isDirtyRef.current) {
            opts.setPendingAction(() => performOpen)
        } else {
            performOpen()
        }
    }, [opts])

    // open_document: no gate (the context asked about unsaved changes), no
    // alert, no recents pruning; a failure comes back to the agent. A take
    // (.mgr) never gets here: the tool takes .mage only.
    const openDocumentNow = useCallback(async (path: string): Promise<{ ok: true } | { ok: false; error: string }> => {
        if (!hasArchive()) return { ok: false, error: "This build cannot open .mage files (no archive API)." }
        if (opts.claimDocument && !(await opts.claimDocument(path, "open"))) {
            return { ok: false, error: `${path} is open on another machine or in another window.` }
        }
        const result = await openForEdit(path, opts.setUpload)
        if (!result.ok) {
            opts.abandonClaim?.(path)
            return { ok: false, error: result.error.message }
        }
        applyNewlyOpenedHandle(result.value, path, opts)
        return { ok: true }
    }, [opts])

    return { handleOpenDocument, handleOpenRecent, openDocumentNow }
}
