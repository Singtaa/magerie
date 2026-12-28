// A replay window's first open (docs/design/record-mode.md section 2b): a
// .mgr from Finder, File > Open or a drop opens in a window of its own, and
// its board, cloned to a scratch file, is this window's document. Not in
// App.tsx, whose size is capped by a ratchet.

import { applyOpenedDocument } from "./applyOpenedDocument"
import { openForEdit } from "./useDocumentOpen"
import { openReplayWindow, closeReplayWindow, freshReplayBoard, replayWindow } from "../record"
import type { MutableRefObject } from "react"
import type { DocumentHandle, DocumentUpload } from "../document"
import type { ApplyOpenedDocumentActions } from "./types"

export interface OpenTakeReplayDeps {
    /** The session's drafts folder; scratch boards go in `replays/` under it. */
    draftsDir: string | null
    setUpload: (upload: DocumentUpload | null) => void
    setDocHandle: (handle: DocumentHandle) => void
    closeDocHandle: () => void
    docHandleRef: MutableRefObject<DocumentHandle | null>
    applyActions: ApplyOpenedDocumentActions
}

// A scratch board this old belongs to no open window.
const SCRATCH_MAX_AGE_MS = 24 * 60 * 60 * 1000

function purgeOldScratch(dir: string): void {
    const listed = magerie.fs.readDir(dir)
    if (!listed.ok) return
    const cutoff = Date.now() - SCRATCH_MAX_AGE_MS
    for (const entry of listed.value) {
        if (entry.isFile && entry.name.startsWith("replay-") && entry.modifiedAt < cutoff) magerie.fs.delete(magerie.fs.join(dir, entry.name))
    }
}

function alertFailed(message: string): void {
    magerie.dialog.showAlert({ title: "Could not open the take", message, buttons: ["OK"] }, () => {})
}

/** True when the take's board is this window's document. */
export async function openTakeReplay(takePath: string, deps: OpenTakeReplayDeps): Promise<boolean> {
    const fs = magerie.fs
    const dir = fs.join(deps.draftsDir ?? fs.tempDir, "replays")
    if (fs.exists(dir)) purgeOldScratch(dir)
    const opened = openReplayWindow(takePath, dir)
    if (!opened.ok) {
        alertFailed(opened.error)
        return false
    }
    const result = await openForEdit(opened.replay.scratchPath, deps.setUpload)
    if (!result.ok) {
        // The take checked out but its board would not open: nothing of the
        // replay stays (the window records again, the scratch goes).
        closeReplayWindow({ discard: true })
        alertFailed(result.error.message)
        return false
    }
    deps.setDocHandle(result.value)
    deps.docHandleRef.current = result.value
    applyOpenedDocument(result.value.document, opened.replay.scratchPath, deps.applyActions)
    deps.applyActions.setDocumentName(opened.replay.name)
    return true
}

/** A scrub back: the window's board is the take's at Record again, from a
 *  fresh clone (the replay changed the one it had). */
export async function restartTakeBoard(deps: OpenTakeReplayDeps): Promise<boolean> {
    const name = replayWindow()?.name
    const fresh = freshReplayBoard()
    if (!fresh.ok || !name) {
        alertFailed(fresh.ok ? "This window is not a replay" : fresh.error)
        return false
    }
    const result = await openForEdit(fresh.path, deps.setUpload)
    if (!result.ok) {
        alertFailed(result.error.message)
        return false
    }
    deps.closeDocHandle()
    deps.setDocHandle(result.value)
    deps.docHandleRef.current = result.value
    applyOpenedDocument(result.value.document, fresh.path, deps.applyActions)
    deps.applyActions.setDocumentName(name)
    return true
}
